from __future__ import annotations

import contextlib
import re
import shutil
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path

from hivemind import atomicio, filelock, gitops, reviews, securitylog
from hivemind.paths import WorkspacePaths
from hivemind.store import files as store
from hivemind.store.files import (
    append_task_log,
    dump_task,
    load_task,
    load_team,
    now_iso,
    save_task,
    write_event,
)
from hivemind.store.models import STATUSES, Task
from hivemind.workflow import bless, sync_snapshot

QUARANTINE_FROM = ("channels", "research", "plans", "tasks", "memory")
AGENT_ID_RE = re.compile(r"^[\w-]{4,64}$")
STOPPED_AGENT_TTL_S = 6 * 3600
BUSY = "Hivemind is busy saving another change. Try again in a moment."


class ActionError(Exception):
    pass


@dataclass
class ActionResult:
    message: str
    ok: bool = True
    detail: str = ""


def quarantine_source(root: Path, source: str) -> Path | None:
    if not source or source.replace("/", "\\").startswith("\\\\") or ":" in Path(source).name:
        return None
    rel = Path(source).as_posix().removeprefix(".hivemind/")
    if Path(rel).is_absolute() or Path(rel).drive:
        return None
    hm = (root / ".hivemind").resolve()
    try:
        candidate = (hm / rel).resolve()
        inner = candidate.relative_to(hm)
    except (OSError, ValueError):
        return None
    if not inner.parts or inner.parts[0] not in QUARANTINE_FROM or len(inner.parts) < 2:
        return None
    return candidate


def _task(root: Path, tid: int) -> Task:
    try:
        task = load_task(WorkspacePaths(root), tid)
    except ValueError as e:
        raise ActionError(str(e)) from None
    if task is None:
        raise ActionError(f"No task {tid}.")
    return task


def _sync_agent_edits(root: Path) -> None:
    for msg in sync_snapshot(root, actor="agent"):
        write_event(WorkspacePaths(root), {"type": "workflow_reverted", "agent": "agent", "detail": msg})


@contextlib.contextmanager
def _task_edit(root: Path, tid: int) -> Iterator[Task]:
    try:
        with filelock.workspace_lock(root, "tasks", filelock.USER_WAIT_S):
            _sync_agent_edits(root)
            task = _task(root, tid)
            before = dump_task(task)
            yield task
            if dump_task(task) != before:
                save_task(task)
                bless(root, [Path(task.path).name])
    except filelock.LockBusy:
        raise ActionError(BUSY) from None
    except OSError as exc:
        raise ActionError(f"Could not save the task: {exc}") from None


def _add_note(task: Task, note: str) -> None:
    task.sections["User notes"] = (task.sections.get("User notes", "") + f"\n- {now_iso()} {note}").strip()


def move_task(root: Path, tid: int, status: str) -> ActionResult:
    if status not in STATUSES:
        raise ActionError(f"Unknown status '{status}'.")
    with _task_edit(root, tid) as task:
        if status == "done" and task.branch and gitops.branch_exists(root, task.branch):
            raise ActionError("Use Approve in Review to merge and finish a task with a branch.")
        task.status = status  # type: ignore[assignment]
        append_task_log(task, f"user: moved to {status} in Hivemind")
    write_event(WorkspacePaths(root), {"type": "status", "agent": "user", "task": tid, "detail": status})
    return ActionResult(f"Task {tid} moved to {status}.")


def approve_plan(root: Path, tid: int) -> ActionResult:
    with _task_edit(root, tid) as task:
        task.plan_approved = True
        append_task_log(task, "user: plan approved in Hivemind")
        _add_note(task, "Plan approved.")
    write_event(WorkspacePaths(root), {"type": "plan_approved", "agent": "user", "task": tid})
    return ActionResult(f"Plan for task {tid} approved. Tell the manager to continue.")


def mark_done(root: Path, tid: int, note: str) -> ActionResult:
    with _task_edit(root, tid) as task:
        task.status = "done"
        _add_note(task, note)
        append_task_log(task, f"user: {note}")
    write_event(WorkspacePaths(root), {"type": "approved", "agent": "user", "task": tid, "detail": note})
    return ActionResult(note)


