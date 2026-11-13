from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path, PurePath

from hivemind.paths import WorkspacePaths
from hivemind.store.files import (
    TeamError,
    load_channels,
    load_json,
    load_team,
    load_yaml,
    read_events,
    read_text,
    save_json,
)
from hivemind.store.models import Event, Message, Task, Team, base_agent_id, tier_of

STATUS_SYMBOL = {
    "working": "●",
    "idle": "○",
    "blocked": "◆",
    "needs you": "!",
    "done": "✓",
    "off": "·",
    "paused": "‖",
}
ACTIVE_TYPES = {"tool_use", "file_edit", "tool_start", "subagent_start", "message", "memory", "delegate", "prompt"}


def parse_ts(ts: str) -> float:
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()
    except Exception:
        return 0.0


def age_text(seconds: float) -> str:
    if seconds < 0:
        seconds = 0
    if seconds < 60:
        return f"{int(seconds)}s"
    if seconds < 3600:
        return f"{int(seconds // 60)}m"
    if seconds < 86400:
        return f"{int(seconds // 3600)}h"
    return f"{int(seconds // 86400)}d"


def display_path(path) -> str:
    text = str(path)
    home = str(Path.home())
    if text.lower().startswith(home.lower()):
        text = "~" + text[len(home):]
    return text if len(text) <= 48 else "…" + text[-47:]


def short_path(p: str) -> str:
    if not p:
        return ""
    if " " in p.strip() and not ("/" in p or "\\" in p):
        return p
    try:
        return PurePath(p.replace("\\", "/")).name or p
    except Exception:
        return p


def describe(ev: Event) -> str:
    text = _describe(ev)
    client = ev.extra.get("client") if ev.extra else None
    return f"{text} (via {client})" if client else text


def _describe(ev: Event) -> str:
    t = ev.type
    d = ev.detail or ""
    if t == "file_edit":
        return f"editing {short_path(d)}"
    if t == "tool_use":
        if ev.tool in ("Read",):
            return f"reading {short_path(d)}"
        if ev.tool in ("Grep", "Glob"):
            return f"searching {d[:40]}"
        if ev.tool in ("Bash", "PowerShell"):
            return f"$ {d[:50]}"
        if ev.tool == "WebFetch":
            return f"web {d[:50]}"
        if ev.tool == "WebSearch":
            return f"search web: {d[:40]}"
        return f"{ev.tool} {d[:40]}".strip()
    if t == "tool_start":
        return f"$ {d[:50]}"
    if t == "message":
        rec = ev.extra.get("recipient") or (d.split("->")[-1].strip() if "->" in d else "")
        return f"→ {rec}"
    if t == "memory":
        return "remembering"
    if t == "subagent_start":
        return "started"
    if t == "subagent_stop":
        return "done"
    if t == "delegate":
        return f"delegated to {ev.extra.get('target', '')}"
    if t == "prompt":
        return f"user: {d[:50]}"
    if t == "route":
        level = ev.extra.get("level", "?")
        model = str(ev.extra.get("model", "")).capitalize()
        forced = f", forced by {ev.extra['override']}:" if ev.extra.get("override") else f", score {ev.extra.get('score', '?')}"
        return f"routed {level} → {model}{forced}"
    if t == "notice":
        return d[:70]
    if t == "agent_stop_requested":
        return f"you stopped {d or ev.extra.get('agent_id', 'an agent')}"
    if t == "subagent_stop" and ev.extra.get("outcome") in ("killed", "stopped", "failed"):
        return f"{ev.extra.get('title') or 'agent'} {ev.extra.get('outcome')}"
    if t == "route_fix":
        return f"route corrected: {d[:50]}"
    if t == "blocked":
        return f"blocked: {d[:60]}"
    if t == "attention":
        return f"needs you: {d[:60]}"
    if t == "injection":
        return f"⚠ injection suspected: {d[:50]}"
    if t == "status":
        return f"status: {d}"
    return f"{t} {d[:50]}".strip()


