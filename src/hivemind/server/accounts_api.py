from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request
from fastapi import Path as PathParam
from pydantic import BaseModel, ConfigDict, Field

from hivemind import accounts, connect, registry, statusline
from hivemind.accounts import AccountError
from hivemind.agent.session import ChatError
from hivemind.server import terms_api
from hivemind.server.api import resolve
from hivemind.server.terms import TermError

router = APIRouter(prefix="/api/accounts")
NAME_PATTERN = r"^[a-z][a-z0-9-]{0,23}$"
SWITCH_WAIT_S = 40
ANY_NAME_PATTERN = r"^(default|[a-z][a-z0-9-]{0,23})$"
Name = Annotated[str, PathParam(pattern=ANY_NAME_PATTERN)]


class AccountBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(pattern=NAME_PATTERN)


class SwitchBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(pattern=ANY_NAME_PATTERN)


class LoginBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    slug: str


class RenameBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    new_name: str = Field(pattern=NAME_PATTERN)


def _chats(request: Request) -> list:
    return request.app.state.chats.list()


def _row(acc: accounts.Account, usage: dict) -> dict:
    return {
        "name": acc.name,
        "dir": str(acc.home),
        "default": acc.default,
        "exists": accounts.exists(acc),
        "email": accounts.email(acc),
        "problems": accounts.check(acc),
        "usage": usage.get(acc.name),
    }


def _one(name: str) -> dict:
    return _row(accounts.get(name), accounts.usage_map())


def _snapshot(request: Request) -> dict:
    usage = accounts.usage_map()
    names = {e.slug: e.name for e in registry.load_registry()}
    return {
        "active": accounts.active().name,
        "home": str(accounts.default_home()),
        "env_override": accounts.default_env_dir() is not None,
        "accounts": [_row(a, usage) for a in accounts.load()],
        "running": [
            {"slug": c.slug, "workspace": names.get(c.slug, c.slug), "term": c.chat_id, "account": c.account, "busy": c.state in c.BUSY}
            for c in _chats(request)
        ],
    }


def _record_usage(request: Request) -> None:
    for c in _chats(request):
        usage = statusline.read(c.root / ".hivemind" / "usage" / f"{c.chat_id}.json")
        if c.account and usage and usage.get("rate_limits"):
            accounts.note_usage(c.account, {"received_at": usage["received_at"], **usage["rate_limits"]})


def _move_chat(request: Request, slug: str, acc: accounts.Account) -> bool:
    chats = request.app.state.chats
    return asyncio.run_coroutine_threadsafe(chats.switch_account(slug, acc), request.app.state.loop).result(SWITCH_WAIT_S)


def _need(name: str) -> accounts.Account:
    acc = accounts.get(name)
    if acc is None:
        raise HTTPException(404, f"There is no account named {name}.")
    return acc


def _connected(acc: accounts.Account) -> list[dict]:
    return [{"target": r.target, "ok": r.ok, "detail": r.detail} for r in connect.connect_claude(config_dir=acc.env_dir() or None)]


@router.get("")
def list_accounts(request: Request) -> dict:
    _record_usage(request)
    return _snapshot(request)


@router.post("", status_code=201)
def add_account(body: AccountBody) -> dict:
    if accounts.get(body.name) is not None:
        raise HTTPException(409, f"An account named {body.name} already exists.")
    try:
        acc, notes = accounts.add(body.name)
    except (AccountError, OSError) as e:
        raise HTTPException(409, str(e))
    return {"account": _one(acc.name), "notes": notes, "results": _connected(acc)}


@router.post("/switch")
def switch(body: SwitchBody, request: Request) -> dict:
    acc = _need(body.name)
    if not accounts.exists(acc):
        raise HTTPException(409, f"The folder for {acc.name} is missing. Repair it in Settings > Accounts.")
    if not acc.default and not accounts.email(acc):
        raise HTTPException(409, f"Log in to {acc.name} first: Settings > Accounts > Log in again.")
    _record_usage(request)
    try:
        acc = accounts.use(body.name)
    except AccountError as e:
        raise HTTPException(409, str(e))
    names = {e.slug: e.name for e in registry.load_registry()}
    restarted, failed = [], []
    for c in _chats(request):
        if c.account == acc.name:
            continue
        try:
            moved = _move_chat(request, c.slug, acc)
        except ChatError as e:
            failed.append({"workspace": names.get(c.slug, c.slug), "error": str(e)})
            continue
        except TimeoutError:
            failed.append({"workspace": names.get(c.slug, c.slug), "error": "Claude didn't stop in time. Restart Claude in this workspace."})
            continue
        if moved:
            restarted.append({"workspace": c.slug, "chat_id": c.chat_id})
    return {"active": acc.name, "restarted": restarted, "failed": failed, "snapshot": _snapshot(request)}


@router.post("/{name}/login")
def login(name: Name, body: LoginBody, request: Request) -> dict:
    from hivemind.paths import safe_which

    root = resolve(body.slug)
    acc = _need(name)
    exe = safe_which("claude")
    if not exe:
        raise HTTPException(409, "Claude Code (claude) is not on PATH.")
    try:
        accounts.setup(acc)
        session = terms_api.manager(request).create(
            body.slug, root, "command", argv=[exe, "auth", "login"], title=f"Log in: {name}", rows=24, cols=100, account=acc,
        )
    except (TermError, OSError) as e:
        raise HTTPException(409, str(e))
    return session.info()


@router.post("/{name}/repair")
def repair(name: Name) -> dict:
    acc = _need(name)
    try:
        notes = accounts.setup(acc, relink=True)
    except OSError as e:
        raise HTTPException(409, str(e))
    return {"account": _one(name), "notes": notes, "results": _connected(acc)}


@router.post("/{name}/rename")
def rename(name: Name, body: RenameBody, request: Request) -> dict:
    try:
        acc = accounts.rename(name, body.new_name)
    except AccountError as e:
        raise HTTPException(409, str(e))
    for s in [*terms_api.manager(request).list(), *_chats(request)]:
        if s.account == name:
            s.account = acc.name
    return {"account": _one(acc.name)}


@router.delete("/{name}")
def remove(name: Name, request: Request) -> dict:
    try:
        return {"ok": True, "notes": accounts.remove(name, {c.account for c in _chats(request)})}
    except AccountError as e:
        raise HTTPException(409, str(e))
