from __future__ import annotations

import re
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request
from fastapi import Path as PathParam
from pydantic import BaseModel, ConfigDict, Field

from hivemind import accounts, connect, registry, statusline
from hivemind.accounts import AccountError
from hivemind.server import terms_api
from hivemind.server.api import resolve
from hivemind.server.terms import TermError, chat_busy
from hivemind.server.workspaces import UnknownWorkspace, entry_for
from hivemind.store.files import load_json

router = APIRouter(prefix="/api/accounts")
NAME_PATTERN = r"^[a-z][a-z0-9-]{0,23}$"
SESSION_ID_RE = re.compile(r"^[0-9a-fA-F-]{8,64}$")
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


def _managers(request: Request) -> list:
    return [s for s in terms_api.manager(request).list() if s.kind == "manager" and not s.exited]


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
            {"slug": s.slug, "workspace": names.get(s.slug, s.slug), "term": s.id, "account": s.account, "busy": chat_busy(s)}
            for s in _managers(request)
        ],
    }


def _record_usage(request: Request) -> None:
    for s in _managers(request):
        usage = statusline.read(s.root / ".hivemind" / "usage" / f"{s.id}.json")
        if s.account and usage and usage.get("rate_limits"):
            accounts.note_usage(s.account, {"received_at": usage["received_at"], **usage["rate_limits"]})


def _restart_manager(request: Request, slug: str, acc: accounts.Account) -> dict | None:
    with terms_api._slug_lock(slug):
        session = terms_api.manager(request).manager_for(slug)
        if session is None or session.account == acc.name:
            return None
        state = load_json(session.root / ".hivemind" / "chat" / f"{session.id}.json", {})
        sid = state.get("session_id") if isinstance(state, dict) else None
        if not (isinstance(sid, str) and SESSION_ID_RE.match(sid)):
            sid = None
        terms_api._provision(session.root)
        rc = entry_for(slug).name if session.remote_control else None
        return terms_api.manager(request).create(
            slug, session.root, "manager", rows=session.rows, cols=session.cols, session_id=sid, replace=True,
            remote_control=rc, account=acc,
        ).info()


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
    for s in _managers(request):
        if s.account == acc.name:
            continue
        try:
            info = _restart_manager(request, s.slug, acc)
        except (TermError, UnknownWorkspace) as e:
            failed.append({"workspace": names.get(s.slug, s.slug), "error": str(e)})
            continue
        if info is None:
            continue
        if not info["alive"] and info["error"]:
            failed.append({"workspace": names.get(s.slug, s.slug), "error": info["error"]})
        else:
            restarted.append(info)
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
    for s in terms_api.manager(request).list():
        if s.account == name:
            s.account = acc.name
    return {"account": _one(acc.name)}


@router.delete("/{name}")
def remove(name: Name, request: Request) -> dict:
    try:
        return {"ok": True, "notes": accounts.remove(name, {s.account for s in _managers(request)})}
    except AccountError as e:
        raise HTTPException(409, str(e))