@dataclass
class AgentStatus:
    id: str
    name: str
    status: str = "off"
    variant: str = ""
    task: int | None = None
    activity: str = ""
    last_ts: float = 0.0
    last_type: str = ""
    last_tool: str = ""
    recent: list[str] = field(default_factory=list)
    runs_today: dict[str, int] = field(default_factory=lambda: {"chat": 0, "work": 0, "deep": 0})
    color: str = "blue"
    running: bool = False
    message_to: str = ""
    message_ts: float = 0.0
    done_ts: float = 0.0
    paused: bool = False
    worker: bool = False
    model: str = ""
    description: str = ""
    agent_type: str = ""

    @property
    def symbol(self) -> str:
        return STATUS_SYMBOL.get(self.status, "·")


WORKER_LINGER_S = 90
WORKER_COLORS = {"frontend": "cyan", "backend": "green", "test": "yellow", "docs": "purple", "devops": "orange",
                 "security": "red", "data": "blue", "research": "pink"}


class WorkspaceState:
    def __init__(self, root: Path):
        self.root = root
        self.paths = WorkspacePaths(root)
        self.team: Team = Team()
        self.team_errors: list[str] = []
        self.tasks: list[Task] = []
        self.task_errors: list[str] = []
        self.channels: dict[str, list[Message]] = {}
        self.events: deque[Event] = deque(maxlen=5000)
        self.skipped_events = 0
        self.events_seen = 0
        self._offset = 0
        self.control: dict = {}
        self.security: list[dict] = []
        self.session: dict = {}
        self.layout: dict = {}
        self.workers: list = []
        self.version = 0
        self._status_cache: tuple | None = None
        self._stamps: dict[str, int] = {}

    def reload(self, changed: set[str] | None = None) -> None:
        everything = changed is None
        names = {Path(c).name for c in (changed or set())}
        joined = " ".join(str(c).replace("\\", "/") for c in (changed or set()))
        if everything or "team.yaml" in names:
            try:
                self.team = load_team(self.paths)
                self.team_errors = []
            except TeamError as e:
                self.team_errors = e.messages
        if everything or "/tasks/" in joined:
            self._load_tasks()
        if everything or "/channels/" in joined:
            self.channels = load_channels(self.paths)
        if everything or "events.jsonl" in names:
            self._load_events()
        if everything or "state.json" in names:
            self.control = load_json(self.paths.state, {})
        if everything or "security.jsonl" in names or "security-resolved.json" in names:
            self._load_security()
        if everything or "session.json" in names:
            self.session = load_json(self.paths.session, {})
        if everything or "layout.yaml" in names:
            self.layout = load_yaml(self.paths.layout, {}) or {}
        if everything or "/workers/" in joined:
            from hivemind.workers import all_workers

            self.workers = all_workers(self.root)
        self.version += 1
        self._status_cache = None

    def _stamp_of(self, path: Path) -> int:
        try:
            st = path.stat()
            return st.st_mtime_ns ^ st.st_size
        except OSError:
            return 0

    def _dir_stamp(self, path: Path) -> int:
        total = self._stamp_of(path)
        try:
            for child in path.iterdir():
                total ^= self._stamp_of(child) + hash(child.name)
        except OSError:
            pass
        return total

    def refresh_changed(self) -> bool:
        p = self.paths
        current = {
            "team.yaml": self._stamp_of(p.team),
            "/tasks/": self._dir_stamp(p.tasks),
            "/channels/": self._dir_stamp(p.channels),
            "events.jsonl": self._stamp_of(p.events),
            "state.json": self._stamp_of(p.state),
            "security.jsonl": self._stamp_of(p.security_log),
            "security-resolved.json": self._stamp_of(p.hm / "security-resolved.json"),
            "session.json": self._stamp_of(p.session),
            "layout.yaml": self._stamp_of(p.layout),
            "/workers/": self._dir_stamp(p.hm / "workers"),
        }
        if not self._stamps:
            self._stamps = current
            self.reload()
            return True
        changed = {k for k, v in current.items() if self._stamps.get(k) != v}
        self._stamps = current
        if changed:
            self.reload({k if k.startswith("/") else str(p.hm / k) for k in changed})
        return bool(changed)

    def _load_tasks(self) -> None:
        from hivemind.store.files import parse_task, task_files

        cache = getattr(self, "_task_cache", {})
        fresh: dict[str, tuple[int, object]] = {}
        tasks, errors = [], []
        for p in task_files(self.paths):
            try:
                st = p.stat()
                stamp = st.st_mtime_ns ^ st.st_size
            except OSError:
                continue
            hit = cache.get(str(p))
            if hit and hit[0] == stamp:
                result = hit[1]
            else:
                try:
                    result = parse_task(read_text(p), str(p))
                except Exception as exc:
                    result = f"{p.name}: {exc}"
            fresh[str(p)] = (stamp, result)
            if isinstance(result, str):
                errors.append(result)
            else:
                tasks.append(result)
        self._task_cache = fresh
        self.tasks, self.task_errors = tasks, errors

    def _load_events(self) -> None:
        res = read_events(self.paths.events, self._offset, limit_bytes=1_500_000)
        if res.offset < self._offset:
            self.events.clear()
        self.events.extend(res.events)
        self.events_seen += len(res.events)
        self.skipped_events += res.skipped
        self._offset = res.offset

    def _load_security(self) -> None:
        from hivemind import securitylog

        self.security = securitylog.load(self.paths.hm)

    def save_control(self) -> None:
        save_json(self.paths.state, self.control)

    def task(self, tid: int | None) -> Task | None:
        if tid is None:
            return None
        for t in self.tasks:
            if t.id == tid:
                return t
        return None

    def open_security(self) -> list[dict]:
        return [e for e in self.security if e.get("status") == "open"]

    def needs_you(self) -> list[str]:
        return [e["text"] for e in self.needs_entries()]

    def needs_entries(self) -> list[dict]:
        items: list[dict] = []

        def add(kind: str, text: str, task: int | None = None, line: str = "") -> None:
            items.append({"text": text, "task": task, "line": line, "kind": kind})

        for t in self.tasks:
            if t.status == "needs_approval":
                add("approval", f"task {t.id} needs approval: {t.title}", t.id)
            if t.status == "plan_review" and self.team.approve_plans and t.plan_review.upper() == "PASS" and not t.plan_approved:
                add("plan", f"task {t.id} plan needs approval: {t.title}", t.id)
            for line in t.needs_you:
                add("log", f"task {t.id}: {line[-80:]}", t.id, line)
        now = datetime.now(UTC).timestamp()
        last_prompt = max((parse_ts(e.ts) for e in self.events if e.type in ("prompt", "stop")), default=0)
        for e in reversed(self.events):
            ts = parse_ts(e.ts)
            if now - ts > 1800:
                break
            if e.type == "attention" and ts > last_prompt:
                add("attention", f"{e.agent}: {e.detail[:80]}", e.task)
                break
        from hivemind import approvals

        for entry in approvals.pending(self.paths.hm):
            add("tool", f"approve? {entry.get('agent', 'manager')}: {entry.get('tool', '')} {str(entry.get('detail', ''))[:60]}")
        blocked = (self.control.get("blocked_tasks") or {})
        for tid, reason in blocked.items():
            add("paused", f"task {tid} paused: {reason}", int(tid) if str(tid).isdigit() else None)
        return items

    def live_agents(self, now: float | None = None) -> list[AgentStatus]:
        from hivemind import live
        from hivemind.titles import title_for

        now = now or datetime.now(UTC).timestamp()
        key = (self.version, self.events_seen, int(now))
        cached = getattr(self, "_live_cache", None)
        if cached and cached[0] == key:
            return cached[1]
        colors = {a.id: a.color for a in self.team.agents}
        workers = {w.id: w for w in self.workers}
        out = []
        for e in live.live_agents(self.events, now, describe=describe, team_colors=colors,
                                  title_of=lambda t: title_for(t, "", "", self.root)):
            w = workers.get(e.agent_type)
            st = AgentStatus(e.key, e.title, status=e.status, variant=e.agent_type, task=e.task, activity=e.activity,
                             last_ts=e.last_ts, last_type=e.last_type, last_tool=e.last_tool, recent=list(e.recent),
                             color=WORKER_COLORS.get(w.role_key, "blue") if w else e.color, running=True, done_ts=e.done_ts,
                             worker=w is not None, model=w.model if w else "", description=e.description, agent_type=e.agent_type)
            out.append(st)
        self._live_cache = (key, out)
        return out

    def agent_statuses(self, now: float | None = None) -> list[AgentStatus]:
        now = now or datetime.now(UTC).timestamp()
        key = (self.version, len(self.events), int(now))
        cached = self._status_cache
        if cached and cached[0] == key:
            return cached[1]
        result = self._compute_statuses(now)
        self._status_cache = (key, result)
        return result

    def _compute_statuses(self, now: float) -> list[AgentStatus]:
        today = datetime.now(UTC).strftime("%Y-%m-%d")
        out: dict[str, AgentStatus] = {"manager": AgentStatus("manager", "Manager", color="yellow")}
        for a in self.team.agents:
            out[a.id] = AgentStatus(a.id, a.name, color=a.color)
            out[a.id].paused = bool(self.control.get("agents", {}).get(a.id, {}).get("paused"))
        open_sub: dict[str, float] = {}
        last_event: dict[str, Event] = {}
        recent_events: dict[str, deque] = {}
        for ev in self.events:
            base = base_agent_id(ev.agent or "manager")
            if base in ("ask", "ask-quick"):
                base = "manager"
            if base == "intern" and "intern" not in out:
                out["intern"] = AgentStatus("intern", "Intern", color="cyan")
            st = out.get(base)
            if st is None:
                continue
            ts = parse_ts(ev.ts)
            if ev.type == "subagent_start":
                open_sub[base] = ts
                if ev.ts.startswith(today):
                    st.runs_today[tier_of(ev.agent)] = st.runs_today.get(tier_of(ev.agent), 0) + 1
            if ev.type == "subagent_stop":
                open_sub.pop(base, None)
                st.done_ts = ts
            if ev.type == "session_end" and base == "manager":
                open_sub.clear()
            if ev.type in ("session_start", "session_end", "compact"):
                if base == "manager":
                    st.running = ev.type != "session_end"
                continue
            st.last_ts = ts
            st.last_type = ev.type
            st.last_tool = ev.tool
            st.variant = ev.agent
            if ev.task is not None:
                st.task = ev.task
            last_event[base] = ev
            recent_events.setdefault(base, deque(maxlen=5)).append(ev)
            if ev.type == "message":
                st.message_to = base_agent_id(str(ev.extra.get("recipient") or ""))
                st.message_ts = ts
        for aid, ev in last_event.items():
            st = out.get(aid)
            if st is not None:
                st.activity = describe(ev)
                st.recent = [f"{e.ts[11:19]} {describe(e)}" for e in recent_events.get(aid, ())]
        needs = {}
        for t in self.tasks:
            for line in t.needs_you:
                who = line.split(":")[0].split()[-1] if ":" in line else ""
                needs[base_agent_id(who)] = line
        for aid, st in out.items():
            if aid in open_sub:
                st.running = True
            age = now - st.last_ts if st.last_ts else 1e9
            if st.paused:
                st.status = "paused"
            elif aid in needs:
                st.status = "needs you"
                st.activity = needs[aid].split(":", 1)[-1].strip()[:60]
            elif st.last_type in ("blocked", "attention") and age < 600:
                st.status = "blocked" if st.last_type == "blocked" else "needs you"
            elif st.done_ts and now - st.done_ts < 3 and aid not in open_sub:
                st.status = "done"
            elif aid in open_sub or (st.last_type in ACTIVE_TYPES and age < 60):
                st.status = "working"
            elif st.last_ts and age < 3600:
                st.status = "idle"
            else:
                st.status = "off" if aid != "manager" or not st.running else "idle"
            if aid != "manager" and aid not in open_sub and age > 600 and st.status in ("idle", "off"):
                st.running = False
            elif aid != "manager" and (aid in open_sub or age < 600):
                st.running = True
        return list(out.values())

    def runs_by_task(self) -> dict[int, dict[str, int]]:
        out: dict[int, dict[str, int]] = {}
        for ev in self.events:
            if ev.type == "subagent_start" and ev.task is not None:
                d = out.setdefault(ev.task, {"chat": 0, "work": 0, "deep": 0})
                d[tier_of(ev.agent)] = d.get(tier_of(ev.agent), 0) + 1
        return out

    def amendments(self, task: Task) -> int:
        return sum(1 for ln in task.log_lines if "! needs plan" in ln.lower() or "amend" in ln.lower())

    def failed_reviews(self, task: Task) -> int:
        return sum(1 for ln in task.log_lines if "review: fail" in ln.lower() or "fail" in ln.lower() and "review" in ln.lower())
