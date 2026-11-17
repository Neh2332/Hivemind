from __future__ import annotations

import re
from dataclasses import asdict
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from hivemind import ghclient, gitclient
from hivemind.server.api import resolve

router = APIRouter(prefix="/api")
REMOTE_RE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
URL_RE = re.compile(r"^(https://|git@|ssh://)[^\s]{3,500}$")


def _ok(res, success: str | None = None) -> dict:
    if not res.ok:
        raise HTTPException(409, (res.output or res.summary).strip()[-4000:] or "Failed.")
    return {"ok": True, "message": success or res.summary, "output": res.output[-4000:]}


def _gh_ok(res, success: str | None = None) -> dict:
    if not res.ok:
        raise HTTPException(409, ghclient.explain(res) or "Failed.")
    return {"ok": True, "message": success or res.summary, "output": res.output[-4000:]}


def _names(items: list[str], valid, message: str) -> list[str]:
    out: list[str] = []
    for x in items:
        if not valid(x):
            raise HTTPException(422, message.format(x))
        if x not in out:
            out.append(x)
    return out


def _reviewers(items: list[str]) -> list[str]:
    return _names(items, lambda x: bool(ghclient.REVIEWER_RE.match(x)), "Not a GitHub user or team: '{}'")


def _labels(items: list[str]) -> list[str]:
    return _names(items, ghclient.label_ok, "Labels can't contain commas or control characters: '{}'")


def _ref(ref: str) -> str:
    if not gitclient.ref_ok(ref):
        raise HTTPException(422, f"Not a branch or commit name: {ref!r}")
    return ref


def _sha(sha: str) -> str:
    if not gitclient.SHA_RE.match(sha or ""):
        raise HTTPException(422, "Not a commit id.")
    return sha


def _branch(root, name: str):
    found = next((b for b in gitclient.branches(root) if b.name == name), None)
    if found is None:
        raise HTTPException(404, f"No branch {name}.")
    return found


class Ref(BaseModel):
    ref: str = Field(min_length=1, max_length=250)


class Sha(BaseModel):
    sha: str = Field(min_length=4, max_length=64)


class Rename(BaseModel):
    old: str
    new: str


class DeleteBranch(BaseModel):
    name: str
    force: bool = False


class Reset(BaseModel):
    sha: str
    mode: Literal["soft", "mixed", "hard"] = "mixed"


class StashBody(BaseModel):
    message: str = Field("", max_length=500)
    include_untracked: bool = True


class StashAction(BaseModel):
    ref: str = Field(pattern=r"^stash@\{\d{1,4}\}$")
    action: Literal["apply", "pop", "drop"]


class TagBody(BaseModel):
    name: str
    sha: str = ""
    message: str = Field("", max_length=5000)


class RemoteBody(BaseModel):
    name: str
    url: str