def approve_task(root: Path, tid: int, override: bool = False) -> ActionResult:
    task = _task(root, tid)
    if task.verdict != "PASS" and not override:
        raise ActionError("Approve needs a PASS review. Approve with override to skip it.")
    if not task.branch:
        return mark_done(root, tid, "Approved by user (no branch to merge).")
    team = load_team(WorkspacePaths(root))
    base = team.base_branch or gitops.base_branch(root)
    res = gitops.merge_task(root, task.branch, base, task.verdict, override=override)
    if not res.ok:
        extra = ("\nConflicting files:\n" + "\n".join(res.conflicts)) if res.conflicts else ""
        return ActionResult(res.message, ok=False, detail=extra.strip())
    gitops.remove_worktree(root, tid)
    return mark_done(root, tid, f"Approved and merged {task.branch} into {base}.")


def request_changes(root: Path, tid: int, text: str, what: str = "code") -> ActionResult:
    text = " ".join(text.split())
    if not text:
        raise ActionError("Say what should change.")
    if what not in ("plan", "code"):
        raise ActionError("what must be plan or code.")
    with _task_edit(root, tid) as task:
        _add_note(task, f"Changes requested ({what}): {text}")
        if what == "plan":
            task.plan_review = ""
            task.status = "planning"
        else:
            task.status = "changes_requested"
            task.review = ""
        append_task_log(task, f"user: requested changes ({what})")
    write_event(WorkspacePaths(root), {"type": "changes_requested", "agent": "user", "task": tid, "detail": text[:120]})
    return ActionResult(f"Task {tid}: changes requested. The manager reads User notes.")


def add_user_note(root: Path, tid: int, text: str) -> ActionResult:
    text = " ".join(text.split())
    if not text:
        raise ActionError("The note is empty.")
    with _task_edit(root, tid) as task:
        _add_note(task, text)
        append_task_log(task, "user: added a note")
    return ActionResult(f"Note added to task {tid}.")


def resolve_needs_you(root: Path, tid: int) -> ActionResult:
    with _task_edit(root, tid) as task:
        lines = []
        changed = 0
        for line in task.sections.get("Log", "").splitlines():
            low = line.lower()
            if ("! needs you" in low or "! injection suspected" in low) and "[resolved]" not in low:
                line = f"{line} [resolved]"
                changed += 1
            lines.append(line)
        if changed:
            task.sections["Log"] = "\n".join(lines)
    if not changed:
        return ActionResult(f"Nothing open on task {tid}.")
    return ActionResult(f"Resolved {changed} item(s) on task {tid}.")


def resolve_needs(root: Path, tid: int, line: str) -> ActionResult:
    target = line.rstrip()
    with _task_edit(root, tid) as task:
        lines = task.sections.get("Log", "").splitlines()
        for i, cur in enumerate(lines):
            if cur.rstrip() == target:
                if "[resolved]" not in cur.lower():
                    lines[i] = f"{cur.rstrip()} [resolved]"
                    task.sections["Log"] = "\n".join(lines)
                    return ActionResult(f"Resolved on task {tid}.")
                break
            if cur.rstrip() == f"{target} [resolved]":
                break
        else:
            raise ActionError(f"Task {tid} has no log line like that. It may have been edited.")
    return ActionResult(f"Already resolved on task {tid}.")


