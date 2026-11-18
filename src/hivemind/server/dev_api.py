from __future__ import annotations

from dataclasses import asdict
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from hivemind import gitclient, gitops
from hivemind.server.api import resolve

router = APIRouter(prefix="/api/ws/{slug}")
MAX_TREE = 2000


def _inside(root: Path, rel: str) -> Path:
    if not rel or rel.replace("/", "\\").startswith("\\\\") or Path(rel).is_absolute() or Path(rel).drive:
        raise HTTPException(422, "Use a path inside the workspace.")
    if ":" in rel or any(_reserved(part) for part in Path(rel).parts):
        raise HTTPException(422, "That isn't a file name Hivemind will open.")
    p = (root / rel).resolve()
    try:
        p.relative_to(root.resolve())
    except ValueError:
        raise HTTPException(422, "That path is outside the workspace.")
    return p


RESERVED = {"con", "prn", "aux", "nul", "conin$", "conout$", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))}


def _reserved(part: str) -> bool:
    return part.split(".")[0].strip().lower() in RESERVED


def _result(res) -> dict:
    return {"ok": res.ok, "message": res.summary, "output": res.output, "command": res.command}


def _change(c) -> dict:
    return {
        "path": c.path,
        "orig": c.orig,
        "index": c.index,
        "work": c.work,
        "staged": c.staged,
        "unstaged": c.unstaged,
        "untracked": c.untracked,
        "conflicted": c.conflicted,
    }


def _known(root: Path, paths: list[str]) -> list:
    st = gitclient.status(root)
    by_path = {c.path: c for c in st.changes}
    missing = [p for p in paths if p not in by_path]
    if missing:
        raise HTTPException(409, f"Not in the current changes: {', '.join(missing[:5])}. Refresh and try again.")
    return [by_path[p] for p in paths]


class Paths(BaseModel):
    paths: list[str] = Field(min_length=1, max_length=2000)


class CommitBody(BaseModel):
    message: str = Field("", max_length=20000)
    amend: bool = False
    all: bool = False


