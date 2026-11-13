from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, field_validator

from hivemind import actions, reviews
from hivemind.paths import WorkspacePaths
from hivemind.server.api import resolve
from hivemind.server.dev_api import _inside, _load_task

router = APIRouter(prefix="/api/ws/{slug}/tasks/{tid}")


def _clean(value):
    return reviews.clean_text(value) if isinstance(value, str) else value


class CommentBody(BaseModel):
    body: str = Field(min_length=1, max_length=reviews.MAX_BODY)
    target: Literal["code", "plan"] = "code"
    path: str = Field("", max_length=reviews.MAX_PATH)
    line: int | None = Field(None, ge=1, le=10_000_000)
    side: Literal["old", "new"] | None = None
    line_text: str = Field("", max_length=reviews.MAX_LINE_TEXT)
    pending: bool = False
    in_reply_to: str | None = Field(None, pattern=reviews.CID_RE.pattern)

    _clean_text = field_validator("body", "line_text", mode="before")(_clean)


class ResolveBody(BaseModel):
    resolved: bool


class ReviewBody(BaseModel):
    event: Literal["comment", "approve", "request_changes"]
    body: str = Field("", max_length=reviews.MAX_BODY)
    target: Literal["code", "plan"] = "code"
    override: bool = False

    _clean_text = field_validator("body", mode="before")(_clean)


def _cid(cid: str) -> str:
    if not reviews.CID_RE.match(cid):
        raise HTTPException(422, "Not a comment id.")
    return cid


def _act(fn, *args, **kw):
    try:
        return fn(*args, **kw)
    except actions.ActionError as e:
        raise HTTPException(409, str(e))


def _done(res: actions.ActionResult) -> dict:
    if not res.ok:
        raise HTTPException(409, res.message + (f"\n{res.detail}" if res.detail else ""))
    return {"ok": True, "message": res.message, **({"detail": res.detail} if res.detail else {})}


@router.get("/comments")
def get_comments(slug: str, tid: int) -> dict:
    root = resolve(slug)
    return reviews.view(root, _load_task(WorkspacePaths(root), tid))


@router.post("/comments")
def post_comment(slug: str, tid: int, body: CommentBody) -> dict:
    root = resolve(slug)
    if body.path:
        _inside(root, body.path)
    c, notify = _act(actions.add_comment, root, tid, body.body, author="user", target=body.target, path=body.path,
                     line=body.line, side=body.side or "", line_text=body.line_text, pending=body.pending,
                     in_reply_to=body.in_reply_to or "")
    kind = "Reply" if c["in_reply_to"] else "Pending comment" if c["state"] == "pending" else "Comment"
    return {"ok": True, "message": f"{kind} {c['id']} added.", "comment": c, "notify": notify}


@router.post("/comments/{cid}/resolve")
def resolve_comment(slug: str, tid: int, cid: str, body: ResolveBody) -> dict:
    return _done(_act(actions.resolve_comment, resolve(slug), tid, _cid(cid), body.resolved, by="user"))


@router.delete("/comments/{cid}")
def delete_comment(slug: str, tid: int, cid: str) -> dict:
    return _done(_act(actions.delete_comment, resolve(slug), tid, _cid(cid)))


@router.post("/review")
def submit_review(slug: str, tid: int, body: ReviewBody) -> dict:
    res, notify = _act(actions.submit_review, resolve(slug), tid, body.event, body.body, body.target, body.override)
    return {**_done(res), "notify": notify}
