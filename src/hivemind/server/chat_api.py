from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import os
import re
import threading
import time
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field

from hivemind import chatlog, filekinds, hunks
from hivemind.chatlog import Tail
from hivemind.paths import claude_home
from hivemind.server.api import resolve
from hivemind.server.dev_api import _reserved

router = APIRouter(prefix="/api")
log = logging.getLogger("hivemind.server")
WS_UNAUTHORIZED = 4401
WS_NOT_FOUND = 4404
WS_WRONG_KIND = 4409
MAX_BATCH = 200
SETTLE_S = 0.25
TRANSCRIPT_NAME = re.compile(r"^[0-9a-f-]{36}\.jsonl$")
ATTENTION_TYPES = ("permission_prompt", "elicitation_dialog", "elicitation_url_dialog")
NOT_UNDOABLE = "This change cannot be undone here."
MISMATCH = "The file changed after Claude's edit, so this change no longer matches. Ask Claude to undo it."
UNDONE: dict[tuple[str, str, int], str] = {}
UNDO_LOCK = threading.Lock()
ATTACH_KINDS = "Hivemind can attach images, PDFs and text files."
TOO_BIG = "That file is larger than 20 MB."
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

    async def _window(self, rewound: bool = False):
        got = await asyncio.to_thread(self.tail.read_rewound if rewound else self.tail.read_window)
        if got is None:
            self.tail = None
        return got

    async def sync(self) -> Path | None:
        async with self.lock:
            msg, path = await asyncio.to_thread(read_state, self.root, self.term)
            ts = msg.pop("ts")
            reset = None
            reason = "session"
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
                elif self.tail.rewound:
                    reset, reason = await self._window(True), "rewind"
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
                await self.ws.send_json({"t": "reset", "items": items, "more": more, "before": before, "reason": reason})
            for i in range(0, len(fresh), MAX_BATCH):
                await self.ws.send_json({"t": "items", "items": fresh[i : i + MAX_BATCH]})
            return path

    def _watched(self, path: Path | None):
        names = {f"{self.term}.json", path.name if path is not None else ""}
        ancestor = path is not None and not path.parent.is_dir()
        return lambda _change, changed: ancestor or Path(changed).name in names

    async def earlier(self, before) -> None:
        if isinstance(before, bool) or not isinstance(before, int) or before < 0:
            return
        tail = self.tail
        if tail is None or before == 0:
            msg = {"t": "earlier", "items": [], "more": False, "before": 0}
        else:
            before = min(before, tail.offset)
            items, start, more = await asyncio.to_thread(tail.read_before, before)
            msg = {"t": "earlier", "items": items, "more": more, "before": start}
        async with self.lock:
            await self.ws.send_json(msg)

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
    feeder = Feed(ws, session.root, sid)
    feed = asyncio.create_task(feeder.run(stop))
    try:
        while True:
            frame = await ws.receive()
            if frame["type"] != "websocket.receive":
                break
            try:
                msg = json.loads(frame.get("text") or "")
            except ValueError:
                continue
            if isinstance(msg, dict) and msg.get("t") == "earlier":
                await feeder.earlier(msg.get("before"))
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        stop.set()
        feed.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await feed


class RejectHunk(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,100}$")
    hunk: int = Field(ge=0, le=9999)


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _read_target(target: Path) -> bytes:
    try:
        with open(target, "rb") as fh:
            data = fh.read(filekinds.MAX_EDIT + 1)
    except FileNotFoundError:
        raise HTTPException(404, "The file no longer exists.")
    except OSError as exc:
        raise HTTPException(409, f"Hivemind could not read the file: {exc}")
    if len(data) > filekinds.MAX_EDIT:
        raise HTTPException(413, "This file is too large to change here.")
    return data