class BranchBody(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    start: str = ""
    switch: bool = True


class CheckoutBody(BaseModel):
    name: str = Field(min_length=1, max_length=200)


class PushBody(BaseModel):
    force: bool = False


class PullBody(BaseModel):
    rebase: bool = False


def _load_task(paths, tid: int):
    from hivemind.store.files import load_task

    try:
        task = load_task(paths, tid)
    except ValueError as e:
        raise HTTPException(409, str(e))
    if task is None:
        raise HTTPException(404, f"No task {tid}.")
    return task


@router.get("/tasks/{tid}/diff")
def task_diff(slug: str, tid: int) -> dict:
    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import load_team

    root = resolve(slug)
    paths = WorkspacePaths(root)
    task = _load_task(paths, tid)
    if not gitops.is_repo(root):
        return {"mode": "none", "files": [], "error": "This workspace is not a git repository."}
    if task.branch and gitops.branch_exists(root, task.branch):
        base = load_team(paths).base_branch or gitops.base_branch(root)
        info = gitops.diff_stat(root, base, task.branch)
        return {"mode": "branch", "base": base, "branch": task.branch, "files": [asdict(f) for f in info.files], "error": info.error}
    info = gitops.working_diff_stat(root)
    return {"mode": "working", "base": "HEAD", "branch": "", "files": [asdict(f) for f in info.files], "error": info.error}


@router.get("/tasks/{tid}/diff/file")
def task_diff_file(slug: str, tid: int, path: str) -> dict:
    from hivemind import reviews
    from hivemind.paths import WorkspacePaths

    root = resolve(slug)
    _inside(root, path)
    task = _load_task(WorkspacePaths(root), tid)
    return {"path": path, "diff": gitclient.clip(reviews.task_diff_text(root, task, path))}


@router.get("/git/status")
def git_status(slug: str) -> dict:
    root = resolve(slug)
    if not gitclient.available():
        return {"available": False, "is_repo": False}
    st = gitclient.status(root)
    return {
        "available": True,
        "is_repo": st.is_repo,
        "branch": st.branch,
        "detached": st.detached,
        "upstream": st.upstream,
        "ahead": st.ahead,
        "behind": st.behind,
        "no_commits": st.no_commits,
        "operation": st.operation,
        "error": st.error,
        "changes": [_change(c) for c in st.changes],
        "remotes": [{"name": n, "url": u} for n, u in gitclient.remotes(root)] if st.is_repo else [],
        "last_message": gitclient.last_message(root) if st.is_repo and not st.no_commits else "",
    }


@router.get("/git/diff")
def git_diff(slug: str, path: str, staged: bool = False) -> dict:
    root = resolve(slug)
    change = _known(root, [path])[0]
    return {"path": path, "staged": staged, "diff": gitclient.file_diff(root, change, staged)}


@router.post("/git/stage")
def git_stage(slug: str, body: Paths) -> dict:
    root = resolve(slug)
    _known(root, body.paths)
    return _result(gitclient.stage(root, body.paths))


@router.post("/git/unstage")
def git_unstage(slug: str, body: Paths) -> dict:
    root = resolve(slug)
    _known(root, body.paths)
    return _result(gitclient.unstage(root, body.paths))


@router.post("/git/stage-all")
def git_stage_all(slug: str) -> dict:
    return _result(gitclient.stage_all(resolve(slug)))


@router.post("/git/unstage-all")
def git_unstage_all(slug: str) -> dict:
    return _result(gitclient.unstage_all(resolve(slug)))


@router.post("/git/discard")
def git_discard(slug: str, body: Paths) -> dict:
    root = resolve(slug)
    return _result(gitclient.discard(root, _known(root, body.paths)))


@router.post("/git/commit")
def git_commit(slug: str, body: CommitBody) -> dict:
    if not body.message.strip() and not body.amend:
        raise HTTPException(422, "Write a commit message.")
    res = gitclient.commit(resolve(slug), body.message, amend=body.amend, all_changes=body.all)
    if not res.ok:
        raise HTTPException(409, res.output.strip() or res.summary)
    return _result(res)


def _plural(n: int) -> str:
    return f"{n} commit" if n == 1 else f"{n} commits"


def _refuse_push(s: dict) -> None:
    if not s["is_repo"]:
        raise HTTPException(409, s["error"] or "This folder is not a git repository.")
    if s["detached"]:
        raise HTTPException(409, gitclient.DETACHED_TEXT)
    if s["no_commits"]:
        raise HTTPException(409, gitclient.UNBORN_TEXT)
    if not s["remotes"]:
        raise HTTPException(409, gitclient.NO_REMOTE_TEXT)
    if s["push_blocked"]:
        raise HTTPException(409, s["push_blocked"])


def _remote_push(root: Path) -> dict:
    before = gitclient.sync_state(root)
    _refuse_push(before)
    res = gitclient.push_branch(root, before["branch"])
    target = f"{before['push_remote']}/{before['push_ref']}"
    if not res.ok:
        if gitclient.push_rejected(res.output):
            raise HTTPException(
                409,
                f"Push rejected: {before['upstream'] or target} has commits you don't have. "
                f"Pull them first, then push again.\n\n{res.output.strip()}",
            )
        raise HTTPException(409, res.output.strip() or res.summary)
    if not before["upstream"] or before["upstream_gone"]:
        message = f"Published {before['branch']} to {target}."
    elif before["ahead"]:
        message = f"Pushed {_plural(before['ahead'])} to {target}."
    else:
        message = "Everything was already pushed."
    return {"ok": True, "message": message, "output": res.output, "command": res.command}


def _remote_pull(root: Path, rebase: bool) -> dict:
    upstream = gitclient.sync_state(root)["upstream"]
    old = gitclient.rev_sha(root, "HEAD")
    res = gitclient.pull(root, rebase=rebase, no_rebase=not rebase)
    if not res.ok:
        raise HTTPException(409, res.output.strip() or res.summary)
    out = _result(res)
    if rebase or not old:
        return out
    counted = gitclient.git(root, "rev-list", "--count", "--no-merges", f"{old}..HEAD")
    n = int(counted.stdout.strip() or 0) if counted.ok else 0
    if n:
        out["message"] = f"Pulled {_plural(n)} from {upstream}."
    return out


@router.post("/git/remote/{op}")
def git_remote_op(slug: str, op: Literal["fetch", "pull", "push", "sync"], body: dict | None = None) -> dict:
    root = resolve(slug)
    body = body or {}
    if op in ("push", "sync") and "force" in body:
        raise HTTPException(422, "Force push isn't available here.")
    with gitclient.network_lock(root):
        shown = body.get("branch")
        current = gitclient.head_branch(root) if op != "fetch" and shown else shown
        if current != shown:
            raise HTTPException(409, f"You switched to {current or 'a detached HEAD'}. Refresh and try again.")
        if op == "fetch":
            res = gitclient.fetch(root)
            if not res.ok:
                raise HTTPException(409, res.output.strip() or res.summary)
            return {**_result(res), "message": "Fetched from all remotes."}
        if op == "pull":
            return _remote_pull(root, bool(body.get("rebase")))
        if op == "push":
            return _remote_push(root)
        before = gitclient.sync_state(root)
        _refuse_push(before)
        if before["upstream"] and not before["upstream_gone"]:
            pulled = _remote_pull(root, False)
            pushed = _remote_push(root)
            output = f"{pulled['output']}\n{pushed['output']}".strip()
            return {**pushed, "message": f"{pulled['message']} {pushed['message']}", "output": output}
        return _remote_push(root)


@router.post("/git/checkout")
def git_checkout(slug: str, body: CheckoutBody) -> dict:
    root = resolve(slug)
    branch = next((b for b in gitclient.branches(root) if b.name == body.name), None)
    if branch is None:
        raise HTTPException(404, f"No branch {body.name}.")
    res = gitclient.checkout(root, branch)
    if not res.ok:
        raise HTTPException(409, res.output.strip() or res.summary)
    return _result(res)


@router.post("/git/branch")
def git_new_branch(slug: str, body: BranchBody) -> dict:
    root = resolve(slug)
    if not gitclient.valid_ref_name(root, body.name):
        raise HTTPException(422, f"Not a valid branch name: {body.name!r}")
    if body.start and not gitclient.ref_ok(body.start):
        raise HTTPException(422, f"Not a branch or commit name: {body.start!r}")
    res = gitclient.create_branch(root, body.name, start=body.start, switch=body.switch)
    if not res.ok:
        raise HTTPException(409, res.output.strip() or res.summary)
    return _result(res)


@router.get("/files/tree")
def files_tree(slug: str, path: str = "") -> dict:
    from hivemind.search import SKIP_DIRS

    root = resolve(slug)
    folder = _inside(root, path) if path else root.resolve()
    if not folder.is_dir():
        raise HTTPException(404, "Not a folder.")
    entries = []
    try:
        for child in sorted(folder.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))[:MAX_TREE]:
            if child.is_dir() and child.name in SKIP_DIRS:
                continue
            try:
                rel = child.resolve().relative_to(root.resolve()).as_posix()
            except ValueError:
                continue
            entries.append({"name": child.name, "path": rel, "dir": child.is_dir()})
    except OSError as exc:
        raise HTTPException(409, str(exc))
    return {"path": path, "entries": entries}


