from __future__ import annotations

import re
import threading
import time
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict

from hivemind import gitclient, registry, selfupdate
from hivemind.store.files import load_json

router = APIRouter(prefix="/api/app")
_lock = threading.Lock()
_STARTED = time.time()
STALE_CACHE_S = 10
ACTIVE_PHASES = ("building", "installing", "restarting")
COMMIT_RE = re.compile(r"^[0-9a-f]{7,40}$")
STARTED_MESSAGES = {
    "full": "Updating Hivemind. It rebuilds the desktop app, then closes and reopens it.",
    "build": "Building the new version in the background. Hivemind keeps running.",
    "install": "Installing the new version. Hivemind closes and opens again.",
    "restart": "Restarting Hivemind.",
}


def _new_state() -> dict:
    return {"proc": None, "pending": False, "remote": None, "stale": False, "stale_at": float("-inf")}


_state: dict = _new_state()


class UpdateBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["build", "install", "restart"]
    pull: bool = False
    keep_claude: bool = False


def _running() -> bool:
    proc = _state["proc"]
    if proc is not None:
        if proc.poll() is None:
            return True
        _state["proc"] = None
    return _state["pending"] or selfupdate.lock_info() is not None


def _python_stale() -> bool:
    now = time.monotonic()
    if now - _state["stale_at"] > STALE_CACHE_S:
        _state.update(stale=selfupdate.python_stale(_STARTED), stale_at=now)
    return _state["stale"]


def _local(root) -> dict:
    out = {"head": "", "installed_commit": "", "desktop_changes": 0, "desktop_dirty": False, "whats_new": []}
    if root is None:
        return out
    head = gitclient.git(root, "rev-parse", "--short", "HEAD")
    if head.ok:
        out["head"] = head.stdout.strip()
    commit = selfupdate.build_info().get("commit")
    if isinstance(commit, str) and COMMIT_RE.match(commit):
        out["installed_commit"] = commit[:7]
        count = gitclient.git(root, "rev-list", "--count", f"{commit}..HEAD", "--", "desktop/")
        if count.ok and count.stdout.strip().isdigit():
            out["desktop_changes"] = int(count.stdout.strip())
        log = gitclient.git(root, "log", "--format=%h %s", "-n", "10", f"{commit}..HEAD")
        if log.ok:
            out["whats_new"] = log.stdout.splitlines()
    status = gitclient.git(root, "status", "--porcelain", "--", "desktop/")
    out["desktop_dirty"] = status.ok and bool(status.stdout.strip())
    return out


def _busy(request: Request) -> list[str]:
    terms = getattr(request.app.state, "terms", None)
    if terms is None:
        return []
    names = {e.slug: e.name for e in registry.load_registry()}
    busy = set()
    for session in terms.list():
        if session.kind != "manager" or session.exited:
            continue
        data = load_json(session.root / ".hivemind" / "chat" / f"{session.id}.json", {})
        if isinstance(data, dict) and data.get("busy") is True:
            busy.add(names.get(session.slug, session.slug))
    return sorted(busy)


def _snapshot(request: Request) -> dict:
    running = _running()
    available, reason = selfupdate.availability()
    state = selfupdate.read_state()
    phase = str(state.get("phase") or "idle")
    message = str(state.get("message") or "")
    if phase in ACTIVE_PHASES and not running:
        phase, message = "failed", message or "The update stopped before it finished."
    root = selfupdate.source_root()
    started = state.get("started")
    return {
        "available": available,
        "reason": reason,
        "running": running,
        "started": started,
        "finished": state.get("finished"),
        "exit_code": state.get("exit_code"),
        "log": selfupdate.log_tail() if started else "",
        "log_path": str(selfupdate.log_path()),
        "phase": phase,
        "mode": str(state.get("mode") or ""),
        "message": message,
        "python_stale": _python_stale(),
        "remote": _state["remote"],
        "busy": _busy(request),
        **_local(root),
    }


def _begin() -> None:
    with _lock:
        if _running():
            raise HTTPException(409, "An update is already running.")
        available, reason = selfupdate.availability()
        if not available:
            raise HTTPException(412, reason)
        _state["pending"] = True


def _end() -> None:
    with _lock:
        _state["pending"] = False


def _remote(root) -> dict:
    out = {"upstream": "", "behind": 0, "ahead": 0, "checked": time.time(), "error": "", "subjects": []}
    upstream = gitclient.git(root, "rev-parse", "--abbrev-ref", "@{u}")
    if not upstream.ok:
        out["error"] = "This branch has no upstream."
        return out
    out["upstream"] = upstream.stdout.strip()
    fetch = gitclient.git(root, "fetch", "--quiet", timeout=gitclient.NETWORK_TIMEOUT)
    if not fetch.ok:
        out["error"] = fetch.output[:500]
        return out
    counts = gitclient.git(root, "rev-list", "--left-right", "--count", "HEAD...@{u}")
    parts = counts.stdout.split() if counts.ok else []
    if len(parts) == 2 and all(p.isdigit() for p in parts):
        out["ahead"], out["behind"] = int(parts[0]), int(parts[1])
    else:
        out["error"] = counts.output[:500]
    log = gitclient.git(root, "log", "--format=%h %s", "-n", "10", "HEAD..@{u}")
    if log.ok:
        out["subjects"] = log.stdout.splitlines()
    return out


@router.get("/update")
def update_status(request: Request) -> dict:
    return _snapshot(request)


@router.post("/update/check")
def check_update(request: Request) -> dict:
    _begin()
    try:
        remote = _remote(selfupdate.source_root())
        with _lock:
            _state["remote"] = remote
    finally:
        _end()
    return _snapshot(request)


@router.post("/update")
def start_update(request: Request, body: UpdateBody | None = None) -> dict:
    mode = body.mode if body else "full"
    if body and body.keep_claude:
        raise HTTPException(422, "Keeping Claude running through an update is not available yet.")
    _begin()
    try:
        if mode == "install" and selfupdate.read_state().get("phase") != "built":
            raise HTTPException(409, "There is no finished build to install.")
        if body and body.pull:
            pulled = gitclient.git(selfupdate.source_root(), "pull", "--ff-only", timeout=gitclient.NETWORK_TIMEOUT)
            if not pulled.ok:
                raise HTTPException(409, pulled.output or "git pull failed.")
            with _lock:
                _state["remote"] = None
        try:
            _state["proc"] = selfupdate.start(mode)
        except (OSError, RuntimeError, ValueError) as exc:
            raise HTTPException(409, f"Could not start the update: {exc}")
    finally:
        _end()
    return {**_snapshot(request), "message": STARTED_MESSAGES[mode]}