def _reviews(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except reviews.ReviewError as e:
        raise ActionError(str(e)) from None
    except filelock.LockBusy:
        raise ActionError(BUSY) from None
    except OSError as exc:
        raise ActionError(f"Could not save the review comments: {exc}") from None


def add_comment(root: Path, tid: int, body: str, *, author: str = "user", target: str = "code", path: str = "",
                line: int | None = None, side: str = "", line_text: str = "", pending: bool = False,
                in_reply_to: str = "") -> tuple[dict, str]:
    task = _task(root, tid)
    c = _reviews(reviews.add, root, task, author=author, body=body, target=target, path=path, line=line, side=side,
                 line_text=line_text, pending=pending, in_reply_to=in_reply_to)
    if author != "user" or c["state"] == "pending":
        return c, ""
    data = reviews.load(root, task)
    return c, reviews.claude_reply(task, c, data) if c["in_reply_to"] else reviews.claude_single(task, c, data)


def resolve_comment(root: Path, tid: int, cid: str, resolved: bool = True, by: str = "user") -> ActionResult:
    _reviews(reviews.set_resolved, root, _task(root, tid), cid, resolved, by)
    return ActionResult(f"Resolved {cid}." if resolved else f"Reopened {cid}.")


def delete_comment(root: Path, tid: int, cid: str) -> ActionResult:
    _reviews(reviews.delete, root, _task(root, tid), cid)
    return ActionResult(f"Deleted {cid}.")


def submit_review(root: Path, tid: int, event: str, body: str = "", target: str = "code",
                  override: bool = False) -> tuple[ActionResult, str]:
    task = _task(root, tid)
    data = reviews.load(root, task)
    pend = reviews.pending(data, target)
    summary = body.strip()
    _reviews(reviews.check_submit, event, target, summary, bool(pend))
    if event == "approve" and target == "code":
        res = approve_task(root, tid, override)
        if not res.ok:
            return res, ""
    elif event == "approve":
        res = approve_plan(root, tid)
    elif event == "request_changes":
        res = request_changes(root, tid, reviews.changes_text(task, summary, pend, data), what=target)
    else:
        with _task_edit(root, tid) as t:
            append_task_log(t, f"user: review comments ({len(pend)})")
        res = ActionResult(f"Review posted with {len(pend)} comment{'' if len(pend) == 1 else 's'}.")
    try:
        _, posted = _reviews(reviews.submit, root, task, event, summary, target)
    except ActionError as e:
        if event == "comment":
            raise
        try:
            now = _task(root, tid).status
        except ActionError:
            now = "its new status"
        res = ActionResult(res.message, detail=f"The task is now {now}, but the comments are still pending: {e} "
                                               "Finish review again to post them.")
        posted = pend
    if event == "approve":
        return res, ""
    return res, reviews.claude_review(task, event, target, summary, posted, reviews.load(root, task))


def create_task(root: Path, title: str, assignee: str = "", kind: str = "dev", goal: str = "", criteria: str = "") -> Task:
    paths = WorkspacePaths(root)
    team = load_team(paths)
    try:
        with filelock.workspace_lock(root, "tasks", filelock.USER_WAIT_S):
            _sync_agent_edits(root)
            task = store.create_task(paths, title, assignee=assignee, kind=kind, goal=goal, criteria=criteria, branch=team.use_branches)
            bless(root, [Path(task.path).name])
    except filelock.LockBusy:
        raise ActionError(BUSY) from None
    except OSError as exc:
        raise ActionError(f"Could not create the task: {exc}") from None
    write_event(paths, {"type": "task_created", "agent": "user", "task": task.id, "detail": task.title})
    return task


def _update_control(root: Path, change: Callable[[dict], None]) -> None:
    def apply(data: dict) -> bool:
        change(data)
        return True

    try:
        atomicio.update_json(WorkspacePaths(root).state, apply, lock_path=filelock.workspace_lock_path(root, "state"),
                             timeout=filelock.USER_WAIT_S)
    except filelock.LockBusy:
        raise ActionError(BUSY) from None
    except OSError as exc:
        raise ActionError(f"Could not save state.json: {exc}") from None


def _set(key: str, value) -> Callable[[dict], None]:
    def change(ctl: dict) -> None:
        ctl[key] = value

    return change


def stop_run(root: Path) -> ActionResult:
    _update_control(root, _set("stopped", True))
    write_event(WorkspacePaths(root), {"type": "user_stop", "agent": "user", "detail": "stop requested"})
    return ActionResult("Stop requested. The next tool call is blocked and Claude is told to stop.")


def set_workspace_paused(root: Path, paused: bool) -> ActionResult:
    _update_control(root, _set("paused", bool(paused)))
    return ActionResult("Workspace paused: no new delegation." if paused else "Workspace resumed.")


def set_manager_model(root: Path, model: str) -> ActionResult:
    from hivemind import init

    if model not in ("opus", "sonnet"):
        raise ActionError("The manager runs on opus or sonnet.")
    try:
        init.set_manager_model(root, model)
    except (OSError, ValueError) as exc:
        raise ActionError(f"Could not switch the manager: {exc}")
    write_event(WorkspacePaths(root), {"type": "manager_model", "agent": "user", "detail": model})
    return ActionResult(f"The manager now runs on {model.capitalize()} at high effort. Restart the manager chat to switch the running one.")


def set_agent_paused(root: Path, agent_id: str, paused: bool) -> ActionResult:
    if agent_id.startswith("sub:"):
        raise ActionError("Running subagents can't be paused. Stop it instead.")
    team = load_team(WorkspacePaths(root))
    if team.get(agent_id) is None:
        raise ActionError(f"No team agent '{agent_id}'.")
    def change(ctl: dict) -> None:
        agents = ctl.get("agents")
        if not isinstance(agents, dict):
            agents = ctl["agents"] = {}
        entry = agents.get(agent_id)
        if not isinstance(entry, dict):
            entry = agents[agent_id] = {}
        entry["paused"] = bool(paused)

    _update_control(root, change)
    return ActionResult(f"{agent_id}: {'paused' if paused else 'resumed'}.")


def stop_subagent(root: Path, aid: str, name: str = "") -> ActionResult:
    agent_id = aid.removeprefix("sub:")
    if not aid.startswith("sub:") or not AGENT_ID_RE.match(agent_id):
        raise ActionError("Hivemind cannot address this agent; stop the whole run instead.")
    def change(ctl: dict) -> None:
        now = time.time()
        old = ctl.get("stopped_agents")
        stopped = {k: v for k, v in (old if isinstance(old, dict) else {}).items() if _fresh(v, now)}
        stopped[agent_id] = now
        ctl["stopped_agents"] = stopped

    _update_control(root, change)
    write_event(WorkspacePaths(root), {"type": "agent_stop_requested", "agent": "user", "agent_id": agent_id, "detail": name or agent_id})
    return ActionResult(f"Stopping {name or agent_id}: its next action is refused and it is told to stop.")


def _fresh(stamp, now: float) -> bool:
    try:
        return now - float(stamp) < STOPPED_AGENT_TTL_S
    except (TypeError, ValueError):
        return False


def _find_security(entries: list[dict], ref) -> dict | None:
    ref = str(ref)
    if securitylog.ID_RE.fullmatch(ref):
        return next((e for e in entries if e.get("id") == ref), None)
    if ref.isascii() and ref.isdecimal() and len(ref) < 10:
        i = int(ref)
        if 0 <= i < len(entries):
            return entries[i]
    return None


def clear_security(root: Path) -> ActionResult:
    try:
        n = securitylog.clear(WorkspacePaths(root).hm)
    except filelock.LockBusy:
        raise ActionError(BUSY) from None
    except OSError as exc:
        raise ActionError(f"Could not save the change: {exc}") from None
    if not n:
        return ActionResult("No handled security flags to clear.")
    return ActionResult(f"Cleared {n} handled security flag{'' if n == 1 else 's'} from the Inbox.")


def resolve_security(root: Path, ref: str | int, status: str) -> ActionResult:
    if status not in securitylog.STATUSES:
        raise ActionError("status must be dismissed or quarantined.")
    paths = WorkspacePaths(root)
    entries = securitylog.load(paths.hm)
    entry = _find_security(entries, ref)
    if entry is None:
        raise ActionError("No such security item.")
    message = "Dismissed."
    if status == "quarantined":
        src = quarantine_source(root, str(entry.get("source", "")))
        if src is None:
            raise ActionError("Not moved: the flagged file is not inside .hivemind's agent folders, so Hivemind will not touch it.")
        if src.exists() and src.is_file():
            dest = paths.quarantine / f"{int(time.time())}-{src.name}"
            try:
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(src), str(dest))
            except OSError as exc:
                raise ActionError(f"Could not move {src.name}: {exc}") from None
            message = f"Moved {src.name} to .hivemind/quarantine/."
    ids = [entry["id"]] + [o["id"] for o in entries if o.get("status") == "open" and o.get("source") == entry.get("source")]
    try:
        securitylog.resolve(paths.hm, list(dict.fromkeys(ids)), status, source=str(entry.get("source", "")))
    except filelock.LockBusy:
        raise ActionError(BUSY) from None
    except OSError as exc:
        raise ActionError(f"Could not save the resolution: {exc}") from None
    tid = entry.get("task")
    if tid is not None:
        def change(ctl: dict) -> None:
            blocked = ctl.get("blocked_tasks")
            if isinstance(blocked, dict):
                blocked.pop(str(tid), None)

        _update_control(root, change)
    return ActionResult(message)