@router.get("/files/read")
def files_read(slug: str, path: str) -> dict:
    from hivemind import filekinds

    root = resolve(slug)
    target = _inside(root, path)
    if not target.is_file():
        raise HTTPException(404, "Not a file.")
    try:
        info = filekinds.inspect(target, path)
    except OSError as exc:
        raise HTTPException(409, str(exc))
    info["writable"] = info["editable"] and not filekinds.blocked(path)
    info["mtime_ns"] = str(info["mtime_ns"])
    return info


@router.get("/files/raw")
def files_raw(slug: str, path: str):
    from fastapi.responses import FileResponse

    from hivemind import filekinds

    root = resolve(slug)
    target = _inside(root, path)
    if not target.is_file():
        raise HTTPException(404, "Not a file.")
    if filekinds.kind_by_name(target.name) not in filekinds.MEDIA_KINDS:
        raise HTTPException(415, "Hivemind only serves images, PDFs, audio and video this way.")
    if target.stat().st_size > filekinds.MAX_RAW:
        raise HTTPException(413, "That file is too large to preview.")
    headers = {"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox", "Cache-Control": "no-store"}
    return FileResponse(target, media_type=filekinds.mime_for(target.name), headers=headers, content_disposition_type="inline")


class FileWrite(BaseModel):
    path: str = Field(min_length=1, max_length=1000)
    text: str = Field(max_length=4_000_000)
    mtime_ns: int | None = Field(default=None, ge=0)
    overwrite: bool = False


@router.post("/files/write")
def files_write(slug: str, body: FileWrite) -> dict:
    from hivemind import filekinds

    root = resolve(slug)
    target = _inside(root, body.path)
    if filekinds.blocked(body.path) or filekinds.blocked(target.relative_to(root.resolve()).as_posix()):
        raise HTTPException(403, "Hivemind does not edit its own or git's files here.")
    if not target.is_file():
        raise HTTPException(404, "Not a file.")
    current = filekinds.inspect(target, body.path)
    if not current["editable"]:
        raise HTTPException(415, current["note"] or "This file can't be edited as text.")
    if not body.overwrite and body.mtime_ns is not None and body.mtime_ns != current["mtime_ns"]:
        raise HTTPException(409, "This file changed on disk since you opened it.")
    try:
        filekinds.atomic_write(target, filekinds.encode(body.text, current["eol"], current["bom"]))
    except OSError as exc:
        raise HTTPException(409, str(exc))
    st = target.stat()
    return {"ok": True, "path": body.path, "size": st.st_size, "mtime_ns": str(st.st_mtime_ns)}


