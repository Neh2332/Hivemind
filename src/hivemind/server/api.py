from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi import Path as PathParam
from pydantic import BaseModel, ConfigDict, Field

from hivemind import __version__, actions, approvals, filelock
from hivemind.server import serialize
from hivemind.server.workspaces import StateCache, UnknownWorkspace, entry_for, root_for
from hivemind.store.models import BOARD_COLUMNS, STATUSES

router = APIRouter(prefix="/api")
_context_cache: dict[str, tuple[float, int]] = {}
_counts: dict[str, tuple[tuple, dict]] = {}
_counts_lock = threading.Lock()
ACTIVE_STATUSES = ("planning", "plan_review", "in_progress", "in_review", "changes_requested")
FRESH_NS = 2_000_000_000


def cache(request: Request) -> StateCache:
    return request.app.state.states


def resolve(slug: str) -> Path:
    try:
        return root_for(slug)
    except UnknownWorkspace:
        raise HTTPException(404, f"No workspace '{slug}'.")


def run_action(fn, *args, **kw) -> dict:
    try:
        res = fn(*args, **kw)
    except actions.ActionError as e:
        raise HTTPException(409, str(e))
    if not res.ok:
        raise HTTPException(409, res.message + (f"\n{res.detail}" if res.detail else ""))
    return {"ok": True, "message": res.message}


def context_tokens(transcript: str | None) -> int | None:
    if not transcript:
        return None
    p = Path(transcript)
    try:
        mtime = p.stat().st_mtime
    except OSError:
        return None
    hit = _context_cache.get(transcript)
    if hit and hit[0] == mtime:
        return hit[1]
    from hivemind.transcripts import context_tokens as count

    value = count(p)
    _context_cache[transcript] = (mtime, value)
    return value


def combined_agents(state) -> list[dict]:
    now = time.time()
    out = [serialize.agent(s) for s in state.agent_statuses(now)]
    out += [serialize.agent(s) for s in state.live_agents(now) if s.id.startswith("sub:")]
    return out


class WorkspaceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    folder: str | None = None
    template: str = "blank"


class WorkspacePatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    icon: str | None = Field(default=None, max_length=4)
    color: str | None = None
    paused: bool | None = None
    archived: bool | None = None


class TaskCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    kind: Literal["dev", "quick"] = "dev"
    assignee: str = ""
    goal: str = ""
    criteria: str = ""


class Move(BaseModel):
    status: str


class Approve(BaseModel):
    override: bool = False


