from __future__ import annotations

import asyncio
import contextlib
import logging
import threading
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from hivemind import resume
from hivemind.server.api import resolve
from hivemind.server.terms import Listener, TermError, TermManager

router = APIRouter(prefix="/api")
log = logging.getLogger("hivemind.server")
WS_UNAUTHORIZED = 4401
WS_NOT_FOUND = 4404
MAX_INPUT = 1_000_000
FLUSH_CHARS = 256_000


class TermCreate(BaseModel):
    kind: Literal["manager", "shell"] = "manager"
    rows: int = Field(30, ge=5, le=500)
    cols: int = Field(100, ge=20, le=1000)
    fresh: bool = False
    session_id: str | None = Field(default=None, pattern=r"^[0-9a-fA-F-]{8,64}$")
    remote_control: bool = False
    replace: bool = False
    title: str | None = Field(default=None, max_length=60)


_chat_cache: dict[str, tuple[float, dict]] = {}
_slug_locks: dict[str, threading.Lock] = {}
_slug_locks_guard = threading.Lock()


def _chat(path) -> dict:
    from hivemind.transcripts import session_info

    key = str(path)
    mtime = path.stat().st_mtime
    hit = _chat_cache.get(key)
    if hit and hit[0] == mtime:
        return hit[1]
    info = session_info(path)
    row = {
        "id": info.session_id,
        "started": info.started,
        "updated": info.updated,
        "first_prompt": info.first_prompt,
        "title": info.title,
        "tasks": info.tasks,
        "context_tokens": info.context_tokens,
        "total_tokens": info.total_tokens,
    }
    _chat_cache[key] = (mtime, row)
    return row


class TermInput(BaseModel):
    data: str = Field(max_length=MAX_INPUT)
    submit: bool = False


def manager(request: Request) -> TermManager:
    return request.app.state.terms


def _provision(root) -> None:
    try:
        from hivemind import provision

        report = provision.ensure(root)
    except Exception:
        log.exception("Provisioning %s failed", root)
        return
    for warning in report.warnings:
        log.warning("Provisioning %s: %s", root, warning)


@router.get("/ws/{slug}/terminals")
def list_terminals(slug: str, request: Request) -> list[dict]:
    resolve(slug)
    return [s.info() for s in manager(request).list(slug)]


def _slug_lock(slug: str) -> threading.Lock:
    with _slug_locks_guard:
        return _slug_locks.setdefault(slug, threading.Lock())


@router.post("/ws/{slug}/terminals", status_code=201)
def create_terminal(slug: str, body: TermCreate, request: Request) -> dict:
    from hivemind.server.workspaces import entry_for

    root = resolve(slug)
    rc = entry_for(slug).name if body.remote_control else None
    # shortcut: Desktop no longer starts a manager terminal (task 25), delete this branch and TermManager's manager kind in the Beads follow-up
    with _slug_lock(slug) if body.kind == "manager" else contextlib.nullcontext():
        starting = body.kind == "manager" and (body.replace or manager(request).manager_for(slug) is None)
        if starting:
            _provision(root)
        try:
            session = manager(request).create(
                slug, root, body.kind, rows=body.rows, cols=body.cols, fresh=body.fresh, session_id=body.session_id,
                remote_control=rc, replace=body.replace, title=body.title,
            )
        except TermError as e:
            raise HTTPException(409, str(e))
        if starting:
            drop_resume(root, body.fresh, body.session_id)
    return session.info()


def drop_resume(root, fresh: bool, session_id: str | None) -> None:
    state = resume.load(root)
    if fresh or (session_id and session_id != state["session_id"]):
        kept = resume.cancel(state, resume.OTHER_CHAT)
        if kept != state:
            resume.save(root, kept)


