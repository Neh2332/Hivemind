from __future__ import annotations

import threading
import time

from fastapi import APIRouter, HTTPException

from hivemind import selfupdate

router = APIRouter(prefix="/api/app")
_lock = threading.Lock()
_state: dict = {"proc": None, "started": None, "finished": None, "code": None}


def _snapshot() -> dict:
    proc = _state["proc"]
    running = False
    if proc is not None:
        code = proc.poll()
        if code is None:
            running = True
        elif _state["code"] is None:
            _state["code"] = code
            _state["finished"] = time.time()
    available, reason = selfupdate.availability()
    return {
        "available": available,
        "reason": reason,
        "running": running,
        "started": _state["started"],
        "finished": _state["finished"],
        "exit_code": _state["code"],
        "log": selfupdate.log_tail() if _state["started"] else "",
        "log_path": str(selfupdate.log_path()),
    }


@router.get("/update")
def update_status() -> dict:
    with _lock:
        return _snapshot()


@router.post("/update")
def start_update() -> dict:
    with _lock:
        snap = _snapshot()
        if snap["running"]:
            raise HTTPException(409, "An update is already running.")
        if not snap["available"]:
            raise HTTPException(412, snap["reason"])
        try:
            _state["proc"] = selfupdate.start()
        except (OSError, RuntimeError) as exc:
            raise HTTPException(409, f"Could not start the update: {exc}")
        _state.update(started=time.time(), finished=None, code=None)
        return {**_snapshot(), "message": "Updating Hivemind. It rebuilds the desktop app, then closes and reopens it."}
