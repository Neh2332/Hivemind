from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel

router = APIRouter(prefix="/api/claude")

Target = Literal["claude", "desktop", "zed"]


class ConnectBody(BaseModel):
    targets: list[Target] = ["claude"]
    remove: bool = False


def _results(rows) -> list[dict]:
    return [{"target": r.target, "ok": r.ok, "detail": r.detail} for r in rows]


@router.get("/status")
def status() -> dict:
    from hivemind import accounts, connect
    from hivemind.paths import safe_which

    cli = safe_which("claude")
    return {
        "cli": cli,
        "cli_found": cli is not None,
        "hm": connect.hm_command(),
        "targets": _results(connect.status(accounts.active().env_dir() or None)),
    }


@router.get("/ws/{slug}/commands")
def commands(slug: str, request: Request) -> dict:
    from hivemind import slash
    from hivemind.paths import claude_home
    from hivemind.server.api import resolve

    rows, truncated = slash.list_commands(resolve(slug), claude_home())
    chat = request.app.state.chats.get(slug)
    if chat is not None and chat.connected:
        rows, more = slash.merge_init(rows, chat.public_state().get("slash_commands"))
        truncated = truncated or more
    return {"commands": rows, "truncated": truncated}


@router.post("/connect")
def do_connect(body: ConnectBody) -> dict:
    from hivemind import accounts, connect

    rows = connect.connect(list(body.targets), remove=body.remove, config_dir=accounts.active().env_dir() or None)
    return {"ok": all(r.ok for r in rows), "results": _results(rows)}
