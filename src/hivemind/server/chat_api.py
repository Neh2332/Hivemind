from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from hivemind.chatlog import Tail
from hivemind.paths import claude_home

router = APIRouter(prefix="/api")
log = logging.getLogger("hivemind.server")
WS_UNAUTHORIZED = 4401
WS_NOT_FOUND = 4404
WS_WRONG_KIND = 4409
MAX_BATCH = 200
SETTLE_S = 0.25
TRANSCRIPT_NAME = re.compile(r"^[0-9a-f-]{36}\.jsonl$")
ATTENTION_TYPES = ("permission_prompt", "elicitation_dialog")
OUTSIDE = "The transcript is outside Claude's projects folder, so Hivemind will not read it."


def transcript_path(raw) -> Path | None:
    if not isinstance(raw, str) or not raw or "\x00" in raw:
        return None
    try:
        path = Path(raw).resolve()
        base = (claude_home() / "projects").resolve()
    except (OSError, ValueError, RuntimeError):
        return None
    if not TRANSCRIPT_NAME.match(path.name):
        return None
    if not Path(os.path.normcase(path)).is_relative_to(Path(os.path.normcase(base))):
        return None
    return path


def _attention(raw) -> dict | None:
    if not isinstance(raw, dict) or raw.get("type") not in ATTENTION_TYPES:
        return None
    return {"type": raw["type"], "message": str(raw.get("message") or "")[:300], "ts": str(raw.get("ts") or "")}


def read_state(root: Path, term: str) -> tuple[dict, Path | None]:
    msg = {"t": "state", "state": "waiting", "session_id": "", "busy": False, "attention": None, "reason": "", "ts": ""}
    try:
        data = json.loads((root / ".hivemind" / "chat" / f"{term}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return msg, None
    if not isinstance(data, dict):
        return msg, None
    msg.update(session_id=str(data.get("session_id") or ""), busy=data.get("busy") is True, attention=_attention(data.get("attention")), ts=str(data.get("ts") or ""))
    path = transcript_path(data.get("transcript_path"))
    if path is None:
        return {**msg, "state": "unavailable", "reason": OUTSIDE}, None
    if not path.is_file():
        return msg, path
    return {**msg, "state": "live"}, path


def _when(text: str) -> datetime | None:
    try:
        stamp = datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        return None
    return stamp if stamp.tzinfo else stamp.astimezone()


def _later(stamp: str, since: str) -> bool:
    mark, t = _when(since), _when(stamp)
    return mark is not None and t is not None and t.replace(microsecond=0) > mark


def _newer(items: list[dict], since: str) -> bool:
    return any(_later(i.get("ts", ""), since) for i in items)


def _stops(item: dict) -> bool:
    return item.get("kind") == "notice" and (item.get("text") == "Stopped." or item.get("level") == "error")


def _watch_dirs(chat_dir: Path, path: Path | None) -> list[Path]:
    wanted = [chat_dir] + ([path.parent] if path is not None else [])
    return [next(p for p in (d, *d.parents) if p.is_dir()) for d in wanted]


class Feed:
    def __init__(self, ws: WebSocket, root: Path, term: str):
        self.ws = ws
        self.root = root
        self.term = term
        self.chat_dir = root / ".hivemind" / "chat"
        self.tail: Tail | None = None
        self.path: Path | None = None
        self.session = ""
        self.sent: dict | None = None
        self.cleared = ""
        self.stopped = ""
        self.lock = asyncio.Lock()

    async def _window(self):
        got = await asyncio.to_thread(self.tail.read_window)
        if got is None:
            self.tail = None
        return got

    async def sync(self) -> Path | None:
        async with self.lock:
            msg, path = await asyncio.to_thread(read_state, self.root, self.term)
            ts = msg.pop("ts")
            reset = None
            fresh: list[dict] = []
            if msg["state"] != "live":
                if self.tail is not None:
                    reset = ([], 0, False)
                self.tail = self.path = None
            elif self.tail is None or path != self.path or msg["session_id"] != self.session:
                self.tail, self.path, self.session, self.cleared = Tail(path), path, msg["session_id"], ""
                reset = await self._window()
            else:
                got = await asyncio.to_thread(self.tail.read_new)
                if got is None:
                    reset = await self._window()
                else:
                    fresh = got
            if reset:
                self.stopped = ""
            seen = reset[0] if reset else fresh
            stops = [i for i in seen if _stops(i)]
            if stops:
                self.stopped = stops[-1]["ts"]
            if msg["busy"] and self.stopped and _later(self.stopped, ts):
                msg["busy"] = False
            att = msg["attention"]
            if att and seen and _newer(seen, att["ts"]):
                self.cleared = att["ts"]
            if att and att["ts"] == self.cleared:
                msg["attention"] = None
            if msg != self.sent:
                self.sent = msg
                await self.ws.send_json(msg)
            if reset:
                items, before, more = reset
                await self.ws.send_json({"t": "reset", "items": items, "more": more, "before": before})
            for i in range(0, len(fresh), MAX_BATCH):
                await self.ws.send_json({"t": "items", "items": fresh[i : i + MAX_BATCH]})
            return path

    def _watched(self, path: Path | None):
        names = {f"{self.term}.json", path.name if path is not None else ""}
        ancestor = path is not None and not path.parent.is_dir()
        return lambda _change, changed: ancestor or Path(changed).name in names

    async def settle(self) -> None:
        await asyncio.sleep(SETTLE_S)
        await self.sync()

    async def run(self, stop: asyncio.Event) -> None:
        from watchfiles import awatch

        try:
            self.chat_dir.mkdir(parents=True, exist_ok=True)
            path = await self.sync()
            while not stop.is_set():
                dirs = _watch_dirs(self.chat_dir, path)
                settle = asyncio.create_task(self.settle())
                try:
                    async with contextlib.aclosing(awatch(*dirs, debounce=60, step=30, stop_event=stop, recursive=False, watch_filter=self._watched(path))) as events:
                        async for _changes in events:
                            path = await self.sync()
                            if _watch_dirs(self.chat_dir, path) != dirs:
                                break
                finally:
                    settle.cancel()
                    with contextlib.suppress(asyncio.CancelledError, Exception):
                        await settle
        except (WebSocketDisconnect, RuntimeError, FileNotFoundError):
            return
        except Exception:
            log.exception("chat feed failed")
            with contextlib.suppress(Exception):
                await self.ws.close()


@router.websocket("/terminals/{sid}/chat")
async def terminal_chat(ws: WebSocket, sid: str) -> None:
    app = ws.app
    if not app.state.ws_allowed(ws):
        await ws.close(code=WS_UNAUTHORIZED)
        return
    session = app.state.terms.get(sid)
    if session is None:
        await ws.close(code=WS_NOT_FOUND)
        return
    if session.kind != "manager":
        await ws.close(code=WS_WRONG_KIND)
        return
    await ws.accept()
    stop = asyncio.Event()
    feed = asyncio.create_task(Feed(ws, session.root, sid).run(stop))
    try:
        while True:
            await ws.receive_text()
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        stop.set()
        feed.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await feed
