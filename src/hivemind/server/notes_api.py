from __future__ import annotations

import re
import time
import uuid
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from hivemind.server.api import resolve
from hivemind.store.files import read_text, write_text

router = APIRouter(prefix="/api/ws/{slug}/notes")
NOTE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
MAX_NOTE = 1_000_000
INBOX = "inbox"


def notes_dir(root: Path) -> Path:
    d = root / ".hivemind" / "notes"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _path(root: Path, nid: str) -> Path:
    if not NOTE_ID_RE.match(nid or ""):
        raise HTTPException(422, "Not a note id.")
    return notes_dir(root) / f"{nid}.md"


def _split(text: str, nid: str) -> tuple[str, str]:
    first, _, rest = text.partition("\n")
    if first.startswith("# "):
        return first[2:].strip() or nid, rest.lstrip("\n")
    return nid.replace("-", " ").capitalize(), text


def _join(title: str, body: str) -> str:
    return f"# {title.strip() or 'Untitled'}\n\n{body.rstrip()}\n"


def _new_id(root: Path, title: str) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:48] or "note"
    nid = base
    while (notes_dir(root) / f"{nid}.md").exists():
        nid = f"{base}-{uuid.uuid4().hex[:4]}"
    return nid


def _meta(path: Path) -> dict:
    text = read_text(path)
    title, body = _split(text, path.stem)
    first = next((ln.strip() for ln in body.splitlines() if ln.strip()), "")
    return {"id": path.stem, "title": title, "updated": path.stat().st_mtime, "preview": first[:140], "size": len(body)}


class NoteCreate(BaseModel):
    title: str = Field("Untitled", max_length=200)
    body: str = Field("", max_length=MAX_NOTE)


class NoteSave(BaseModel):
    title: str = Field(max_length=200)
    body: str = Field(max_length=MAX_NOTE)


class Capture(BaseModel):
    text: str = Field(min_length=1, max_length=20000)


@router.get("")
def list_notes(slug: str) -> list[dict]:
    d = notes_dir(resolve(slug))
    rows = [_meta(p) for p in d.glob("*.md") if NOTE_ID_RE.match(p.stem)]
    return sorted(rows, key=lambda r: r["updated"], reverse=True)


@router.post("", status_code=201)
def create_note(slug: str, body: NoteCreate) -> dict:
    root = resolve(slug)
    nid = _new_id(root, body.title)
    path = _path(root, nid)
    write_text(path, _join(body.title, body.body))
    return {**_meta(path), "body": body.body.rstrip()}


@router.post("/capture")
def capture(slug: str, body: Capture) -> dict:
    root = resolve(slug)
    path = _path(root, INBOX)
    title, existing = _split(read_text(path), INBOX) if path.exists() else ("Inbox", "")
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M")
    lines = body.text.strip().splitlines()
    entry = f"- **{stamp}** {lines[0]}" + "".join(f"\n  {ln}" for ln in lines[1:])
    write_text(path, _join(title, (existing.rstrip() + "\n" + entry).strip()))
    return {"ok": True, "message": "Saved to Inbox.", "id": INBOX}


@router.get("/{nid}")
def get_note(slug: str, nid: str) -> dict:
    path = _path(resolve(slug), nid)
    if not path.exists():
        raise HTTPException(404, "No such note.")
    title, body = _split(read_text(path), nid)
    return {**_meta(path), "title": title, "body": body.rstrip()}


@router.put("/{nid}")
def save_note(slug: str, nid: str, body: NoteSave) -> dict:
    path = _path(resolve(slug), nid)
    write_text(path, _join(body.title, body.body))
    return {**_meta(path), "saved": time.time()}


@router.delete("/{nid}")
def delete_note(slug: str, nid: str) -> dict:
    root = resolve(slug)
    path = _path(root, nid)
    if not path.exists():
        raise HTTPException(404, "No such note.")
    trash = root / ".hivemind" / "notes" / ".trash"
    trash.mkdir(parents=True, exist_ok=True)
    path.replace(trash / f"{int(time.time())}-{path.name}")
    return {"ok": True, "message": "Note moved to .hivemind/notes/.trash."}
