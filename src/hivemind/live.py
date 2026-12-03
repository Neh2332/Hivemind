from __future__ import annotations

from collections.abc import Callable, Iterable
from datetime import datetime

DONE_LINGER_S = 8.0
MANAGER_IDLE_S = 900.0
STALE_SUBAGENT_S = 1800.0
COLORS = ("blue", "green", "purple", "orange", "pink", "cyan", "red", "yellow")
STOPPED_OUTCOMES = {"killed", "stopped", "failed", "error", "cancelled", "canceled", "timeout"}
MAIN_TYPES = {"prompt", "route", "tool_use", "tool_start", "file_edit", "delegate", "stop", "session_start", "approval_requested",
              "approval_asked", "approval_withdrawn", "approved", "rejected", "blocked", "memory", "message", "attention"}


class Live:
    __slots__ = ("key", "agent_type", "title", "description", "agent_id", "started", "last_ts", "last_type", "last_tool", "done_ts",
                 "task", "activity", "recent", "status", "color", "events", "session")

    def __init__(self, key: str, agent_type: str, title: str, started: float) -> None:
        self.key = key
        self.agent_type = agent_type
        self.title = title
        self.description = ""
        self.agent_id = ""
        self.started = started
        self.last_ts = started
        self.last_type = ""
        self.last_tool = ""
        self.done_ts = 0.0
        self.task: int | None = None
        self.activity = ""
        self.recent: list[str] = []
        self.status = "working"
        self.color = "blue"
        self.events = 0
        self.session = ""


def parse_ts(ts: str) -> float:
    try:
        return datetime.fromisoformat(str(ts).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _color(title: str) -> str:
    return COLORS[sum(map(ord, title)) % len(COLORS)]


def live_agents(events: Iterable, now: float, describe: Callable | None = None, team_colors: dict | None = None,
                title_of: Callable[[str], str] | None = None) -> list[Live]:
    describe = describe or (lambda ev: f"{ev.type} {ev.detail or ''}".strip())
    team_colors = team_colors or {}
    subs: dict[str, Live] = {}
    open_by_type: dict[str, list[str]] = {}
    manager = Live("manager", "manager", "Manager", 0.0)
    manager.color = "yellow"
    manager_open: set[str] = set()
    counter = 0
    for ev in events:
        ts = parse_ts(ev.ts)
        extra = ev.extra or {}
        agent = ev.agent or "manager"
        aid = str(extra.get("agent_id") or "")
        if ev.type == "subagent_start":
            counter += 1
            key = f"sub:{aid}" if aid else f"sub:{agent}:{counter}"
            title = str(extra.get("title") or "") or (title_of(agent) if title_of else agent)
            entry = Live(key, agent, title, ts)
            entry.agent_id = aid
            entry.description = str(extra.get("description") or "")
            entry.task = ev.task
            entry.color = team_colors.get(agent.removesuffix("-chat").removesuffix("-deep")) or _color(title)
            entry.session = ev.session or ""
            subs[key] = entry
            open_by_type.setdefault(agent, []).append(key)
            continue
        if ev.type in ("subagent_stop", "agent_stop_requested"):
            key = f"sub:{aid}" if aid and f"sub:{aid}" in subs else (
                "" if ev.type == "agent_stop_requested" else next((k for k in reversed(open_by_type.get(agent, [])) if subs[k].done_ts == 0), ""))
            if key and not subs[key].done_ts:
                outcome = str(extra.get("outcome") or "")
                stopped = ev.type == "agent_stop_requested" or outcome in STOPPED_OUTCOMES
                _close(subs[key], ts, "stopped" if stopped else "done", ev.detail if not stopped and ev.detail else "")
                for keys in open_by_type.values():
                    if key in keys:
                        keys.remove(key)
            continue
        if ev.type == "user_stop" or (ev.type == "session_end" and (agent == "manager" or not agent)):
            for k, entry in subs.items():
                if not entry.done_ts and (ev.type == "user_stop" or not ev.session or entry.session == ev.session):
                    _close(entry, ts, "stopped", "")
                    for keys in open_by_type.values():
                        if k in keys:
                            keys.remove(k)
        if agent == "manager" or not agent:
            if ev.type == "session_start":
                manager_open.add(ev.session or "")
            elif ev.type == "session_end":
                manager_open.discard(ev.session or "")
            if ev.type in MAIN_TYPES:
                _touch(manager, ev, ts, describe)
            continue
        key = f"sub:{aid}" if aid and f"sub:{aid}" in subs else next((k for k in reversed(open_by_type.get(agent, [])) if subs[k].done_ts == 0), "")
        if key:
            _touch(subs[key], ev, ts, describe)
    out: list[Live] = []
    recent_manager = manager.last_ts and now - manager.last_ts < MANAGER_IDLE_S
    if recent_manager or (manager_open and manager.last_ts and now - manager.last_ts < 4 * MANAGER_IDLE_S):
        manager.status = _status(manager, now)
        out.append(manager)
    for entry in sorted(subs.values(), key=lambda e: e.started):
        if entry.done_ts:
            if now - entry.done_ts < DONE_LINGER_S:
                out.append(entry)
            continue
        if now - entry.last_ts > STALE_SUBAGENT_S:
            continue
        entry.status = _status(entry, now)
        out.append(entry)
    return out


def _close(entry: Live, ts: float, status: str, note: str) -> None:
    entry.done_ts = ts
    entry.status = status
    if note:
        entry.activity = note[:80]
    elif status == "stopped":
        entry.activity = "stopped"


def _touch(entry: Live, ev, ts: float, describe: Callable) -> None:
    entry.last_ts = max(entry.last_ts, ts)
    entry.last_type = ev.type
    entry.last_tool = ev.tool or ""
    entry.events += 1
    if ev.task is not None:
        entry.task = ev.task
    text = describe(ev)
    entry.activity = text
    entry.recent = (entry.recent + [f"{ev.ts[11:19]} {text}"])[-5:]


def _status(entry: Live, now: float) -> str:
    if entry.last_type in ("approval_requested", "approval_asked", "attention") and now - entry.last_ts < 600:
        return "needs you"
    if entry.last_type == "blocked" and now - entry.last_ts < 120:
        return "blocked"
    if entry.key == "manager":
        return "working" if now - entry.last_ts < 90 and entry.last_type not in ("stop",) else "idle"
    return "working"
