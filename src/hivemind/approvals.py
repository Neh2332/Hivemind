from __future__ import annotations

import hashlib
import json
import os
import re
import time
import uuid
from pathlib import Path

from hivemind import atomicio

HEARTBEAT = "ui-heartbeat"
ALIVE_SECONDS = 6.0
WAIT_SECONDS = 540.0
STALE_PENDING_S = WAIT_SECONDS + 60
RID_RE = re.compile(r"^\d{8}T\d{6}-[0-9a-f]{6}$")


def _global_home() -> Path:
    override = os.environ.get("HIVEMIND_HOME")
    return Path(override).expanduser() if override else Path.home() / ".hivemind"


def queue_dir(hm: Path) -> Path:
    root = Path(hm).parent
    try:
        key = os.path.normcase(str(root.resolve()))
    except OSError:
        key = os.path.normcase(str(root.absolute()))
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]
    name = re.sub(r"[^A-Za-z0-9]+", "-", root.name).strip("-")[:30] or "workspace"
    return _global_home() / "approvals" / f"{name}-{digest}"


def _dir(hm: Path, sub: str) -> Path:
    d = queue_dir(hm) / sub
    d.mkdir(parents=True, exist_ok=True)
    return d


def valid_rid(rid: str) -> bool:
    return bool(RID_RE.match(str(rid or "")))


def _write(path: Path, data: dict) -> None:
    atomicio.write_json(path, data)


def _read(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
    return data if isinstance(data, dict) else None


def touch_heartbeat(hm: Path) -> None:
    try:
        d = queue_dir(hm)
        d.mkdir(parents=True, exist_ok=True)
        (d / HEARTBEAT).write_text(str(time.time()), encoding="utf-8")
    except OSError:
        pass


def ui_alive(hm: Path) -> bool:
    try:
        return time.time() - (queue_dir(hm) / HEARTBEAT).stat().st_mtime < ALIVE_SECONDS
    except OSError:
        return False


def _always_path(hm: Path) -> Path:
    return queue_dir(hm) / "always.json"


def _auto_path() -> Path:
    return _global_home() / "auto-approve.json"


def auto_until() -> float:
    data = _read(_auto_path()) or {}
    try:
        until = float(data.get("until", 0))
    except (TypeError, ValueError):
        return 0.0
    return until if until > time.time() else 0.0


def auto_on() -> bool:
    return auto_until() > 0


def set_auto(on: bool, hours: float = 12.0) -> float:
    path = _auto_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    until = time.time() + max(0.05, min(hours, 72.0)) * 3600 if on else 0.0
    _write(path, {"until": until})
    return until


def remembered(hm: Path, tool: str, detail: str) -> bool:
    data = _read(_always_path(hm)) or {}
    allow = data.get("allow", [])
    return isinstance(allow, list) and f"{tool}\n{detail}" in set(map(str, allow))


def remember(hm: Path, tool: str, detail: str) -> None:
    path = _always_path(hm)
    path.parent.mkdir(parents=True, exist_ok=True)
    data = _read(path) or {}
    allow = [str(x) for x in data.get("allow", []) if isinstance(x, str)]
    key = f"{tool}\n{detail}"
    if key not in allow:
        allow.append(key)
    _write(path, {"allow": allow})


def request(hm: Path, entry: dict) -> str:
    rid = time.strftime("%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex[:6]
    entry = {**entry, "id": rid, "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    _write(_dir(hm, "pending") / f"{rid}.json", entry)
    return rid


def wait(hm: Path, rid: str, timeout: float = WAIT_SECONDS, poll: float = 0.15) -> str | None:
    if not valid_rid(rid):
        return None
    decided = _dir(hm, "decided") / f"{rid}.json"
    pending = _dir(hm, "pending") / f"{rid}.json"
    end = time.monotonic() + timeout
    try:
        while time.monotonic() < end:
            data = _read(decided)
            if data and data.get("id") == rid and data.get("decision") in ("approve", "reject"):
                return data["decision"]
            if not ui_alive(hm):
                return None
            time.sleep(poll)
        return None
    finally:
        for p in (pending, decided):
            try:
                p.unlink()
            except OSError:
                pass


def pending(hm: Path) -> list[dict]:
    d = queue_dir(hm) / "pending"
    if not d.exists():
        return []
    decided = queue_dir(hm) / "decided"
    now = time.time()
    out = []
    for p in sorted(d.glob("*.json")):
        if not valid_rid(p.stem):
            continue
        try:
            if now - p.stat().st_mtime > STALE_PENDING_S:
                p.unlink()
                continue
        except OSError:
            continue
        if (decided / p.name).exists():
            continue
        data = _read(p)
        if data:
            data["id"] = p.stem
            out.append(data)
    return out


def decide(hm: Path, rid: str, decision: str, always: bool = False, entry: dict | None = None) -> None:
    if not valid_rid(rid):
        raise ValueError(f"invalid approval id: {rid!r}")
    if decision not in ("approve", "reject"):
        raise ValueError(f"invalid decision: {decision!r}")
    if always and decision == "approve":
        shown = entry if entry is not None else _read(_dir(hm, "pending") / f"{rid}.json")
        if shown:
            remember(hm, str(shown.get("tool", "")), str(shown.get("detail", "")))
    _write(_dir(hm, "decided") / f"{rid}.json", {"id": rid, "decision": decision, "ts": time.time()})
