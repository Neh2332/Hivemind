from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import re
from datetime import datetime, timedelta
from pathlib import Path

from fastapi import APIRouter, FastAPI, HTTPException, Request
from pydantic import BaseModel, Field

from hivemind import ambient, approvals, autopilot, resume
from hivemind.agent.session import ChatError
from hivemind.server.api import resolve
from hivemind.server.chat_api import manager_ready, manager_target

router = APIRouter(prefix="/api/ws/{slug}/autopilot")
log = logging.getLogger("hivemind.server")
EVENTS_TAIL_BYTES = 64 * 1024
EVENTS_WIDE_BYTES = 1024 * 1024
WAKE_TOPICS = {"events", "approvals", "control"}
ERROR_RE = re.compile(r"^\s*(Error\b|error:)")
NO_BEADS = "Beads is not set up in this workspace."
HM_TYPED = "Waiting: text was just sent to Claude."
BREAKER_OPEN = "The circuit breaker is open. Press Reset first."


class StartBody(BaseModel):
    max_loops: int | None = Field(None, ge=1, le=200)
    max_per_hour: int | None = Field(None, ge=1, le=120)


def _now() -> datetime:
    return datetime.now()


def read_turns(root: Path, window: int = EVENTS_TAIL_BYTES) -> tuple[dict | None, bool]:
    path = root / ".hivemind" / "events.jsonl"
    try:
        with open(path, "rb") as fh:
            fh.seek(0, 2)
            size = fh.tell()
            fh.seek(max(0, size - window))
            raw = fh.read()
    except OSError:
        return None, True
    truncated = size > window
    lines = raw.decode("utf-8", "replace").splitlines()
    if truncated and lines:
        lines = lines[1:]
    last_stop = None
    last_kind = ""
    for line in lines:
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if not isinstance(ev, dict) or ev.get("agent", "manager") != "manager" or ev.get("type") not in ("prompt", "stop"):
            continue
        last_kind = ev["type"]
        if last_kind == "stop":
            last_stop = ev
    if truncated and not last_kind:
        return read_turns(root, EVENTS_WIDE_BYTES) if window < EVENTS_WIDE_BYTES else (None, False)
    return last_stop, last_kind != "prompt"


def error_line(tail: str) -> str:
    found = [line.strip() for line in (tail or "").splitlines() if ERROR_RE.match(line)]
    return found[-1][:300] if found else ""


def beads_ready(root: Path) -> bool:
    from hivemind import beads

    return beads.bd_exe() is not None and (root / ".beads").is_dir()


def observe(root: Path) -> dict:
    from hivemind import beads, gitclient

    tree = ""
    if gitclient.available():
        status = gitclient.git(root, "status", "--porcelain=v1")
        head = gitclient.git(root, "rev-parse", "HEAD")
        tree = hashlib.sha1((status.stdout + "\0" + head.stdout).encode("utf-8")).hexdigest()
    listed = beads.issues(root)
    closed = sum(1 for i in listed.data if i.get("status") == "closed") if listed.ok and isinstance(listed.data, list) else 0
    ready = beads.ready(root)
    rows = ready.data if ready.ok and isinstance(ready.data, list) else []
    top = rows[0] if rows else None
    try:
        ambient.record(root, "top_task", {"id": top["id"], "title": top["title"], "priority": top.get("priority")} if top else None)
    except Exception:
        log.exception("could not record the top task")
    return {"baseline": {"tree": tree, "closed": closed}, "ready_count": len(rows), "ready_ok": ready.ok}


