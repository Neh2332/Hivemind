from __future__ import annotations

import time
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from hivemind import beads, ghclient, provision, toolkit
from hivemind.server.api import resolve

router = APIRouter(prefix="/api")
ACCOUNT_TTL = 60.0
_account: dict = {"at": 0.0, "value": None}


class ToolSwitch(BaseModel):
    tool: str = Field(min_length=1, max_length=40)
    enabled: bool


class BeadCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    type: Literal["bug", "feature", "task", "epic", "chore", "story"] = "task"
    priority: int = Field(2, ge=0, le=4)
    description: str = Field("", max_length=beads.MAX_TEXT)
    blocked_by: list[str] = Field(default_factory=list, max_length=20)
    parent: str | None = Field(default=None, max_length=64)


class BeadStatus(BaseModel):
    action: Literal["claim", "block", "reopen", "close"]
    reason: str = Field("", max_length=500)


class Selection(BaseModel):
    kind: Literal["pr", "file", "issue", "none"]
    label: str = Field("", max_length=120)


def _signed_in() -> bool | None:
    now = time.monotonic()
    if _account["value"] is None or now - _account["at"] > ACCOUNT_TTL:
        _account.update(at=now, value=ghclient.account())
    acct = _account["value"] or {}
    return bool(acct.get("logged_in")) if acct.get("available") else None


def _restart_needed(root, slug: str, request: Request) -> bool:
    chat = request.app.state.chats.get(slug)
    if chat is None or not chat.connected:
        return False
    at = toolkit.provisioned_at(root)
    return at is not None and at > chat.created


def _toolkit(root, slug: str, request: Request) -> dict:
    rows = toolkit.status(root, _signed_in())
    return {"tools": rows, "restart_needed": _restart_needed(root, slug, request), "summary": toolkit.summary(rows)}


def _record(root, key: str, value) -> None:
    try:
        from hivemind import ambient

        ambient.record(root, key, value)
    except Exception:
        pass


@router.get("/ws/{slug}/toolkit")
def get_toolkit(slug: str, request: Request) -> dict:
    return _toolkit(resolve(slug), slug, request)


@router.patch("/ws/{slug}/toolkit")
def switch_tool(slug: str, body: ToolSwitch, request: Request) -> dict:
    root = resolve(slug)
    try:
        toolkit.set_enabled(root, body.tool, body.enabled)
    except ValueError as e:
        raise HTTPException(422, str(e))
    provision.ensure(root)
    return _toolkit(root, slug, request)


@router.post("/ws/{slug}/toolkit/ensure")
def ensure(slug: str, request: Request) -> dict:
    root = resolve(slug)
    report = provision.ensure(root)
    return {**_toolkit(root, slug, request), "changes": report.changes, "warnings": report.warnings}


@router.post("/ws/{slug}/toolkit/install/{tool}", status_code=201)
def install(slug: str, tool: str, request: Request) -> dict:
    from hivemind.server.terms import TermError

    root = resolve(slug)
    info = toolkit.TOOL_BY_ID.get(tool)
    if info is None:
        raise HTTPException(404, f"No tool {tool!r}.")
    argv = toolkit.install_argv(tool)
    if not argv:
        raise HTTPException(409, f"{info['label']} has no installer on this computer. {toolkit.hint(tool)}".strip())
    try:
        session = request.app.state.terms.create(slug, root, "command", argv=argv, title=f"Install {info['label']}", rows=24, cols=100)
    except TermError as e:
        raise HTTPException(409, str(e))
    return session.info()


def _beads_off(root) -> bool:
    return not toolkit.load_settings(root)["enabled"]["beads"] or beads.bd_exe() is None


@router.get("/ws/{slug}/beads")
def get_beads(slug: str) -> dict:
    root = resolve(slug)
    initialized = (root / ".beads").is_dir()
    out = {"available": not _beads_off(root), "initialized": initialized, "error": None, "ready": [], "issues": [], "counts": beads.counts([])}
    if not out["available"] or not initialized:
        return out
    ready, issues = beads.ready(root), beads.issues(root)
    out["error"] = ready.error or issues.error or None
    out["ready"] = ready.data if ready.ok else []
    out["issues"] = issues.data if issues.ok else []
    out["counts"] = beads.counts(out["issues"])
    if ready.ok:
        top = out["ready"][0] if out["ready"] else None
        _record(root, "top_task", {"id": top["id"], "title": top["title"], "priority": top.get("priority")} if top else None)
    return out


def _bd(res) -> None:
    if not res.ok:
        raise HTTPException(409, res.error or "bd failed.")


@router.post("/ws/{slug}/beads")
def create_bead(slug: str, body: BeadCreate) -> dict:
    root = resolve(slug)
    if _beads_off(root):
        raise HTTPException(409, "Beads is not set up in this workspace.")
    try:
        res = beads.create(root, body.title, body.type, body.priority, body.description, body.blocked_by, body.parent)
    except ValueError as e:
        raise HTTPException(422, str(e))
    _bd(res)
    return {"ok": True, "message": f"Created {res.data['id']}.", "issue": res.data}


@router.post("/ws/{slug}/beads/{issue_id}/status")
def bead_status(slug: str, issue_id: str, body: BeadStatus) -> dict:
    root = resolve(slug)
    if _beads_off(root):
        raise HTTPException(409, "Beads is not set up in this workspace.")
    try:
        res = beads.set_status(root, issue_id, body.action, body.reason)
    except ValueError as e:
        raise HTTPException(422, str(e))
    _bd(res)
    done = {"claim": "Claimed", "block": "Marked blocked", "reopen": "Reopened", "close": "Closed"}[body.action]
    return {"ok": True, "message": f"{done} {issue_id}."}


@router.post("/ws/{slug}/context")
def context(slug: str, body: Selection) -> dict:
    root = resolve(slug)
    label = " ".join(body.label.split())
    _record(root, "selection", None if body.kind == "none" or not label else {"kind": body.kind, "label": label})
    return {"ok": True}
