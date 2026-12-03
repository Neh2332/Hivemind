from __future__ import annotations

import asyncio
import contextlib
import time
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field, StringConstraints

from hivemind.agent import chatfile
from hivemind.agent.session import OVERFLOW, QUEUE_MAX, ChatError, ChatListener, ChatRefused
from hivemind.server.api import resolve
from hivemind.server.workspaces import UnknownWorkspace, root_for

router = APIRouter(prefix="/api")
WS_UNAUTHORIZED = 4401
WS_NOT_FOUND = 4404
WS_TRY_AGAIN = 1013
WS_BAD_REQUEST = 4400
SUBSCRIBE_WAIT_S = 15


class ChatSend(BaseModel):
    text: str = Field(min_length=1, max_length=200_000)
    mode: Literal["start", "queue", "steer"] = "start"
    attachments: list[str] = Field(default_factory=list, max_length=10)


class ChatInterrupt(BaseModel):
    force: bool = False


Text = Annotated[str, StringConstraints(max_length=2000)]
QuestionText = Annotated[str, StringConstraints(max_length=5000)]


class ChatRespond(BaseModel):
    request_id: str = Field(min_length=1, max_length=64)
    decision: Literal["allow", "deny", "approve", "keep_planning"] | None = None
    answers: dict[QuestionText, Text | Annotated[list[Text], Field(max_length=20)]] | None = Field(default=None, max_length=20)
    message: str | None = Field(default=None, max_length=2000)


class ChatEarlier(BaseModel):
    before: str = Field(min_length=1, max_length=200)
    limit: int = Field(default=100, ge=1, le=300)


async def manager_target(app, slug: str):
    return await _chat_for(app, slug, resolve(slug))


async def _chat_for(app, slug: str, root):
    chats = app.state.chats
    return chats.get(slug) or await asyncio.to_thread(chats.get_or_create, slug, root)


def manager_ready(app, slug: str) -> bool:
    chat = app.state.chats.get(slug)
    return chat is None or not chat.refused


@router.post("/ws/{slug}/chat/send")
async def chat_send(slug: str, body: ChatSend, request: Request) -> dict:
    chat = await manager_target(request.app, slug)
    chat.last_typed = time.time()
    try:
        await chat.send(body.text, body.attachments, body.mode)
    except ChatError as e:
        raise HTTPException(409, str(e))
    return chat.public_state()


@router.post("/ws/{slug}/chat/respond")
async def chat_respond(slug: str, body: ChatRespond, request: Request) -> dict:
    chat = await manager_target(request.app, slug)
    if not chat.requests.has(body.request_id):
        raise HTTPException(404, "This request is unknown or already answered.")
    if not chat.connected:
        raise HTTPException(409, "Claude is not running.")
    try:
        chat.requests.respond(body.request_id, body.decision, body.answers, body.message)
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(422, str(e))
    return chat.public_state()


@router.post("/ws/{slug}/chat/interrupt")
async def chat_interrupt(slug: str, request: Request, body: ChatInterrupt | None = None) -> dict:
    chat = await manager_target(request.app, slug)
    await chat.stop(force=bool(body and body.force))
    return chat.public_state()


@router.post("/ws/{slug}/chat/new")
async def chat_new(slug: str, request: Request) -> dict:
    root = resolve(slug)
    try:
        return await request.app.state.chats.new(slug, root)
    except ChatError as e:
        raise HTTPException(409, str(e))


@router.post("/ws/{slug}/chat/retry")
async def chat_retry(slug: str, request: Request) -> dict:
    await manager_target(request.app, slug)
    try:
        return await request.app.state.chats.retry(slug)
    except ChatRefused as e:
        raise HTTPException(409, str(e))


@router.post("/ws/{slug}/chat/earlier")
async def chat_earlier(slug: str, body: ChatEarlier, request: Request) -> dict:
    chat = await manager_target(request.app, slug)
    return {"items": await asyncio.to_thread(chatfile.earlier, chat.root, chat.chat_id, body.before, body.limit)}


@router.post("/ws/{slug}/chat/billing-dismiss")
async def chat_billing_dismiss(slug: str, request: Request) -> dict:
    chat = await manager_target(request.app, slug)
    chat.dismiss_billing()
    return chat.public_state()


@router.websocket("/chat/{slug}")
async def chat_socket(ws: WebSocket, slug: str) -> None:
    app = ws.app
    if not app.state.ws_allowed(ws):
        await ws.close(code=WS_UNAUTHORIZED)
        return
    try:
        root = root_for(slug)
    except UnknownWorkspace:
        await ws.close(code=WS_NOT_FOUND)
        return
    await ws.accept()
    try:
        first = await asyncio.wait_for(ws.receive_json(), SUBSCRIBE_WAIT_S)
    except (WebSocketDisconnect, RuntimeError):
        return
    except (TimeoutError, ValueError, TypeError, KeyError):
        await ws.close(code=WS_BAD_REQUEST)
        return
    if not isinstance(first, dict) or first.get("t") != "subscribe":
        await ws.close(code=WS_BAD_REQUEST)
        return
    chat = await _chat_for(app, slug, root)
    listener = ChatListener(asyncio.Queue(QUEUE_MAX))
    chat.attach(listener)
    epoch, after = first.get("epoch"), first.get("after_seq")
    events = chat.replay(after) if epoch == chat.epoch else None
    snap = chat.snapshot() if events is None else None
    sent = snap["seq"] if snap else (events[-1]["seq"] if events else after)
    sender = receiver = None
    try:
        if snap is not None:
            await ws.send_json(snap)
        else:
            for event in events:
                await ws.send_json(event)
        await ws.send_json({"t": "synced"})

        async def pump() -> None:
            nonlocal sent
            while True:
                msg = await listener.queue.get()
                if msg is OVERFLOW:
                    await ws.close(code=WS_TRY_AGAIN)
                    return
                if msg.get("t") == "snapshot":
                    sent = msg["seq"]
                    await ws.send_json(msg)
                    continue
                if msg.get("t") == "event":
                    if msg["seq"] <= sent:
                        continue
                    sent = msg["seq"]
                await ws.send_json(msg)

        sender = asyncio.create_task(pump())
        receiver = asyncio.create_task(_drain(ws))
        await asyncio.wait({sender, receiver}, return_when=asyncio.FIRST_COMPLETED)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        chat.detach(listener)
        for task in (sender, receiver):
            if task is not None:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task


async def _drain(ws: WebSocket) -> None:
    try:
        while True:
            await ws.receive_json()
    except (WebSocketDisconnect, RuntimeError, ValueError, TypeError, KeyError):
        return
