from __future__ import annotations

import asyncio
import calendar
import logging
import math
import time
from pathlib import Path

from fastapi import APIRouter, FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, StrictBool

from hivemind import accounts, approvals, autopilot, resume, statusline, uiprefs
from hivemind.agent.session import ChatError
from hivemind.server.api import resolve
from hivemind.server.autopilot_api import control_paused
from hivemind.server.chat_api import manager_ready
from hivemind.store.files import load_json

router = APIRouter(prefix="/api")
log = logging.getLogger("hivemind.server")
WAKE_TOPICS = {"events", "approvals", "control"}
ISO_FORMAT = "%Y-%m-%dT%H:%M:%SZ"


class SettingsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    on: StrictBool


def enabled() -> bool:
    return bool(uiprefs.ui_prefs().get("auto_continue", True))


def set_enabled(on: bool) -> None:
    uiprefs.save_ui_prefs(auto_continue=bool(on))


def _now() -> float:
    return time.time()


def _mono() -> float:
    return time.monotonic()


def _iso(epoch: float) -> str:
    try:
        return time.strftime(ISO_FORMAT, time.gmtime(max(0.0, epoch)))
    except (OverflowError, OSError, ValueError):
        return ""


def _epoch(iso: str) -> float:
    try:
        return float(calendar.timegm(time.strptime(iso, ISO_FORMAT)))
    except ValueError:
        return 0.0


def _windows(root: Path, term) -> dict:
    found = {name: w for name, w in accounts.usage_map().get(term.account, {}).items() if name in resume.WINDOWS and isinstance(w, dict)}
    own = statusline.read(root / ".hivemind" / "usage" / f"{term.id}.json")
    if own:
        found.update(own.get("rate_limits", {}))
    return found