class Changes(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    what: Literal["plan", "code"] = "code"


class Note(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


class NeedsLine(BaseModel):
    line: str = Field(min_length=1, max_length=8000)


class Decision(BaseModel):
    decision: Literal["approve", "reject", "pass"]
    always: bool = False
    answers: dict[str, Annotated[str, Field(max_length=approvals.ANSWER_CAP)]] | None = None
    note: str | None = Field(None, max_length=approvals.NOTE_CAP)
    mode: Literal["default", "acceptEdits"] | None = None


class AutoApprove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    on: bool
    hours: float = Field(1.0, ge=0.25, le=72, allow_inf_nan=False)


class SecurityResolve(BaseModel):
    status: Literal["dismissed", "quarantined"]


class Paused(BaseModel):
    paused: bool


class ManagerModel(BaseModel):
    model: Literal["opus", "sonnet"]


@router.get("/health")
def health() -> dict:
    import sys

    build = sys.getwindowsversion().build if sys.platform == "win32" else None
    return {"ok": True, "version": __version__, "platform": sys.platform, "windows_build": build}


def _task_counts(paths) -> dict:
    from hivemind.store import files

    sig = []
    fresh = False
    now = time.time_ns()
    for p in files.task_files(paths):
        try:
            st = p.stat()
        except OSError:
            fresh = True
            continue
        sig.append((p.name, st.st_mtime_ns, st.st_size))
        fresh = fresh or now - st.st_mtime_ns < FRESH_NS
    key = str(paths.root)
    with _counts_lock:
        hit = _counts.get(key)
    if hit and hit[0] == tuple(sig) and not fresh:
        return hit[1]
    tasks, _ = files.load_tasks(paths)
    counts = {
        "tasks": len(tasks),
        "active": sum(t.status in ACTIVE_STATUSES for t in tasks),
        "needs_tasks": sum(1 for t in tasks if t.status == "needs_approval" or t.needs_you),
    }
    with _counts_lock:
        if fresh:
            _counts.pop(key, None)
        else:
            _counts[key] = (tuple(sig), counts)
    return counts


@router.get("/workspaces")
def list_workspaces(archived: bool = False) -> list[dict]:
    from hivemind.paths import WorkspacePaths
    from hivemind.registry import load_registry

    out = []
    for e in load_registry():
        if e.archived and not archived:
            continue
        root = Path(e.path).expanduser()
        paths = WorkspacePaths(root)
        item = serialize.workspace(e)
        item["ready"] = paths.team.exists()
        if item["ready"]:
            counts = _task_counts(paths)
            item["tasks"] = counts["tasks"]
            item["active"] = counts["active"]
            item["needs_you"] = counts["needs_tasks"] + len(approvals.pending(paths.hm))
        out.append(item)
    return out


@router.post("/workspaces", status_code=201)
def create_workspace(body: WorkspaceCreate) -> dict:
    from hivemind.init import SettingsUnreadable, init_workspace
    from hivemind.paths import default_workspaces_root
    from hivemind.registry import find_entry, load_defaults
    from hivemind.wsops import name_problem

    problem = name_problem(body.name)
    if problem:
        raise HTTPException(422, problem)
    d = load_defaults()
    base = Path(d.workspaces_root).expanduser() if d.workspaces_root else default_workspaces_root()
    folder = Path(body.folder).expanduser() if body.folder else base / body.name
    if str(folder).replace("/", "\\").startswith("\\\\"):
        raise HTTPException(422, "Network folders are not supported.")
    try:
        report = init_workspace(folder, template=body.template, name=body.name)
    except SettingsUnreadable as exc:
        raise HTTPException(409, str(exc))
    entry = find_entry(folder)
    if entry is None:
        raise HTTPException(500, "The workspace was created but is not in the registry.")
    return {**serialize.workspace(entry), "warnings": list(report.warnings)}


@router.patch("/workspaces/{slug}")
def patch_workspace(slug: str, body: WorkspacePatch) -> dict:
    from hivemind.registry import COLORS, update

    try:
        entry_for(slug)
    except UnknownWorkspace:
        raise HTTPException(404, f"No workspace '{slug}'.")
    changes = body.model_dump(exclude_none=True)
    if "color" in changes and changes["color"] not in COLORS:
        raise HTTPException(422, f"color must be one of {', '.join(COLORS)}")
    entry = update(slug, **changes)
    if entry is None:
        raise HTTPException(404, f"No workspace '{slug}'.")
    return serialize.workspace(entry)


@router.get("/ws/{slug}/overview")
def overview(slug: str, request: Request) -> dict:
    from hivemind.gitclient import head_branch
    from hivemind.launch import manager_model

    root = resolve(slug)
    state, lock = cache(request).get(root)
    with lock:
        counts = {s: 0 for s in STATUSES}
        for t in state.tasks:
            counts[t.status] = counts.get(t.status, 0) + 1
        pending = approvals.pending(state.paths.hm)
        return {
            "workspace": serialize.workspace(entry_for(slug)),
            "root": str(root),
            "branch": head_branch(root),
            "manager_model": manager_model(root),
            "memory": state.team.memory,
            "approve_plans": state.team.approve_plans,
            "use_branches": state.team.use_branches,
            "paused": bool(state.control.get("paused")),
            "stopped": bool(state.control.get("stopped")),
            "counts": counts,
            "needs_you": state.needs_you(),
            "approvals": len(pending),
            "open_security": len(state.open_security()),
            "agents": combined_agents(state),
            "team_errors": list(state.team_errors),
            "task_errors": list(state.task_errors),
            "context_tokens": context_tokens(state.session.get("transcript_path")),
            "session_id": state.session.get("session_id"),
        }


@router.get("/ws/{slug}/agents")
def agents(slug: str, request: Request) -> list[dict]:
    state, lock = cache(request).get(resolve(slug))
    with lock:
        return combined_agents(state)


@router.get("/ws/{slug}/team")
def team(slug: str, request: Request) -> dict:
    state, lock = cache(request).get(resolve(slug))
    with lock:
        return {"team": state.team.model_dump(), "errors": list(state.team_errors)}


@router.get("/ws/{slug}/tasks")
def tasks(slug: str, request: Request, status: str | None = None) -> dict:
    state, lock = cache(request).get(resolve(slug))
    with lock:
        rows = [serialize.task_summary(t) for t in sorted(state.tasks, key=lambda t: t.id) if not status or t.status == status]
        return {
            "tasks": rows,
            "columns": [{"title": title, "statuses": list(sts)} for title, sts in BOARD_COLUMNS],
            "errors": list(state.task_errors),
        }


@router.get("/ws/{slug}/tasks/{tid}")
def task(slug: str, tid: int, request: Request) -> dict:
    state, lock = cache(request).get(resolve(slug))
    with lock:
        t = state.task(tid)
        if t is None:
            raise HTTPException(404, f"No task {tid}.")
        out = serialize.task_full(t, state.paths.plans)
        out["events"] = [serialize.event(e) for e in state.events if e.task == tid][-200:]
        out["messages"] = [serialize.message(m) for ch in state.channels.values() for m in ch if m.task == tid]
        out["messages"].sort(key=lambda m: m["ts"])
        return out


@router.post("/ws/{slug}/tasks", status_code=201)
def create_task(slug: str, body: TaskCreate) -> dict:
    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import load_team

    root = resolve(slug)
    team_cfg = load_team(WorkspacePaths(root))
    assignee = body.assignee.strip()
    if assignee and assignee not in ("intern", "ask") and team_cfg.get(assignee) is None:
        raise HTTPException(422, f"Unknown assignee '{assignee}'.")
    try:
        t = actions.create_task(root, body.title.strip(), assignee=assignee, kind=body.kind, goal=body.goal, criteria=body.criteria)
    except actions.ActionError as e:
        raise HTTPException(409, str(e))
    return serialize.task_summary(t)


@router.post("/ws/{slug}/tasks/{tid}/move")
def move(slug: str, tid: int, body: Move) -> dict:
    return run_action(actions.move_task, resolve(slug), tid, body.status)


@router.post("/ws/{slug}/tasks/{tid}/approve-plan")
def approve_plan(slug: str, tid: int) -> dict:
    return run_action(actions.approve_plan, resolve(slug), tid)


@router.post("/ws/{slug}/tasks/{tid}/approve")
def approve(slug: str, tid: int, body: Approve) -> dict:
    return run_action(actions.approve_task, resolve(slug), tid, override=body.override)


@router.post("/ws/{slug}/tasks/{tid}/request-changes")
def request_changes(slug: str, tid: int, body: Changes) -> dict:
    return run_action(actions.request_changes, resolve(slug), tid, body.text, body.what)


@router.post("/ws/{slug}/tasks/{tid}/notes")
def add_note(slug: str, tid: int, body: Note) -> dict:
    return run_action(actions.add_user_note, resolve(slug), tid, body.text)


@router.post("/ws/{slug}/tasks/{tid}/resolve")
def resolve_needs(slug: str, tid: int) -> dict:
    return run_action(actions.resolve_needs_you, resolve(slug), tid)


@router.post("/ws/{slug}/tasks/{tid}/needs/resolve")
def resolve_needs_line(slug: str, tid: int, body: NeedsLine) -> dict:
    return run_action(actions.resolve_needs, resolve(slug), tid, body.line)


@router.get("/ws/{slug}/events")
def events(
    slug: str,
    request: Request,
    limit: int = Query(200, ge=1, le=5000),
    agent: str | None = None,
    task: int | None = None,
    type: str | None = None,
) -> list[dict]:
    state, lock = cache(request).get(resolve(slug))
    with lock:
        rows = [e for e in state.events if (not agent or e.agent == agent) and (task is None or e.task == task) and (not type or e.type == type)]
        return [serialize.event(e) for e in rows[-limit:]]


@router.get("/ws/{slug}/channels")
def channels(slug: str, request: Request, limit: int = Query(200, ge=1, le=2000)) -> list[dict]:
    state, lock = cache(request).get(resolve(slug))
    with lock:
        out = []
        for name, msgs in sorted(state.channels.items()):
            out.append({"name": name, "count": len(msgs), "messages": [serialize.message(m) for m in msgs[-limit:]]})
        return out


@router.get("/ws/{slug}/approvals")
def pending_approvals(slug: str) -> list[dict]:
    root = resolve(slug)
    return approvals.pending(root / ".hivemind")


@router.post("/ws/{slug}/approvals/{rid}")
def decide(slug: str, rid: str, body: Decision) -> dict:
    hm = resolve(slug) / ".hivemind"
    entry = next((p for p in approvals.pending(hm) if p.get("id") == rid), None)
    if entry is None:
        raise HTTPException(404, "That approval is no longer waiting. It was answered or timed out.")
    kind = entry.get("kind", "tool")
    asked = {q.get("question") for q in entry.get("questions") or [] if isinstance(q, dict)}
    if body.always and kind in approvals.INTERACTIVE_KINDS:
        raise HTTPException(422, "Always is not available for questions and plans.")
    if kind == "question" and body.decision == "approve" and not body.answers:
        raise HTTPException(422, "Answer each question, or choose Answer in terminal.")
    if body.answers is not None and (kind != "question" or set(body.answers) != asked):
        raise HTTPException(422, "Answers must be for a question, with one answer for each question asked.")
    if body.mode is not None and kind != "plan":
        raise HTTPException(422, "A mode can only be set when approving a plan.")
    try:
        saved = approvals.decide(hm, rid, body.decision, always=body.always, entry=entry, answers=body.answers, note=body.note, mode=body.mode)
    except ValueError as e:
        raise HTTPException(422, str(e))
    if saved is None:
        raise HTTPException(409, "Already answered in another window.")
    if not saved:
        return {"ok": True, "message": "Approved this time. The Always rule was not saved; choose Always again next time."}
    if body.decision == "pass":
        return {"ok": True, "message": "Left for Claude's own dialog."}
    return {"ok": True, "message": "Approved." if body.decision == "approve" else "Rejected. Claude was told not to retry."}


@router.get("/ws/{slug}/approvals/always")
def always_rules(slug: str) -> dict:
    return {"rules": approvals.always_rules(resolve(slug) / ".hivemind")}


@router.delete("/ws/{slug}/approvals/always/{rule_id}")
def forget_always(slug: str, rule_id: Annotated[str, PathParam(pattern=r"^[0-9a-f]{16}$")]) -> dict:
    hm = resolve(slug) / ".hivemind"
    try:
        removed = approvals.forget(hm, rule_id)
    except filelock.LockBusy:
        raise HTTPException(409, "Another change to the saved approvals is in progress. Try again.")
    if not removed:
        raise HTTPException(404, "That rule is no longer saved.")
    return {"ok": True}


def auto_state() -> dict:
    until = approvals.auto_until()
    return {"on": until > 0, "until": until}


@router.get("/approvals/auto")
def auto_approve_state() -> dict:
    return auto_state()


@router.post("/approvals/auto")
def set_auto_approve(body: AutoApprove) -> dict:
    approvals.set_auto(body.on, body.hours)
    return auto_state()


@router.get("/ws/{slug}/security")
def security(slug: str, request: Request) -> list[dict]:
    state, lock = cache(request).get(resolve(slug))
    with lock:
        return [{**e, "index": i} for i, e in enumerate(state.security)]


@router.post("/ws/{slug}/security/{ref}")
def resolve_security(slug: str, ref: str, body: SecurityResolve) -> dict:
    return run_action(actions.resolve_security, resolve(slug), ref, body.status)


@router.get("/ws/{slug}/needs")
def needs(slug: str, request: Request) -> dict:
    state, lock = cache(request).get(resolve(slug))
    with lock:
        entries = state.needs_entries()
        return {"items": [e["text"] for e in entries], "entries": entries, "approvals": approvals.pending(state.paths.hm), "security": len(state.open_security())}


@router.post("/ws/{slug}/control/stop-run")
def stop_run(slug: str) -> dict:
    return run_action(actions.stop_run, resolve(slug))


@router.post("/ws/{slug}/control/pause")
def pause_workspace(slug: str, body: Paused) -> dict:
    return run_action(actions.set_workspace_paused, resolve(slug), body.paused)


@router.post("/ws/{slug}/manager/model")
def manager_model(slug: str, body: ManagerModel) -> dict:
    return run_action(actions.set_manager_model, resolve(slug), body.model)


@router.post("/ws/{slug}/agents/{aid}/pause")
def pause_agent(slug: str, aid: str, body: Paused) -> dict:
    return run_action(actions.set_agent_paused, resolve(slug), aid, body.paused)


@router.post("/ws/{slug}/agents/{aid}/stop")
def stop_agent(slug: str, aid: str, request: Request) -> dict:
    root = resolve(slug)
    state, lock = cache(request).get(root)
    with lock:
        live = next((s for s in state.live_agents() if s.id == aid), None)
    if live is None or live.status in ("done", "stopped"):
        raise HTTPException(409, "That agent is not running.")
    return run_action(actions.stop_subagent, root, aid, live.name)


@router.get("/ws/{slug}/memory")
def memory(slug: str, q: str = "", type: str | None = None, limit: int = Query(30, ge=1, le=200)) -> list[dict]:
    from hivemind.memory import MemoryIndex
    from hivemind.paths import WorkspacePaths

    root = resolve(slug)
    with MemoryIndex(WorkspacePaths(root)) as idx:
        idx.refresh()
        found = idx.search(q, type_=type, limit=limit) if q.strip() else idx.recent(limit=limit, type_=type)
    return [
        {"id": e.id, "title": e.title, "type": e.type, "path": e.path, "task": e.task, "date": e.date, "trust": e.trust,
         "snippet": e.snippet, "body": e.body}
        for e in found
    ]
