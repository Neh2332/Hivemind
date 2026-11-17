from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException, Request

from hivemind import editor, plans
from hivemind.server.api import cache, resolve

router = APIRouter(prefix="/api/ws/{slug}/plans")
GONE = "That plan is gone. Refresh the list."


def _check(source: str, name: str) -> None:
    if source not in plans.SOURCES:
        raise HTTPException(422, "Unknown plan source.")
    if not plans.NAME_RE.fullmatch(name):
        raise HTTPException(422, "Not a plan name.")


def _tasks(request: Request, root: Path) -> dict:
    state, lock = cache(request).get(root)
    with lock:
        return {t.stem: t for t in state.tasks}


def _plan_task(t) -> dict:
    return {"id": t.id, "title": t.title, "status": t.status, "plan_review": t.plan_review, "plan_approved": t.plan_approved}


def _row(root: Path, pf: plans.PlanFile, by_stem: dict, bases: plans.DisplayBases | None = None) -> dict:
    task = by_stem.get(pf.name) if pf.source == "task" else None
    heading = plans.title_of(pf)
    spaced = pf.name.replace("-", " ").replace("_", " ")
    title = heading or (task.title if task else spaced[:1].upper() + spaced[1:])
    return {
        "source": pf.source,
        "name": pf.name,
        "title": title,
        "heading": heading is not None,
        "path": str(pf.path),
        "display_path": plans.display_path(root, pf.path, bases),
        "modified": pf.modified,
        "size": pf.size,
        "agent": pf.agent,
        "task": _plan_task(task) if task else None,
        "task_missing": pf.source == "task" and task is None,
    }


def _find(root: Path, source: str, name: str) -> plans.PlanFile:
    _check(source, name)
    pf = plans.find(root, source, name)
    if pf is None:
        raise HTTPException(404, GONE)
    return pf


@router.get("")
def list_plans(slug: str, request: Request) -> dict:
    root = resolve(slug)
    idx = plans.index(root)
    by_stem = _tasks(request, root)
    bases = plans.DisplayBases(root)
    return {
        "plans": [_row(root, pf, by_stem, bases) for pf in idx.files],
        "truncated": idx.truncated,
        "claude": {"folders": [plans.display_path(root, f) for f in idx.folders], "partial": idx.partial},
    }


@router.get("/{source}/{name}")
def get_plan(slug: str, source: str, name: str, request: Request) -> dict:
    root = resolve(slug)
    pf = _find(root, source, name)
    try:
        markdown, truncated = plans.read_plan(pf)
    except OSError:
        raise HTTPException(404, GONE)
    return {**_row(root, pf, _tasks(request, root)), "markdown": markdown, "truncated": truncated}


@router.post("/{source}/{name}/open")
def open_plan(slug: str, source: str, name: str) -> dict:
    root = resolve(slug)
    pf = _find(root, source, name)
    try:
        used = editor.open_path(pf.path, root=root) if editor._within(pf.path, root) else editor.open_path(pf.path)
    except OSError as exc:
        raise HTTPException(409, f"Could not open the plan: {exc}")
    return {"ok": True, "message": f"Opened in {used}."}