class Resumer:
    def __init__(self, app: FastAPI) -> None:
        self.app = app
        self.locks: dict[str, asyncio.Lock] = {}
        self.timers: dict[str, asyncio.TimerHandle] = {}
        self.tasks: set[asyncio.Task] = set()

    def lock(self, slug: str) -> asyncio.Lock:
        return self.locks.setdefault(slug, asyncio.Lock())

    def listener(self, slug: str | None, topics: set[str]) -> None:
        if "chat" in topics:
            self.poke_all()
        elif slug in self.timers and topics & WAKE_TOPICS:
            self.poke(slug)

    def poke(self, slug: str) -> None:
        task = asyncio.get_running_loop().create_task(self.wake(slug))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def poke_all(self) -> None:
        for slug in {c.slug for c in self.app.state.chats.list() if not c.exited}:
            self.poke(slug)

    def set_timer(self, slug: str, seconds: float) -> None:
        self.drop(slug)
        self.timers[slug] = asyncio.get_running_loop().call_later(seconds, self.poke, slug)

    def drop(self, slug: str) -> None:
        timer = self.timers.pop(slug, None)
        if timer is not None:
            timer.cancel()

    def close(self) -> None:
        for slug in list(self.timers):
            self.drop(slug)
        for task in list(self.tasks):
            task.cancel()

    async def wake(self, slug: str) -> None:
        async with self.lock(slug):
            try:
                await self.step(slug)
            except Exception:
                log.exception("resume step failed for %s", slug)

    async def step(self, slug: str) -> None:
        term = self.app.state.chats.get(slug)
        if term is not None:
            root = term.root
        else:
            try:
                root = resolve(slug)
            except HTTPException:
                self.drop(slug)
                return
        state = loaded = await asyncio.to_thread(resume.load, root)
        on = await asyncio.to_thread(enabled)
        chat: dict = {}
        if term is not None:
            found = await asyncio.to_thread(load_json, root / ".hivemind" / "chat" / f"{term.id}.json", {})
            chat = found if isinstance(found, dict) else {}
            if on and isinstance(chat.get("limit"), dict):
                windows = await asyncio.to_thread(_windows, root, term)
                state = resume.arm(state, chat["limit"], term=term.id, account=term.account,
                                   session_id=str(chat.get("session_id") or ""), windows=windows, now=_now())
        if state["state"] not in ("armed", "sent"):
            self.drop(slug)
            await self.persist(root, loaded, state)
            return
        now = _now()
        since = _iso(state["sent_at"] - 1) if state["state"] == "sent" else state["stop_ts"]
        moved = await asyncio.to_thread(resume.moved_on, root, since)
        pending = await asyncio.to_thread(approvals.pending, root / ".hivemind")
        paused = await asyncio.to_thread(control_paused, root)
        mono = _mono()
        live_sid = str(chat.get("session_id") or "")
        action, reason, again = resume.decide(
            state, now, enabled=on, terminal=term is not None,
            started=term is not None and chat.get("term") == term.id, busy=chat.get("busy") is True,
            approvals=len(pending), paused=paused, moved=moved,
            typed_after=term is not None and term.last_typed > _epoch(state["stop_ts"]),
            switched=bool(term and term.account and state["account"] and term.account != state["account"]),
            output_idle=mono - term.last_output if term is not None else math.inf,
            input_idle=mono - max(term.last_input, term.last_hm_write) if term is not None and (term.last_input or term.last_hm_write) else math.inf,
            same_chat=not state["session_id"] or not live_sid or live_sid == state["session_id"],
        )
        if action in ("none", "done"):
            self.drop(slug)
        elif action == "skip":
            state = resume.cancel(state, reason)
            self.drop(slug)
        elif action == "fail":
            state = {**state, "state": "failed", "reason": reason}
            self.drop(slug)
        elif action == "wait":
            state = {**state, "reason": reason}
            self.set_timer(slug, max(1.0, again))
        else:
            on_autopilot = (await asyncio.to_thread(autopilot.load, root))["on"]
            escape = state["term"] == term.id
            retry = {**state, "reason": resume.QUIET_REASON}
            loaded = state = await self.persist(root, loaded, resume.mark_sent(state, _now()))
            if not term.claim(resume.QUIET_S):
                state = retry
                self.set_timer(slug, resume.QUIET_S)
                await self.persist(root, loaded, state)
                return
            mark = _mono()
            if escape:
                await asyncio.to_thread(term.write, "\x1b")
                await asyncio.sleep(resume.ESC_GAP_S)
            if escape and (term.exited or term.last_input > mark):
                state = retry
                self.set_timer(slug, resume.QUIET_S)
            else:
                try:
                    await term.send(resume.prompt(on_autopilot), mode="queue" if term._busy() else "start")
                except ChatError as e:
                    log.warning("resume could not send for %s: %s", slug, e)
                    state = retry
                    self.set_timer(slug, resume.QUIET_S)
                else:
                    self.set_timer(slug, resume.CHECK_SENT_S)
        await self.persist(root, loaded, state)

    async def persist(self, root: Path, loaded: dict, state: dict) -> dict:
        if state == loaded:
            return state
        return await asyncio.to_thread(resume.save, root, state)


def resumer(app: FastAPI) -> Resumer:
    return app.state.resumer


def install(app: FastAPI) -> None:
    app.state.resumer = Resumer(app)
    app.state.hub.add_listener(app.state.resumer.listener)


def shutdown(app: FastAPI) -> None:
    found = getattr(app.state, "resumer", None)
    if found is None:
        return
    app.state.hub.remove_listener(found.listener)
    found.close()


async def _answer(request: Request, slug: str, state: dict) -> dict:
    return {**state, "on": await asyncio.to_thread(enabled), "terminal": manager_ready(request.app, slug)}


@router.get("/ws/{slug}/resume")
async def get_resume(slug: str, request: Request) -> dict:
    root = resolve(slug)
    state = await asyncio.to_thread(resume.load, root)
    resumer(request.app).poke(slug)
    return await _answer(request, slug, state)


@router.post("/ws/{slug}/resume/cancel")
async def cancel_resume(slug: str, request: Request) -> dict:
    root = resolve(slug)
    found = resumer(request.app)
    async with found.lock(slug):
        state = await asyncio.to_thread(resume.load, root)
        kept = resume.cancel(state, resume.CANCELLED_REASON)
        if kept != state:
            state = await asyncio.to_thread(resume.save, root, kept)
        found.drop(slug)
    return await _answer(request, slug, state)


@router.get("/resume/settings")
async def get_settings() -> dict:
    return {"on": await asyncio.to_thread(enabled)}


@router.post("/resume/settings")
async def post_settings(body: SettingsBody, request: Request) -> dict:
    await asyncio.to_thread(set_enabled, body.on)
    if body.on:
        resumer(request.app).poke_all()
    return {"on": await asyncio.to_thread(enabled)}
