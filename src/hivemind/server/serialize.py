from __future__ import annotations

from pathlib import Path

from hivemind.state import AgentStatus, describe
from hivemind.store.models import Event, Message, Task, WorkspaceEntry


def workspace(e: WorkspaceEntry) -> dict:
    return {
        "slug": e.slug,
        "name": e.name,
        "path": e.path,
        "color": e.color,
        "icon": e.icon,
        "priority": e.priority,
        "paused": e.paused,
        "archived": e.archived,
        "created": e.created,
    }


def agent(st: AgentStatus) -> dict:
    return {
        "id": st.id,
        "name": st.name,
        "status": st.status,
        "kind": "manager" if st.id == "manager" else "subagent" if st.id.startswith("sub:") else "team",
        "variant": st.variant,
        "task": st.task,
        "activity": st.activity,
        "last_ts": st.last_ts or None,
        "recent": list(st.recent),
        "runs_today": dict(st.runs_today),
        "color": st.color,
        "running": st.running,
        "paused": st.paused,
        "worker": st.worker,
        "model": st.model,
        "description": st.description,
        "agent_type": st.agent_type,
    }


def task_summary(t: Task) -> dict:
    return {
        "id": t.id,
        "title": t.title,
        "status": t.status,
        "kind": t.kind,
        "assignee": t.assignee,
        "branch": t.branch,
        "created": t.created,
        "plan_review": t.plan_review,
        "review": t.review,
        "verdict": t.verdict,
        "plan_approved": t.plan_approved,
        "needs_you": t.needs_you,
        "last_status": t.last_status_line,
    }


def task_full(t: Task, plans_dir: Path) -> dict:
    from hivemind.store.files import read_text

    plan_path = plans_dir / f"{t.stem}.md"
    raw = read_text(Path(t.path)) if t.path and Path(t.path).exists() else ""
    return {
        **task_summary(t),
        "sections": dict(t.sections),
        "log": t.log_lines,
        "path": t.path,
        "markdown": raw,
        "plan": read_text(plan_path) if plan_path.exists() else None,
        "plan_path": str(plan_path) if plan_path.exists() else None,
    }


def event(ev: Event) -> dict:
    return {
        "ts": ev.ts,
        "type": ev.type,
        "agent": ev.agent,
        "task": ev.task,
        "tool": ev.tool,
        "detail": ev.detail,
        "text": describe(ev),
        "via": ev.extra.get("via"),
    }


def message(m: Message) -> dict:
    return {
        "ts": m.ts,
        "sender": m.sender,
        "recipient": m.recipient,
        "task": m.task,
        "body": m.body,
        "channel": m.channel,
        "signed": m.signed,
        "flags": list(m.flags),
    }
