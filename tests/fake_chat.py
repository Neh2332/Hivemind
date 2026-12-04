from __future__ import annotations

import time

from hivemind.agent.session import ChatRefused


def install(app, slug: str, root, quiet_for: float = 0.0):
    chat = app.state.chats.get_or_create(slug, root)
    chat.sent = []
    chat.raw = []
    chat.last_hm_write = 0.0
    chat.last_output = time.monotonic() - quiet_for

    def submit(text: str) -> None:
        if chat.refused:
            raise ChatRefused(chat.refused)
        chat.last_hm_write = time.monotonic()
        chat.sent.append(text)
        chat.raw.append(text)

    async def send(text: str, attachments=(), mode: str = "start", item_id=None) -> None:
        submit(text)

    async def send_or_queue(text: str) -> None:
        await chat.send(text, mode="start")

    async def stop(force: bool = False) -> None:
        chat.raw.append("\x1b")

    chat.send = send
    chat.send_or_queue = send_or_queue
    chat.plain_stop = chat.stop = stop
    return chat