@router.post("/terminals/{sid}/chat/reject-hunk")
def reject_hunk(sid: str, body: RejectHunk, request: Request) -> dict:
    session = request.app.state.terms.get(sid)
    if session is None or session.kind != "manager":
        raise HTTPException(404, "This chat is not open.")
    state, transcript = read_state(session.root, sid)
    if state["state"] != "live" or transcript is None:
        raise HTTPException(409, "The chat is not live, so Hivemind cannot check this change.")
    found = chatlog.find_patch(transcript, body.tool_id)
    if found is None:
        raise HTTPException(404, "This change is not in the current chat.")
    file_path, patch, kind = found
    if kind == "create" or body.hunk >= len(patch):
        raise HTTPException(422, NOT_UNDOABLE)
    try:
        hunks.validate(patch[body.hunk])
    except ValueError:
        raise HTTPException(422, NOT_UNDOABLE)
    try:
        target, rel = hunks.resolve_target(session.root, file_path, _reserved)
    except hunks.Refusal as refusal:
        raise HTTPException(refusal.status, refusal.detail)
    data = _read_target(target)
    key = (os.path.normcase(str(target)), body.tool_id, body.hunk)
    if key in UNDONE:
        if UNDONE[key] == _digest(data):
            raise HTTPException(409, "This change was already undone.")
        UNDONE.pop(key, None)
    try:
        new_bytes, line = hunks.reverse(data, patch[body.hunk])
    except ValueError as exc:
        if str(exc) == "mismatch":
            raise HTTPException(409, MISMATCH)
        raise HTTPException(422, NOT_UNDOABLE)
    with UNDO_LOCK:
        if _read_target(target) != data:
            raise HTTPException(409, MISMATCH)
        try:
            filekinds.atomic_write(target, new_bytes)
        except OSError as exc:
            raise HTTPException(409, f"Hivemind could not write the file: {exc}")
        before, after = _digest(data), _digest(new_bytes)
        for k, v in UNDONE.items():
            if k[0] == key[0] and v == before:
                UNDONE[k] = after
        UNDONE[key] = after
    return {"ok": True, "path": rel, "line": line}


MAX_ATTACHMENT = 20_000_000
ATTACH_DIR = ".hivemind/attachments"
ATTACH_DAYS = 30
ATTACH_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf"} | filekinds.TEXT_EXTS
ATTACH_LOCK = threading.Lock()


def _attachment_name(raw: str) -> str:
    name = re.sub(r"[^A-Za-z0-9._-]", "-", raw).lstrip(".")
    stem, dot, ext = name.rpartition(".")
    if not dot or not stem:
        raise HTTPException(422, ATTACH_KINDS)
    ext = "." + ext.lower()
    if ext not in ATTACH_EXTS:
        raise HTTPException(422, ATTACH_KINDS)
    return stem[: 80 - len(ext)] + ext


def _prune(folder: Path) -> None:
    cutoff = time.time() - ATTACH_DAYS * 86400
    try:
        for child in folder.iterdir():
            try:
                if child.is_file() and child.stat().st_mtime < cutoff:
                    child.unlink()
            except OSError:
                pass
    except OSError:
        pass


def _store(root: Path, name: str, data: bytes) -> str:
    folder = root / ".hivemind" / "attachments"
    if os.path.normcase(str(folder.resolve())) != os.path.normcase(str(root.resolve() / ".hivemind" / "attachments")):
        raise HTTPException(409, "Hivemind will not save attachments through a link.")
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    stem, ext = os.path.splitext(name)
    with ATTACH_LOCK:
        folder.mkdir(parents=True, exist_ok=True)
        _prune(folder)
        final, n = f"{stamp}-{name}", 1
        while (folder / final).exists():
            n += 1
            final = f"{stamp}-{stem}-{n}{ext}"
        try:
            filekinds.atomic_write(folder / final, data)
        except OSError as exc:
            raise HTTPException(409, f"Hivemind could not save the file: {exc}")
    return f"{ATTACH_DIR}/{final}"


@router.post("/ws/{slug}/chat/attachments")
async def chat_attachment(slug: str, request: Request, name: str = Query(min_length=1, max_length=500)) -> dict:
    root = resolve(slug)
    clean = _attachment_name(name)
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_ATTACHMENT:
        raise HTTPException(413, TOO_BIG)
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > MAX_ATTACHMENT:
            raise HTTPException(413, TOO_BIG)
        chunks.append(chunk)
    if total == 0:
        raise HTTPException(422, "That file is empty.")
    path = await asyncio.to_thread(_store, root, clean, b"".join(chunks))
    return {"ok": True, "path": path, "size": total}