@router.get("/ws/{slug}/chats")
def list_chats(slug: str, request: Request, limit: int = 60) -> dict:
    from hivemind.agent import chatfile
    from hivemind.live import parse_ts
    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import load_json
    from hivemind.transcripts import list_session_files

    root = resolve(slug)
    cap = max(1, min(limit, 300))
    rows: dict[str, dict] = {}
    for path in list_session_files(root)[:cap]:
        try:
            row = _chat(path)
        except OSError:
            continue
        rows[row["id"]] = {**row, "source": "transcript", "chat_id": None}
    for entry in chatfile.index_get(root)[:cap]:
        sid, chat_id = entry.get("session_id"), entry.get("chat_id")
        if not (isinstance(sid, str) and sid and chatfile.TERM_RE.match(chat_id)):
            continue
        title = entry.get("title") if isinstance(entry.get("title"), str) else ""
        row = rows.get(sid)
        if row is None:
            rows[sid] = {
                "id": sid, "started": str(entry.get("created") or ""), "updated": parse_ts(entry.get("updated") or ""),
                "first_prompt": chatfile.first_user_text(root, chat_id), "title": title, "tasks": [], "context_tokens": 0,
                "total_tokens": 0, "source": "chat", "chat_id": chat_id,
            }
        else:
            row.update(source="chat", chat_id=chat_id, title=title or row["title"])
    merged = sorted(rows.values(), key=lambda r: r["updated"], reverse=True)[:cap]
    chat = request.app.state.chats.get(slug)
    saved = load_json(WorkspacePaths(root).session, {})
    if chat:
        last = chat.session_id or None
    else:
        last = saved.get("session_id") if isinstance(saved, dict) else None
    running = {"chat_id": chat.chat_id, "state": chat.state, "session_id": chat.session_id or None} if chat else None
    return {"chats": merged, "last": last, "running": running}


@router.get("/ws/{slug}/statusline")
def get_statusline(slug: str, term: str = "") -> dict:
    from hivemind import statusline

    root = resolve(slug)
    if not statusline.TERM_RE.match(term):
        raise HTTPException(422, "That isn't a terminal id.")
    return {"usage": statusline.read(root / ".hivemind" / "usage" / f"{term}.json")}


@router.delete("/terminals/{sid}")
def close_terminal(sid: str, request: Request) -> dict:
    if not manager(request).close(sid):
        raise HTTPException(404, "No such terminal.")
    return {"ok": True}


@router.post("/terminals/{sid}/input")
def send_input(sid: str, body: TermInput, request: Request) -> dict:
    session = manager(request).get(sid)
    if session is None:
        raise HTTPException(404, "No such terminal.")
    if session.exited:
        raise HTTPException(409, "That terminal has exited.")
    session.note_input(body.data + "\r" if body.submit else body.data)
    if body.submit:
        session.submit(body.data)
    else:
        session.write(body.data)
    return {"ok": True}


@router.websocket("/terminals/{sid}/io")
async def terminal_io(ws: WebSocket, sid: str) -> None:
    app = ws.app
    if not app.state.ws_allowed(ws):
        await ws.close(code=WS_UNAUTHORIZED)
        return
    session = app.state.terms.get(sid)
    if session is None:
        await ws.close(code=WS_NOT_FOUND)
        return
    await ws.accept()
    listener = Listener(asyncio.get_running_loop(), asyncio.Queue())
    replay = session.attach(listener)
    await ws.send_json({"t": "replay", "d": replay, "info": session.info()})
    if session.exited:
        await ws.send_json({"t": "x", "code": session.exit_code, "error": session.error})

    async def pump() -> None:
        while True:
            msg = await listener.queue.get()
            if msg.get("t") == "o":
                parts = [msg["d"]]
                size = len(msg["d"])
                while size < FLUSH_CHARS and not listener.queue.empty():
                    nxt = listener.queue.get_nowait()
                    if nxt.get("t") != "o":
                        await ws.send_json({"t": "o", "d": "".join(parts)})
                        parts, size = [], 0
                        await ws.send_json(nxt)
                        break
                    parts.append(nxt["d"])
                    size += len(nxt["d"])
                if parts:
                    await ws.send_json({"t": "o", "d": "".join(parts)})
            else:
                await ws.send_json(msg)

    sender = asyncio.create_task(pump())
    try:
        while True:
            msg = await ws.receive_json()
            if not isinstance(msg, dict):
                continue
            kind = msg.get("t")
            if kind == "i":
                data = str(msg.get("d") or "")[:MAX_INPUT]
                session.note_input(data)
                await asyncio.to_thread(session.write, data)
            elif kind == "r":
                session.resize(int(msg.get("rows") or session.rows), int(msg.get("cols") or session.cols))
    except (WebSocketDisconnect, RuntimeError, ValueError, TypeError):
        pass
    finally:
        session.detach(listener)
        sender.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await sender
