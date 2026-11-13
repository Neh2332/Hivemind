from __future__ import annotations

import time

from fastapi import APIRouter, HTTPException, Query

from hivemind import shells
from hivemind.server.api import resolve

router = APIRouter(prefix="/api/ws/{slug}")


def _hm(slug: str):
    return resolve(slug) / ".hivemind"


def _entry(slug: str, sid: str) -> dict:
    if not shells.ID_RE.match(sid):
        raise HTTPException(422, "That isn't a shell id.")
    entry = shells.get(_hm(slug), sid)
    if entry is None:
        raise HTTPException(404, "Hivemind has no shell with that id.")
    return entry


FINAL_STATES = ("finished", "stopped", "unknown")


def _view(hm, entry: dict, roots) -> dict:
    if entry.get("ended") and entry.get("final_status") in FINAL_STATES:
        return {
            **entry,
            "status": entry["final_status"],
            "pids": [],
            "processes": [],
            "has_output": shells.stored_output(entry, roots) is not None,
            "size": int(entry.get("final_size") or 0),
            "can_stop": False,
        }
    path = shells.output_path(entry, roots)
    state, procs = shells.status(entry, path)
    size = 0
    if path is not None:
        try:
            size = path.stat().st_size
        except OSError:
            size = 0
    if state in ("finished", "stopped") and not entry.get("ended"):
        entry = shells.update(hm, entry["id"], ended=time.time()) or entry
    if state in FINAL_STATES and entry.get("ended"):
        entry = shells.update(hm, entry["id"], final_status=state, output=str(path) if path else "", final_size=size) or entry
    return {
        **entry,
        "status": state,
        "pids": [p["pid"] for p in procs],
        "processes": [{"pid": p["pid"], "name": p.get("name", "")} for p in procs],
        "has_output": path is not None,
        "size": size,
        "can_stop": state == "running",
    }


@router.get("/shells")
def list_shells(slug: str) -> list[dict]:
    hm = _hm(slug)
    roots = shells.temp_roots()
    return [_view(hm, e, roots) for e in shells.load(hm)]


@router.get("/shells/{sid}")
def shell_detail(slug: str, sid: str) -> dict:
    entry = _entry(slug, sid)
    return _view(_hm(slug), entry, shells.temp_roots())


@router.get("/shells/{sid}/output")
def shell_output(slug: str, sid: str, offset: int | None = Query(None, ge=0)) -> dict:
    entry = _entry(slug, sid)
    path = shells.stored_output(entry) or shells.output_path(entry)
    if path is None:
        return {"text": "", "offset": 0, "size": 0, "start": 0, "more": False, "missing": True}
    try:
        return {**shells.read_output(path, offset), "missing": False}
    except OSError as exc:
        raise HTTPException(409, f"Could not read the shell output: {exc}")


@router.post("/shells/{sid}/stop")
def stop_shell(slug: str, sid: str) -> dict:
    hm = _hm(slug)
    entry = _entry(slug, sid)
    path = shells.output_path(entry)
    state, procs = shells.status(entry, path)
    if state != "running":
        return {"ok": True, "message": "That shell is not running.", "killed": []}
    killed = shells.kill(procs)
    if not killed:
        raise HTTPException(409, "Hivemind could not stop that shell. Its processes may have ended already, or Windows refused access.")
    shells.mark_stopped(hm, sid, "you")
    return {"ok": True, "message": f"Stopped {entry.get('title') or 'the shell'}.", "killed": killed}


@router.delete("/shells/{sid}")
def remove_shell(slug: str, sid: str) -> dict:
    hm = _hm(slug)
    entry = _entry(slug, sid)
    state, _ = shells.status(entry, shells.output_path(entry))
    if state == "running":
        raise HTTPException(409, "Stop the shell before removing it from the list.")
    shells.remove(hm, sid)
    return {"ok": True}


@router.post("/shells/clear")
def clear_shells(slug: str) -> dict:
    hm = _hm(slug)
    roots = shells.temp_roots()
    removed = 0
    for e in shells.load(hm):
        state, _ = shells.status(e, shells.output_path(e, roots))
        if state != "running" and shells.remove(hm, e["id"]):
            removed += 1
    return {"ok": True, "removed": removed}
