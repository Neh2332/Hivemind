from __future__ import annotations

import json
import re
import time
from datetime import UTC, datetime
from pathlib import Path

from hivemind import atomicio, filelock
from hivemind.policy import check_transition, parse_front, set_front_value

TRACKED = ("status", "kind", "plan_review", "review", "plan_approved")
TASK_NAME_RE = re.compile(r"^\d+-")
FRESH_NS = 2_000_000_000


def _now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _load(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    return data if isinstance(data, dict) else {}


def _save(path: Path, data: dict) -> None:
    atomicio.write_json(path, data)


def _stat(p: Path, now: int) -> list | None:
    try:
        st = p.stat()
    except OSError:
        return None
    return None if now - st.st_mtime_ns < FRESH_NS else [st.st_mtime_ns, st.st_size]


def _stats(tasks_dir: Path) -> dict:
    now = time.time_ns()
    return {p.name: _stat(p, now) for p in tasks_dir.glob("*.md") if TASK_NAME_RE.match(p.name)}


def task_lock(root: Path, timeout: float = filelock.USER_WAIT_S):
    return filelock.workspace_lock(root, "tasks", timeout)


def _append_log(text: str, line: str) -> str:
    m = re.search(r"(?m)^## Log[^\n]*\n", text)
    if not m:
        return text.rstrip("\n") + f"\n\n## Log\n{line}\n"
    nxt = re.search(r"(?m)^## ", text[m.end():])
    end = m.end() + nxt.start() if nxt else len(text)
    section = text[m.end():end].rstrip("\n")
    section = (section + "\n" if section else "") + line + "\n"
    if nxt:
        section += "\n"
    return text[: m.end()] + section + text[end:]


def sync_snapshot(root: Path, actor: str = "agent", timeout: float = filelock.USER_WAIT_S) -> list[str]:
    tasks_dir = root / ".hivemind" / "tasks"
    if not tasks_dir.exists():
        return []
    stats = _stats(tasks_dir)
    snap = _load(root / ".hivemind" / "taskstate.json")
    if None not in stats.values() and snap.get("_stat") == stats and set(snap) - {"_stat"} == set(stats):
        return []
    with task_lock(root, timeout):
        return _sync(root, actor)


def _sync(root: Path, actor: str) -> list[str]:
    hm = root / ".hivemind"
    snap_path = hm / "taskstate.json"
    loaded = _load(snap_path)
    snap = dict(loaded)
    old_stat = snap.pop("_stat", None)
    if not isinstance(old_stat, dict):
        old_stat = {}
    approve_plans = bool(_load(hm / "policy.json").get("approve_plans"))
    messages: list[str] = []
    seen: dict = {}
    new_stats: dict = {}
    tasks_dir = hm / "tasks"
    stats = _stats(tasks_dir)
    for name in sorted(stats):
        p = tasks_dir / name
        st = stats[name]
        old = snap.get(name)
        if not isinstance(old, dict):
            old = None
        if st is not None and old is not None and old_stat.get(name) == st:
            seen[name], new_stats[name] = old, st
            continue
        try:
            text = p.read_text(encoding="utf-8")
        except Exception:
            if old is not None:
                seen[name] = old
            continue
        meta = parse_front(text)
        current = {k: meta.get(k) for k in TRACKED}
        if old is not None and all(old.get(k) == current.get(k) for k in TRACKED):
            seen[name], new_stats[name] = old, st
            continue
        plan_exists = (hm / "plans" / f"{p.stem}.md").exists()
        reason = check_transition(old, meta, plan_exists, approve_plans, "user" if actor == "user" else "agent")
        if reason:
            prev = old or {"status": "backlog"}
            fixed = set_front_value(text, "status", str(prev.get("status") or "backlog"))
            if meta.get("plan_approved") is True and prev.get("plan_approved") is not True:
                fixed = set_front_value(fixed, "plan_approved", "false")
            line = f"- {_now()} workflow: reverted {meta.get('status')} -> {prev.get('status')} by {actor}. {reason}"
            fixed = _append_log(fixed, line)
            atomicio.write_text(p, fixed)
            st = _stat(p, time.time_ns())
            messages.append(f"task {name}: {reason}")
            seen[name] = {k: prev.get(k) if k in ("status", "plan_approved") else current.get(k) for k in TRACKED}
        else:
            seen[name] = current
        new_stats[name] = st
    out = {**seen, "_stat": new_stats}
    if out != loaded:
        _save(snap_path, out)
    return messages


def bless(root: Path, names: list[str], timeout: float = filelock.USER_WAIT_S) -> None:
    hm = root / ".hivemind"
    snap_path = hm / "taskstate.json"
    with task_lock(root, timeout):
        snap = _load(snap_path)
        stat = snap.get("_stat")
        changed = False
        for name in names:
            if isinstance(stat, dict) and name in stat:
                del stat[name]
                changed = True
            p = hm / "tasks" / name
            try:
                meta = parse_front(p.read_text(encoding="utf-8"))
            except Exception:
                continue
            current = {k: meta.get(k) for k in TRACKED}
            if snap.get(name) != current:
                snap[name] = current
                changed = True
        if changed:
            _save(snap_path, snap)
