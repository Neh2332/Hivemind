from __future__ import annotations

import re

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, StrictBool

from hivemind import watch
from hivemind.server.api import resolve

router = APIRouter(prefix="/api/ws/{slug}")
AGENT_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,80}$")


class EnabledBody(BaseModel):
    enabled: StrictBool


def _note_row(e: dict) -> dict:
    task = e.get("task")
    ts = e.get("ts")
    return {
        "id": str(e.get("id") or ""),
        "ts": float(ts) if isinstance(ts, (int, float)) and not isinstance(ts, bool) else 0.0,
        "status": str(e.get("status") or ""),
        "target": str(e.get("target") or ""),
        "rule": str(e.get("rule") or ""),
        "source": str(e.get("source") or ""),
        "task": task if isinstance(task, int) and not isinstance(task, bool) else None,
        "text": str(e.get("text") or ""),
    }


@router.get("/watch/notes")
def watch_notes(slug: str, agent: str = "", limit: int = Query(100, ge=1, le=500)) -> dict:
    hm = resolve(slug) / ".hivemind"
    if agent and not AGENT_RE.match(agent):
        raise HTTPException(422, "That isn't an agent name.")
    data = watch.list_notes(hm, agent=agent or None, limit=limit)
    notes = [_note_row(e) for e in reversed(data.get("notes") or [])]
    return {"enabled": bool(data.get("enabled")), "pending": len(data.get("pending") or []), "notes": notes}


@router.post("/watch/enabled")
def set_watch_enabled(slug: str, body: EnabledBody) -> dict:
    hm = resolve(slug) / ".hivemind"
    watch.set_enabled(hm, body.enabled)
    on = watch.enabled(hm)
    if on != body.enabled:
        message = "The watcher stays off because HIVEMIND_NO_WATCH is set for this server."
    else:
        message = "The watcher is on." if on else "The watcher is off."
    return {"ok": True, "enabled": on, "message": message}