def control_paused(root: Path) -> bool:
    try:
        data = json.loads((root / ".hivemind" / "state.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return False
    return isinstance(data, dict) and bool(data.get("paused"))


class Driver:
    def __init__(self, app: FastAPI, slug: str, root: Path) -> None:
        self.app = app
        self.slug = slug
        self.root = root
        self.lock = asyncio.Lock()
        self.tasks: set[asyncio.Task] = set()
        self.timer: asyncio.TimerHandle | None = None

    async def terminal(self):
        return await manager_target(self.app, self.slug)

    def poke(self) -> None:
        task = asyncio.get_running_loop().create_task(self.wake())
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def close(self) -> None:
        if self.timer is not None:
            self.timer.cancel()
            self.timer = None
        for task in list(self.tasks):
            task.cancel()

    async def wake(self) -> None:
        async with self.lock:
            try:
                await self.step()
            except Exception:
                log.exception("autopilot step failed for %s", self.slug)

    async def _finish(self, state: dict) -> None:
        await asyncio.to_thread(autopilot.save, self.root, state)
        if not state["on"]:
            drivers(self.app).pop(self.slug, None)
            self.close()

    def _hour_timer(self, now: datetime) -> None:
        if self.timer is not None:
            self.timer.cancel()
        nxt = (now + timedelta(hours=1)).replace(minute=0, second=1, microsecond=0)
        self.timer = asyncio.get_running_loop().call_later((nxt - now).total_seconds(), self.poke)

    async def step(self) -> None:
        root = self.root
        state = await asyncio.to_thread(autopilot.load, root)
        loaded = json.dumps(state, sort_keys=True)
        if not state["on"]:
            drivers(self.app).pop(self.slug, None)
            self.close()
            return
        term = await self.terminal()
        if term.exited:
            await self._finish(autopilot.stop(state, _now(), "The Claude chat closed."))
            return
        last_stop, idle = await asyncio.to_thread(read_turns, root)
        stop_ts = str(last_stop.get("ts", "")) if last_stop else ""
        new_stop = bool(stop_ts) and stop_ts != state["last_stop_ts"]
        if new_stop:
            state["last_stop_ts"] = stop_ts
        if new_stop and state["state"] == "running":
            seen = await asyncio.to_thread(observe, root)
            tail = str(last_stop.get("tail") or last_stop.get("detail") or "")
            progress = seen["baseline"] != state["baseline"]
            state["baseline"] = seen["baseline"]
            state, action = autopilot.turn_ended(state, _now(), autopilot.parse_status(tail), progress,
                                                 seen["ready_count"] if seen["ready_ok"] else 1, error_line(tail))
            if action != "send":
                await self._finish(state)
                return
        elif state["state"] == "running" or not idle:
            if new_stop:
                await asyncio.to_thread(autopilot.save, root, state)
            return
        await self.try_send(state, loaded)

    async def try_send(self, state: dict, loaded: str = "") -> None:
        root = self.root
        now = _now()
        pending = await asyncio.to_thread(approvals.pending, root / ".hivemind")
        paused = await asyncio.to_thread(control_paused, root)
        term = await self.terminal()
        gate = autopilot.may_send(state, now, len(pending), paused, not term.exited)
        if gate == "stop":
            await self._finish(autopilot.stop(state, now, "The Claude chat closed."))
            return
        if gate == "wait":
            state["state"] = "waiting"
            state["last_reason"] = autopilot.wait_reason(state, now, len(pending), paused)
            if autopilot.sent_this_hour(state, now) >= state["max_per_hour"]:
                self._hour_timer(now)
            if json.dumps(state, sort_keys=True) != loaded:
                await asyncio.to_thread(autopilot.save, root, state)
            return
        if not term.claim(resume.QUIET_S):
            state["state"] = "waiting"
            state["last_reason"] = HM_TYPED
            if json.dumps(state, sort_keys=True) != loaded:
                await asyncio.to_thread(autopilot.save, root, state)
            if self.timer is not None:
                self.timer.cancel()
            self.timer = asyncio.get_running_loop().call_later(resume.QUIET_S, self.poke)
            return
        try:
            await term.send(autopilot.prompt(), mode="queue" if term._busy() else "start")
        except ChatError as e:
            log.warning("autopilot could not send for %s: %s", self.slug, e)
            state["state"] = "waiting"
            state["last_reason"] = str(e)
            if json.dumps(state, sort_keys=True) != loaded:
                await asyncio.to_thread(autopilot.save, root, state)
            return
        state = autopilot.mark_sent(state, now)
        await asyncio.to_thread(autopilot.save, root, state)


def drivers(app: FastAPI) -> dict[str, Driver]:
    found = getattr(app.state, "autopilot_drivers", None)
    if found is None:
        found = app.state.autopilot_drivers = {}

        def listener(slug: str | None, topics: set[str]) -> None:
            driver = found.get(slug) if slug else None
            if driver is not None and topics & WAKE_TOPICS:
                driver.poke()

        app.state.autopilot_listener = listener
        app.state.hub.add_listener(listener)
    return found


def shutdown(app: FastAPI) -> None:
    found = getattr(app.state, "autopilot_drivers", None) or {}
    for driver in list(found.values()):
        driver.close()
    found.clear()
    listener = getattr(app.state, "autopilot_listener", None)
    if listener is not None:
        app.state.hub.remove_listener(listener)


def _answer(request: Request, slug: str, state: dict) -> dict:
    return {**state, "terminal": manager_ready(request.app, slug)}


def _lock(request: Request, slug: str) -> contextlib.AbstractAsyncContextManager:
    found = drivers(request.app).get(slug)
    return found.lock if found is not None else contextlib.nullcontext()


@router.get("")
async def get_autopilot(slug: str, request: Request) -> dict:
    root = resolve(slug)
    state = await asyncio.to_thread(autopilot.load, root)
    if state["on"] and slug not in drivers(request.app):
        state = autopilot.stop(state, _now(), "Hivemind restarted, so Autopilot stopped.")
        await asyncio.to_thread(autopilot.save, root, state)
    return _answer(request, slug, state)


@router.post("/start")
async def start_autopilot(slug: str, request: Request, body: StartBody | None = None) -> dict:
    root = resolve(slug)
    body = body or StartBody()
    chat = request.app.state.chats.get(slug)
    if chat is not None and chat.refused:
        raise HTTPException(409, chat.refused)
    if not await asyncio.to_thread(beads_ready, root):
        raise HTTPException(409, NO_BEADS)
    found = drivers(request.app)
    driver = found.get(slug)
    created = driver is None
    if created:
        driver = found[slug] = Driver(request.app, slug, root)
    async with driver.lock:
        state = await asyncio.to_thread(autopilot.load, root)
        if state["on"] and found.get(slug) is driver and not created:
            return _answer(request, slug, state)
        if state["breaker"] == "open":
            if created and found.get(slug) is driver:
                found.pop(slug, None)
            raise HTTPException(409, BREAKER_OPEN)
        seen = await asyncio.to_thread(observe, root)
        last_stop, _idle = await asyncio.to_thread(read_turns, root)
        state = autopilot.start(state, _now(), body.max_loops, body.max_per_hour)
        state["baseline"] = seen["baseline"]
        state["last_stop_ts"] = str(last_stop.get("ts", "")) if last_stop else ""
        await asyncio.to_thread(autopilot.save, root, state)
        found[slug] = driver
    await driver.wake()
    return _answer(request, slug, await asyncio.to_thread(autopilot.load, root))


async def _halt(request: Request, slug: str, change) -> dict:
    root = resolve(slug)
    found = drivers(request.app)
    async with _lock(request, slug):
        state = change(await asyncio.to_thread(autopilot.load, root), _now())
        await asyncio.to_thread(autopilot.save, root, state)
        driver = found.pop(slug, None)
    if driver is not None:
        driver.close()
    return _answer(request, slug, state)


@router.post("/stop")
async def stop_autopilot(slug: str, request: Request) -> dict:
    return await _halt(request, slug, lambda state, now: autopilot.stop(state, now, "Stopped by you."))


@router.post("/reset")
async def reset_autopilot(slug: str, request: Request) -> dict:
    return await _halt(request, slug, autopilot.reset)