@router.post("/files/upload")
async def files_upload(slug: str, request: Request, path: str = Query(min_length=1, max_length=1000), overwrite: bool = False) -> dict:
    from hivemind import filekinds

    root = resolve(slug)
    target = _inside(root, path)
    top = root.resolve()
    if filekinds.blocked(path) or filekinds.blocked(target.relative_to(top).as_posix()):
        raise HTTPException(403, "Hivemind does not write into its own or git's folders.")
    if target == top:
        raise HTTPException(422, "Give the file a name.")
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > filekinds.MAX_UPLOAD:
        raise HTTPException(413, "That file is larger than 50 MB.")
    if target.is_dir():
        raise HTTPException(409, "A folder with that name already exists.")
    if target.exists() and not overwrite:
        raise HTTPException(409, "A file with that name already exists.")
    for parent in target.relative_to(top).parents:
        if parent != Path(".") and (top / parent).exists() and not (top / parent).is_dir():
            raise HTTPException(409, f"{parent.as_posix()} is a file, not a folder.")
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > filekinds.MAX_UPLOAD:
            raise HTTPException(413, "That file is larger than 50 MB.")
        chunks.append(chunk)
    try:
        filekinds.atomic_write(target, b"".join(chunks))
    except OSError as exc:
        raise HTTPException(409, str(exc))
    return {"ok": True, "path": target.relative_to(top).as_posix(), "size": total}


class Reveal(BaseModel):
    path: str = Field(default="", max_length=1000)


@router.post("/files/reveal")
def files_reveal(slug: str, body: Reveal) -> dict:
    from hivemind import reveal

    root = resolve(slug)
    target = _inside(root, body.path) if body.path else root.resolve()
    if not target.exists():
        raise HTTPException(404, "That file or folder no longer exists.")
    try:
        reveal.launch(target)
    except OSError as exc:
        raise HTTPException(409, f"Could not open the file manager: {exc}")
    return {"ok": True, "path": str(target)}


@router.post("/files/open-editor")
def files_open_editor(slug: str, path: str = Query(max_length=1000)) -> dict:
    from hivemind import editor

    root = resolve(slug)
    target = _inside(root, path)
    if not target.is_file():
        raise HTTPException(404, "That file no longer exists.")
    try:
        used = editor.open_path(target, root=root)
    except OSError as exc:
        raise HTTPException(409, f"Could not open the editor: {exc}")
    return {"ok": True, "message": f"Opened in {used}."}


@router.get("/files/search")
def files_search(slug: str, q: str = Query(min_length=1, max_length=500), regex: bool = False, case: bool = False) -> dict:
    from hivemind.search import search

    try:
        hits, engine, truncated = search(resolve(slug), q, regex=regex, case=case)
    except ValueError as e:
        raise HTTPException(422, str(e))
    return {"engine": engine, "truncated": truncated, "hits": [asdict(h) for h in hits]}


@router.get("/files/find")
def files_find(slug: str, q: str = Query(min_length=1, max_length=200), limit: int = Query(50, ge=1, le=100)) -> dict:
    from hivemind.search import find_files

    paths, truncated = find_files(resolve(slug), q, limit)
    return {"paths": paths, "truncated": truncated}


@router.get("/github/runs")
def gh_runs(slug: str, branch: str | None = None) -> dict:
    from hivemind import ghclient

    if not ghclient.available():
        return {"available": False, "runs": [], "error": "The GitHub CLI (gh) is not installed."}
    runs, err = ghclient.runs(resolve(slug), branch=branch)
    return {"available": True, "runs": [{**asdict(r), "state": r.state} for r in runs], "error": err}


@router.get("/github/runs/{run_id}/jobs")
def gh_jobs(slug: str, run_id: int) -> dict:
    from hivemind import ghclient

    jobs, err = ghclient.jobs(resolve(slug), run_id)
    return {"jobs": [asdict(j) for j in jobs], "error": err}


@router.get("/github/runs/{run_id}/log")
def gh_log(slug: str, run_id: int) -> dict:
    from hivemind import ghclient

    res = ghclient.failed_log(resolve(slug), run_id)
    return {"ok": res.ok, "text": gitclient.clip(res.output)}


@router.post("/github/runs/{run_id}/rerun")
def gh_rerun(slug: str, run_id: int) -> dict:
    from hivemind import ghclient

    res = ghclient.rerun(resolve(slug), run_id)
    if not res.ok:
        raise HTTPException(409, res.output.strip() or res.summary)
    return {"ok": True, "message": "Re-running the failed jobs."}