class PrCreate(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    body: str = Field("", max_length=60000)
    base: str = ""
    head: str = ""
    draft: bool = False
    push: bool = True
    reviewers: list[str] = Field(default_factory=list, max_length=15)
    labels: list[str] = Field(default_factory=list, max_length=20)


class PrMerge(BaseModel):
    method: Literal["merge", "squash", "rebase"] = "merge"
    delete_branch: bool = False
    match_head: str | None = Field(default=None, pattern=r"^[0-9a-f]{40}$")


class PrText(BaseModel):
    body: str = Field(min_length=1, max_length=60000)


class PrReview(BaseModel):
    event: Literal["approve", "request_changes", "comment"]
    body: str = Field("", max_length=60000)


class PrEdit(BaseModel):
    title: str | None = Field(default=None, max_length=300)
    body: str | None = Field(default=None, max_length=60000)
    base: str | None = None
    add_reviewers: list[str] = Field(default_factory=list, max_length=15)
    remove_reviewers: list[str] = Field(default_factory=list, max_length=15)
    add_labels: list[str] = Field(default_factory=list, max_length=20)
    remove_labels: list[str] = Field(default_factory=list, max_length=20)


@router.get("/ws/{slug}/git/refs")
def refs(slug: str) -> dict:
    root = resolve(slug)
    st = gitclient.status(root)
    return {
        "current": st.branch,
        "detached": st.detached,
        "head": gitclient.head_sha(root),
        "branches": [asdict(b) for b in gitclient.branches(root)],
        "tags": gitclient.tags(root),
        "remotes": [{"name": n, "url": u} for n, u in gitclient.remotes(root)],
        "stashes": [asdict(s) for s in gitclient.stashes(root)],
        "operation": st.operation,
    }


@router.get("/ws/{slug}/git/history")
def history(slug: str, ref: str = "", path: str = "", limit: int = Query(200, ge=1, le=2000), skip: int = Query(0, ge=0)) -> list[dict]:
    root = resolve(slug)
    if ref:
        _ref(ref)
    return [asdict(c) for c in gitclient.log_ref(root, ref, limit=limit, path=path, skip=skip)]


@router.get("/ws/{slug}/git/commits/{sha}")
def commit_detail(slug: str, sha: str) -> dict:
    root = resolve(slug)
    info = gitclient.commit_info(root, _sha(sha))
    if info is None:
        raise HTTPException(404, "No such commit.")
    return {**asdict(info), "files": [asdict(f) for f in gitclient.commit_files(root, info.sha)]}


@router.get("/ws/{slug}/git/commits/{sha}/diff")
def commit_diff(slug: str, sha: str, path: str) -> dict:
    return {"path": path, "diff": gitclient.commit_file_diff(resolve(slug), _sha(sha), path)}


@router.get("/ws/{slug}/git/compare")
def compare(slug: str, base: str, head: str) -> dict:
    return gitclient.compare(resolve(slug), _ref(base), _ref(head))


@router.get("/ws/{slug}/git/compare/diff")
def compare_diff(slug: str, base: str, head: str, path: str) -> dict:
    return {"path": path, "diff": gitclient.compare_file_diff(resolve(slug), _ref(base), _ref(head), path)}


@router.post("/ws/{slug}/git/branch/rename")
def rename_branch(slug: str, body: Rename) -> dict:
    root = resolve(slug)
    _branch(root, body.old)
    if not gitclient.valid_ref_name(root, body.new):
        raise HTTPException(422, f"Not a valid branch name: {body.new!r}")
    return _ok(gitclient.rename_branch(root, body.old, body.new), f"Renamed {body.old} to {body.new}.")


@router.post("/ws/{slug}/git/branch/delete")
def delete_branch(slug: str, body: DeleteBranch) -> dict:
    root = resolve(slug)
    branch = _branch(root, body.name)
    if branch.current:
        raise HTTPException(409, "You can't delete the branch you're on. Switch to another branch first.")
    if branch.remote:
        with gitclient.network_lock(root):
            return _ok(gitclient.delete_branch(root, branch, force=body.force), f"Deleted {body.name}.")
    return _ok(gitclient.delete_branch(root, branch, force=body.force), f"Deleted {body.name}.")


@router.post("/ws/{slug}/git/merge")
def merge(slug: str, body: Ref) -> dict:
    return _ok(gitclient.merge(resolve(slug), _ref(body.ref)), f"Merged {body.ref}.")


@router.post("/ws/{slug}/git/rebase")
def rebase(slug: str, body: Ref) -> dict:
    return _ok(gitclient.rebase(resolve(slug), _ref(body.ref)), f"Rebased onto {body.ref}.")


@router.post("/ws/{slug}/git/operation/{what}")
def operation(slug: str, what: Literal["abort", "continue"]) -> dict:
    root = resolve(slug)
    op = gitclient.status(root).operation
    if not op:
        raise HTTPException(409, "No merge, rebase, cherry-pick or revert is in progress.")
    res = gitclient.abort(root, op) if what == "abort" else gitclient.continue_op(root, op)
    return _ok(res, f"{op.capitalize()} {'aborted' if what == 'abort' else 'continued'}.")


@router.post("/ws/{slug}/git/checkout-commit")
def checkout_commit(slug: str, body: Sha) -> dict:
    return _ok(gitclient.checkout_commit(resolve(slug), _sha(body.sha)), f"Checked out {body.sha[:7]} (detached).")


@router.post("/ws/{slug}/git/cherry-pick")
def cherry_pick(slug: str, body: Sha) -> dict:
    return _ok(gitclient.cherry_pick(resolve(slug), _sha(body.sha)), f"Cherry-picked {body.sha[:7]}.")


@router.post("/ws/{slug}/git/revert")
def revert(slug: str, body: Sha) -> dict:
    return _ok(gitclient.revert(resolve(slug), _sha(body.sha)), f"Reverted {body.sha[:7]}.")


@router.post("/ws/{slug}/git/reset")
def reset(slug: str, body: Reset) -> dict:
    return _ok(gitclient.reset_to(resolve(slug), _sha(body.sha), body.mode), f"Reset ({body.mode}) to {body.sha[:7]}.")


@router.post("/ws/{slug}/git/undo-commit")
def undo_commit(slug: str) -> dict:
    return _ok(gitclient.undo_last_commit(resolve(slug)), "Undid the last commit. Its changes are staged.")


@router.post("/ws/{slug}/git/stash")
def stash(slug: str, body: StashBody) -> dict:
    return _ok(gitclient.stash_push(resolve(slug), body.message, include_untracked=body.include_untracked), "Stashed your changes.")


@router.post("/ws/{slug}/git/stash/action")
def stash_action(slug: str, body: StashAction) -> dict:
    root = resolve(slug)
    if body.action == "drop":
        return _ok(gitclient.stash_drop(root, body.ref), f"Dropped {body.ref}.")
    return _ok(gitclient.stash_apply(root, body.ref, pop=body.action == "pop"), f"{'Popped' if body.action == 'pop' else 'Applied'} {body.ref}.")


@router.get("/ws/{slug}/git/stash/show")
def stash_show(slug: str, ref: str = Query(pattern=r"^stash@\{\d{1,4}\}$")) -> dict:
    return {"ref": ref, "diff": gitclient.show_stash(resolve(slug), ref)}


@router.post("/ws/{slug}/git/tags")
def create_tag(slug: str, body: TagBody) -> dict:
    root = resolve(slug)
    if not gitclient.ref_ok(body.name) or body.name.endswith(("/", ".lock")):
        raise HTTPException(422, f"Not a valid tag name: {body.name!r}")
    if body.sha:
        _sha(body.sha)
    return _ok(gitclient.create_tag(root, body.name, body.sha, body.message), f"Tagged {body.name}.")


@router.delete("/ws/{slug}/git/tags/{name}")
def delete_tag(slug: str, name: str) -> dict:
    return _ok(gitclient.delete_tag(resolve(slug), _ref(name)), f"Deleted tag {name}.")


@router.post("/ws/{slug}/git/push-tags")
def push_tags(slug: str) -> dict:
    root = resolve(slug)
    with gitclient.network_lock(root):
        return _ok(gitclient.push_tags(root), "Pushed tags.")


@router.post("/ws/{slug}/git/remotes")
def add_remote(slug: str, body: RemoteBody) -> dict:
    if not REMOTE_RE.match(body.name) or body.name.startswith("-"):
        raise HTTPException(422, "Remote names use letters, digits, dots, dashes and underscores.")
    if not URL_RE.match(body.url):
        raise HTTPException(422, "Use an https:// or git@ URL.")
    return _ok(gitclient.add_remote(resolve(slug), body.name, body.url), f"Added remote {body.name}.")


@router.delete("/ws/{slug}/git/remotes/{name}")
def remove_remote(slug: str, name: str) -> dict:
    if not REMOTE_RE.match(name):
        raise HTTPException(422, "Not a remote name.")
    return _ok(gitclient.remove_remote(resolve(slug), name), f"Removed remote {name}.")


@router.post("/ws/{slug}/git/publish")
def publish(slug: str) -> dict:
    root = resolve(slug)
    with gitclient.network_lock(root):
        s = gitclient.sync_state(root)
        if s["detached"]:
            raise HTTPException(409, gitclient.DETACHED_TEXT)
        if s["no_commits"]:
            raise HTTPException(409, gitclient.UNBORN_TEXT)
        return _ok(gitclient.push_branch(root, s["branch"]), "Published the branch.")


@router.get("/ws/{slug}/git/sync")
def git_sync(slug: str, branch: str = "") -> dict:
    root = resolve(slug)
    try:
        return gitclient.sync_state(root, branch)
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    except LookupError as exc:
        raise HTTPException(404, str(exc))


@router.get("/github/account")
def account() -> dict:
    return ghclient.account()


@router.post("/ws/{slug}/github/auth/{action}")
def github_auth(slug: str, action: Literal["login", "logout"], request: Request) -> dict:
    from hivemind.server.terms import TermError

    root = resolve(slug)
    exe = ghclient.gh_exe()
    if not exe:
        raise HTTPException(409, "The GitHub CLI (gh) is not installed. Get it from https://cli.github.com, then try again.")
    if action == "login":
        argv = [exe, "auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"]
        title = "GitHub sign-in"
    else:
        argv = [exe, "auth", "logout", "--hostname", "github.com"]
        title = "GitHub sign-out"
    try:
        session = request.app.state.terms.create(slug, root, "command", argv=argv, title=title, rows=24, cols=100)
    except TermError as e:
        raise HTTPException(409, str(e))
    return session.info()


@router.get("/ws/{slug}/github/repo")
def repo(slug: str) -> dict:
    data, err = ghclient.repo_view(resolve(slug))
    return {"repo": data, "error": err}


@router.get("/ws/{slug}/github/repo/meta")
def repo_meta(slug: str) -> dict:
    return ghclient.repo_meta(resolve(slug))


@router.get("/ws/{slug}/github/pulls")
def pulls(slug: str, state: Literal["open", "closed", "merged", "all"] = "open", head: str = "") -> dict:
    root = resolve(slug)
    if head and not ghclient.BRANCH_RE.match(head):
        raise HTTPException(422, f"Not a branch name: {head!r}")
    rows, err = ghclient.pr_list(root, state=state, head=head)
    _record_pr(root, rows)
    return {"pulls": rows, "error": err}


@router.get("/ws/{slug}/github/pulls/{number}")
def pull(slug: str, number: int) -> dict:
    root = resolve(slug)
    data, err = ghclient.pr_view(root, number)
    if data is None:
        if "Could not resolve to a PullRequest" in err:
            raise HTTPException(404, err)
        raise HTTPException(409, err or f"No pull request #{number}.")
    _record_pr(root, [data])
    return data


def _record_pr(root, rows: list[dict]) -> None:
    try:
        from hivemind import ambient

        current = ambient.branch(root)
        pr = next((p for p in rows if current and p.get("head") == current), None)
        if pr is None:
            return
        entry = {"number": pr.get("number"), "title": pr.get("title", ""), "state": pr.get("state", ""), "branch": current}
        checks = pr.get("checks") or {}
        if checks.get("total"):
            entry["checks"] = f"{checks.get('passed', 0)}/{checks['total']}"
        ambient.record(root, "pr", entry)
    except Exception:
        pass


@router.get("/ws/{slug}/github/pulls/{number}/diff")
def pull_diff(slug: str, number: int) -> dict:
    res = ghclient.pr_diff(resolve(slug), number)
    if not res.ok:
        raise HTTPException(409, ghclient.explain(res))
    diff, files, total = ghclient.split_diff(res.stdout)
    return {"diff": diff, "files": files, "total": total}


@router.get("/ws/{slug}/github/pulls/{number}/checks")
def pull_checks(slug: str, number: int) -> dict:
    rows, err = ghclient.pr_checks(resolve(slug), number)
    return {"checks": rows, "error": err}


def _default_base(root, remote: str) -> str:
    if not remote:
        return ""
    res = gitclient.git(root, "symbolic-ref", "-q", "--short", f"refs/remotes/{remote}/HEAD")
    name = res.stdout.strip() if res.ok else ""
    return name[len(remote) + 1:] if name.startswith(remote + "/") else ""


def _resolve_base(root, base: str, will_push: bool) -> str:
    if base:
        return base
    found = _default_base(root, gitclient.first_remote(root))
    if found:
        return found
    data, err = ghclient.repo_view(root)
    found = (data or {}).get("default_branch", "")
    if not found and will_push:
        raise HTTPException(409, ghclient.explain(ghclient.Result(False, "gh repo view", err or "GitHub didn't report a default branch.")))
    return found


def _push_head(root, head: str) -> int:
    try:
        s = gitclient.sync_state(root, head)
    except ValueError:
        raise HTTPException(422, f"Not a branch name: {head!r}")
    except LookupError as exc:
        raise HTTPException(409, str(exc))
    if s["push_blocked"]:
        raise HTTPException(409, s["push_blocked"])
    tracked = bool(s["upstream"]) and not s["upstream_gone"]
    if tracked and s["ahead"] and s["behind"]:
        raise HTTPException(409, f"{head} and {s['upstream']} have both changed. Pull first, then open the pull request.")
    if tracked and not s["ahead"]:
        return 0
    with gitclient.network_lock(root):
        res = gitclient.push_branch(root, head)
    if not res.ok:
        detail = res.output.strip() or res.summary
        if gitclient.push_rejected(res.output):
            detail = (f"Push rejected: {s['upstream'] or head} has commits you don't have. "
                      f"Pull them first, then push again.\n\n{detail}")
        raise HTTPException(409, f"Couldn't push {head} before opening the pull request:\n{detail[-2000:]}")
    return s["ahead"]


@router.post("/ws/{slug}/github/pulls", status_code=201)
def create_pull(slug: str, body: PrCreate) -> dict:
    root = resolve(slug)
    reviewers = _reviewers(body.reviewers)
    labels = _labels(body.labels)
    head = body.head or gitclient.sync_state(root)["branch"]
    if not head:
        raise HTTPException(409, "You're not on a branch. Create a branch first, then open the pull request.")
    will_push = body.push and gitclient.branch_exists(root, head)
    base = _resolve_base(root, body.base, will_push)
    if base and head == base:
        raise HTTPException(409, "Create a branch for these commits first, then open the pull request from it.")
    pushed = _push_head(root, head) if will_push else 0
    res = ghclient.pr_create(root, body.title.strip(), body.body, body.base, head, draft=body.draft, reviewers=reviewers, labels=labels)
    if not res.ok:
        raise HTTPException(409, ghclient.explain(res))
    url = next((ln.strip() for ln in res.stdout.splitlines() if ln.strip().startswith("https://")), "")
    m = re.search(r"/pull/(\d+)", url)
    message = f"Opened pull request #{m.group(1)}." if m else "Opened pull request."
    if pushed:
        message += f" Pushed {pushed} commit{'' if pushed == 1 else 's'} first."
    return {"ok": True, "message": message, "url": url, "number": int(m.group(1)) if m else None, "pushed": pushed}


def _merge_guard(root, number: int) -> None:
    view, err = ghclient.pr_view(root, number)
    if view is None:
        raise HTTPException(404 if "Could not resolve to a PullRequest" in err else 409, err or f"No pull request #{number}.")
    head = view["head"]
    if not gitclient.branch_exists(root, head):
        return
    try:
        s = gitclient.sync_state(root, head)
    except (ValueError, LookupError):
        raise HTTPException(409, f"Can't check your local {head} branch. Untick Delete branch to merge.")
    if s["ahead"] > 0 and gitclient.rev_sha(root, f"refs/heads/{head}") != view["head_sha"]:
        n = s["ahead"]
        raise HTTPException(409, f"Your local {head} has {n} commit{'' if n == 1 else 's'} that aren't on GitHub. "
                                 "Push them or untick Delete branch.")
    if gitclient.head_branch(root) == head and gitclient.tracked_dirty(root):
        raise HTTPException(409, f"You have uncommitted changes on {head}. Commit or stash them, or untick Delete branch, "
                                 f"because gh switches away from {head} when it deletes it.")


@router.post("/ws/{slug}/github/pulls/{number}/merge")
def merge_pull(slug: str, number: int, body: PrMerge) -> dict:
    root = resolve(slug)
    match = body.match_head or ""
    if not body.delete_branch:
        return _gh_ok(ghclient.pr_merge(root, number, body.method, False, match), f"Merged #{number}.")
    with gitclient.network_lock(root):
        _merge_guard(root, number)
        res = ghclient.pr_merge(root, number, body.method, True, match)
    return _gh_ok(res, f"Merged #{number}.")


@router.post("/ws/{slug}/github/pulls/{number}/state/{action}")
def pull_state(slug: str, number: int, action: Literal["close", "reopen", "ready", "draft", "checkout"]) -> dict:
    root = resolve(slug)
    labels = {"close": "Closed", "reopen": "Reopened", "ready": "Marked ready for review", "checkout": "Checked out"}
    message = f"Converted #{number} to draft." if action == "draft" else f"{labels[action]} #{number}."
    if action == "checkout":
        with gitclient.network_lock(root):
            return _gh_ok(ghclient.pr_state(root, number, action), message)
    return _gh_ok(ghclient.pr_state(root, number, action), message)


@router.post("/ws/{slug}/github/pulls/{number}/comment")
def comment_pull(slug: str, number: int, body: PrText) -> dict:
    if not body.body.strip():
        raise HTTPException(422, "Write a comment first.")
    return _gh_ok(ghclient.pr_comment(resolve(slug), number, body.body), "Comment posted.")


@router.post("/ws/{slug}/github/pulls/{number}/review")
def review_pull(slug: str, number: int, body: PrReview) -> dict:
    if body.event != "approve" and not body.body.strip():
        raise HTTPException(422, "Write a comment for this review.")
    names = {"approve": "Approved", "request_changes": "Requested changes on", "comment": "Reviewed"}
    return _gh_ok(ghclient.pr_review(resolve(slug), number, body.event, body.body), f"{names[body.event]} #{number}.")


@router.patch("/ws/{slug}/github/pulls/{number}")
def edit_pull(slug: str, number: int, body: PrEdit) -> dict:
    add_r, remove_r = _reviewers(body.add_reviewers), _reviewers(body.remove_reviewers)
    add_l, remove_l = _labels(body.add_labels), _labels(body.remove_labels)
    if body.title is None and body.body is None and not body.base and not (add_r or remove_r or add_l or remove_l):
        raise HTTPException(422, "Nothing to change.")
    res = ghclient.pr_edit(resolve(slug), number, body.title, body.body, body.base, add_r, remove_r, add_l, remove_l)
    return _gh_ok(res, f"Updated #{number}.")
