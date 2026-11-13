from __future__ import annotations

import json
import os
import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

TIMEOUT = 60
CLONE_TIMEOUT = 600
LOG_LIMIT = 400_000
REPO_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/(?!\.{1,2}$)[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$")
OWNER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}$")
RUN_FIELDS = "databaseId,displayTitle,status,conclusion,workflowName,headBranch,event,createdAt,url,number"
REPO_FIELDS = "nameWithOwner,description,isPrivate,isFork,updatedAt,url,primaryLanguage"


@dataclass
class Result:
    ok: bool
    command: str
    output: str
    stdout: str = ""

    @property
    def summary(self) -> str:
        lines = [ln for ln in self.output.strip().splitlines() if ln.strip()]
        return lines[-1] if lines else ("Done." if self.ok else "Failed.")


@dataclass
class Run:
    id: int
    title: str
    workflow: str
    branch: str
    event: str
    status: str
    conclusion: str
    created: str
    url: str
    number: int = 0

    @property
    def state(self) -> str:
        if self.status != "completed":
            return {"in_progress": "running", "queued": "queued", "waiting": "waiting", "requested": "queued", "pending": "queued"}.get(self.status, self.status)
        return {"success": "passed", "failure": "failed", "cancelled": "cancelled", "skipped": "skipped", "timed_out": "timed out",
                "action_required": "needs action", "neutral": "neutral", "startup_failure": "failed", "stale": "stale"}.get(self.conclusion, self.conclusion or "done")


@dataclass
class Job:
    name: str
    status: str
    conclusion: str
    steps: list[tuple[str, str]] = field(default_factory=list)


@dataclass
class Repo:
    name: str
    description: str
    private: bool
    fork: bool
    updated: str
    url: str
    language: str = ""


def gh_exe() -> str | None:
    from hivemind.paths import safe_which

    override = os.environ.get("HIVEMIND_GH")
    if override:
        return override
    return safe_which("gh")


def available() -> bool:
    return gh_exe() is not None


def _env() -> dict:
    env = dict(os.environ)
    env["GH_PROMPT_DISABLED"] = "1"
    env["GH_NO_UPDATE_NOTIFIER"] = "1"
    env["GH_NO_EXTENSION_UPDATE_NOTIFIER"] = "1"
    env["NO_COLOR"] = "1"
    env["GH_PAGER"] = "cat"
    env["GIT_TERMINAL_PROMPT"] = "0"
    env.pop("GH_DEBUG", None)
    return env


def gh(root: Path | None, *args: str, timeout: int = TIMEOUT) -> Result:
    exe = gh_exe()
    label = "gh " + " ".join(args)
    if not exe:
        return Result(False, label, "The GitHub CLI (gh) is not installed. Install it from https://cli.github.com and run `gh auth login`.")
    argv = [exe, *args]
    if exe.lower().endswith(".py"):
        import sys

        argv = [sys.executable, exe, *args]
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, encoding="utf-8", errors="replace", env=_env(),
                              cwd=str(root) if root else None, timeout=timeout, stdin=subprocess.DEVNULL,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        return Result(False, label, f"gh {args[0]} timed out after {timeout} s.")
    except OSError as exc:
        return Result(False, label, str(exc))
    out = (proc.stdout or "") + (("\n" + proc.stderr) if proc.stderr else "")
    return Result(proc.returncode == 0, label, out.strip(), proc.stdout or "")


def _json(res: Result):
    if not res.ok:
        return None
    try:
        return json.loads(res.stdout or "null")
    except ValueError:
        return None


def auth_status() -> tuple[bool, str]:
    res = gh(None, "auth", "status", "--hostname", "github.com")
    if res.ok:
        m = re.search(r"account (\S+)", res.output)
        return True, f"signed in as {m.group(1)}" if m else "signed in"
    if not available():
        return False, res.output
    return False, "not signed in. Run `gh auth login` in a terminal."


def repo_of(root: Path) -> tuple[str | None, str]:
    res = gh(root, "repo", "view", "--json", "nameWithOwner,url")
    data = _json(res)
    if isinstance(data, dict) and REPO_RE.match(str(data.get("nameWithOwner", ""))):
        return data["nameWithOwner"], ""
    out = res.output.lower()
    if "no git remotes" in out or "not a git repository" in out or "none of the git remotes" in out:
        return None, "This workspace has no GitHub remote."
    return None, res.summary


def runs(root: Path, branch: str | None = None, limit: int = 30) -> tuple[list[Run], str]:
    args = ["run", "list", "--json", RUN_FIELDS, "--limit", str(max(1, min(100, limit)))]
    if branch:
        if branch.startswith("-") or not re.match(r"^[\w./-]{1,200}$", branch):
            return [], f"Unusual branch name: {branch!r}"
        args += ["--branch", branch]
    res = gh(root, *args)
    data = _json(res)
    if not isinstance(data, list):
        return [], res.summary
    out = []
    for d in data:
        try:
            out.append(Run(int(d.get("databaseId")), str(d.get("displayTitle", "")), str(d.get("workflowName", "")),
                           str(d.get("headBranch", "")), str(d.get("event", "")), str(d.get("status", "")),
                           str(d.get("conclusion", "") or ""), str(d.get("createdAt", "")), str(d.get("url", "")), int(d.get("number") or 0)))
        except (TypeError, ValueError):
            continue
    return out, ""


def _run_id(run_id) -> str:
    text = str(run_id)
    if not text.isdigit():
        raise ValueError("run ids are numbers")
    return text


def jobs(root: Path, run_id) -> tuple[list[Job], str]:
    res = gh(root, "run", "view", _run_id(run_id), "--json", "jobs")
    data = _json(res)
    if not isinstance(data, dict):
        return [], res.summary
    out = []
    for j in data.get("jobs") or []:
        steps = [(str(s.get("name", "")), str(s.get("conclusion") or s.get("status") or "")) for s in j.get("steps") or []]
        out.append(Job(str(j.get("name", "")), str(j.get("status", "")), str(j.get("conclusion") or ""), steps))
    return out, ""


def failed_log(root: Path, run_id) -> Result:
    res = gh(root, "run", "view", _run_id(run_id), "--log-failed", timeout=120)
    if len(res.output) > LOG_LIMIT:
        res.output = "... (earlier lines cut)\n" + res.output[-LOG_LIMIT:]
    return res


def rerun(root: Path, run_id, failed_only: bool = True) -> Result:
    args = ["run", "rerun", _run_id(run_id)]
    if failed_only:
        args.append("--failed")
    return gh(root, *args)


def open_in_browser(root: Path | None, run_id=None, repo: str | None = None) -> Result:
    if run_id is not None:
        return gh(root, "run", "view", _run_id(run_id), "--web")
    if repo:
        if not REPO_RE.match(repo):
            raise ValueError(f"not a repository name: {repo}")
        return gh(None, "repo", "view", repo, "--web")
    return gh(root, "repo", "view", "--web")


def owners() -> tuple[list[str], str]:
    me = gh(None, "api", "user", "--jq", ".login")
    if not me.ok:
        return [], me.summary
    names = [me.stdout.strip()]
    orgs = gh(None, "api", "user/orgs", "--jq", ".[].login")
    if orgs.ok:
        names += [ln.strip() for ln in orgs.stdout.splitlines() if ln.strip()]
    return [n for n in names if OWNER_RE.match(n)], ""


def repos(owner: str | None = None, limit: int = 100) -> tuple[list[Repo], str]:
    args = ["repo", "list"]
    if owner:
        if not OWNER_RE.match(owner):
            return [], f"not an account name: {owner}"
        args.append(owner)
    args += ["--json", REPO_FIELDS, "--limit", str(max(1, min(1000, limit)))]
    res = gh(None, *args)
    data = _json(res)
    if not isinstance(data, list):
        return [], res.summary
    out = []
    for d in data:
        name = str(d.get("nameWithOwner", ""))
        if not REPO_RE.match(name):
            continue
        lang = d.get("primaryLanguage") or {}
        out.append(Repo(name, str(d.get("description") or ""), bool(d.get("isPrivate")), bool(d.get("isFork")),
                        str(d.get("updatedAt", "")), str(d.get("url", "")), str(lang.get("name", "")) if isinstance(lang, dict) else ""))
    out.sort(key=lambda r: r.updated, reverse=True)
    return out, ""


def clone(repo: str, dest: Path) -> Result:
    if not REPO_RE.match(repo or "") or repo.startswith("-"):
        return Result(False, "gh repo clone", f"Not a repository name: {repo!r}")
    dest = Path(dest)
    if dest.exists() and any(dest.iterdir()):
        return Result(False, "gh repo clone", f"{dest} already exists and is not empty.")
    dest.parent.mkdir(parents=True, exist_ok=True)
    return gh(None, "repo", "clone", repo, str(dest), "--", "--quiet", timeout=CLONE_TIMEOUT)


PR_LIST_FIELDS = ("number,title,state,isDraft,author,headRefName,baseRefName,createdAt,updatedAt,url,reviewDecision,"
                  "additions,deletions,changedFiles,labels,statusCheckRollup")
PR_VIEW_FIELDS = (PR_LIST_FIELDS + ",body,comments,reviews,commits,files,mergeable,mergeStateStatus,closed,mergedAt,mergedBy,"
                  "reviewRequests,assignees,isCrossRepository")
BRANCH_RE = re.compile(r"^(?!-)(?!.*\.\.)[A-Za-z0-9._/+-]{1,250}$")
MERGE_METHODS = ("merge", "squash", "rebase")
REVIEW_EVENTS = {"approve": "--approve", "request_changes": "--request-changes", "comment": "--comment"}
PR_STATES = ("open", "closed", "merged", "all")


def account() -> dict:
    if not available():
        return {"available": False, "logged_in": False, "user": "", "detail": "The GitHub CLI (gh) is not installed. Get it from https://cli.github.com."}
    ok, detail = auth_status()
    user = ""
    if ok:
        me = gh(None, "api", "user", "--jq", ".login")
        name = me.stdout.strip()
        user = name if me.ok and OWNER_RE.match(name) else ""
    return {"available": True, "logged_in": ok, "user": user, "detail": detail}


def repo_view(root: Path) -> tuple[dict | None, str]:
    res = gh(root, "repo", "view", "--json", "nameWithOwner,url,description,visibility,defaultBranchRef,isFork,viewerPermission")
    data = _json(res)
    if not isinstance(data, dict):
        _name, err = repo_of(root)
        return None, err or res.summary
    default = data.get("defaultBranchRef") or {}
    return {
        "name": data.get("nameWithOwner", ""),
        "url": data.get("url", ""),
        "description": data.get("description") or "",
        "visibility": data.get("visibility", ""),
        "default_branch": default.get("name", "") if isinstance(default, dict) else "",
        "fork": bool(data.get("isFork")),
        "permission": data.get("viewerPermission", ""),
    }, ""


def _checks(rollup) -> dict:
    out = {"passed": 0, "failed": 0, "pending": 0, "total": 0}
    for c in rollup or []:
        if not isinstance(c, dict):
            continue
        state = str(c.get("conclusion") or c.get("state") or c.get("status") or "").upper()
        out["total"] += 1
        if state in ("SUCCESS", "NEUTRAL", "SKIPPED"):
            out["passed"] += 1
        elif state in ("FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"):
            out["failed"] += 1
        else:
            out["pending"] += 1
    return out


def _login(x) -> str:
    return str(x.get("login", "")) if isinstance(x, dict) else ""


def _pr(d: dict) -> dict:
    return {
        "number": d.get("number"),
        "title": d.get("title", ""),
        "state": str(d.get("state", "")).lower(),
        "draft": bool(d.get("isDraft")),
        "author": _login(d.get("author")),
        "head": d.get("headRefName", ""),
        "base": d.get("baseRefName", ""),
        "created": d.get("createdAt", ""),
        "updated": d.get("updatedAt", ""),
        "url": d.get("url", ""),
        "review_decision": str(d.get("reviewDecision") or "").lower(),
        "additions": d.get("additions", 0),
        "deletions": d.get("deletions", 0),
        "changed_files": d.get("changedFiles", 0),
        "labels": [lb.get("name", "") for lb in d.get("labels") or [] if isinstance(lb, dict)],
        "checks": _checks(d.get("statusCheckRollup")),
    }


def pr_list(root: Path, state: str = "open", limit: int = 50) -> tuple[list[dict], str]:
    if state not in PR_STATES:
        state = "open"
    res = gh(root, "pr", "list", "--state", state, "--limit", str(max(1, min(200, limit))), "--json", PR_LIST_FIELDS)
    data = _json(res)
    if not isinstance(data, list):
        return [], res.summary
    return [_pr(d) for d in data if isinstance(d, dict)], ""


def _num(number) -> str:
    n = int(number)
    if n < 1:
        raise ValueError("not a pull request number")
    return str(n)


def pr_view(root: Path, number) -> tuple[dict | None, str]:
    res = gh(root, "pr", "view", _num(number), "--json", PR_VIEW_FIELDS)
    d = _json(res)
    if not isinstance(d, dict):
        return None, res.summary
    out = _pr(d)
    commits = []
    for c in d.get("commits") or []:
        if not isinstance(c, dict):
            continue
        names = [_login(a) or str(a.get("name", "")) for a in c.get("authors") or [] if isinstance(a, dict)]
        commits.append({"sha": c.get("oid", ""), "subject": c.get("messageHeadline", ""), "author": ", ".join(names), "date": c.get("committedDate", "")})
    out.update({
        "body": d.get("body") or "",
        "mergeable": str(d.get("mergeable") or "").lower(),
        "merge_state": str(d.get("mergeStateStatus") or "").lower(),
        "merged_at": d.get("mergedAt") or "",
        "merged_by": _login(d.get("mergedBy")),
        "comments": [{"author": _login(c.get("author")), "body": c.get("body", ""), "created": c.get("createdAt", "")}
                     for c in d.get("comments") or [] if isinstance(c, dict)],
        "reviews": [{"author": _login(r.get("author")), "body": r.get("body", ""), "state": str(r.get("state", "")).lower(),
                     "created": r.get("submittedAt", "")} for r in d.get("reviews") or [] if isinstance(r, dict)],
        "commits": commits,
        "files": [{"path": f.get("path", ""), "added": f.get("additions", 0), "removed": f.get("deletions", 0)}
                  for f in d.get("files") or [] if isinstance(f, dict)],
        "review_requests": [_login(r) or str(r.get("name", "")) for r in d.get("reviewRequests") or [] if isinstance(r, dict)],
        "assignees": [_login(a) for a in d.get("assignees") or [] if isinstance(a, dict)],
        "cross_repo": bool(d.get("isCrossRepository")),
    })
    return out, ""


def pr_diff(root: Path, number) -> Result:
    return gh(root, "pr", "diff", _num(number), "--color", "never")


def pr_create(root: Path, title: str, body: str, base: str, head: str, draft: bool = False) -> Result:
    for b in (base, head):
        if b and not BRANCH_RE.match(b):
            return Result(False, "gh pr create", f"Not a branch name: {b!r}")
    args = ["pr", "create", "--title", title, "--body", body or ""]
    if base:
        args += ["--base", base]
    if head:
        args += ["--head", head]
    if draft:
        args.append("--draft")
    return gh(root, *args)


def pr_merge(root: Path, number, method: str = "merge", delete_branch: bool = False) -> Result:
    if method not in MERGE_METHODS:
        return Result(False, "gh pr merge", f"Unknown merge method {method!r}.")
    args = ["pr", "merge", _num(number), f"--{method}"]
    if delete_branch:
        args.append("--delete-branch")
    return gh(root, *args)


def pr_state(root: Path, number, action: str) -> Result:
    if action not in ("close", "reopen", "ready", "checkout"):
        return Result(False, "gh pr", f"Unknown action {action!r}.")
    return gh(root, "pr", action, _num(number))


def pr_comment(root: Path, number, body: str) -> Result:
    return gh(root, "pr", "comment", _num(number), "--body", body)


def pr_review(root: Path, number, event: str, body: str = "") -> Result:
    flag = REVIEW_EVENTS.get(event)
    if flag is None:
        return Result(False, "gh pr review", f"Unknown review type {event!r}.")
    args = ["pr", "review", _num(number), flag]
    if body or event != "approve":
        args += ["--body", body]
    return gh(root, *args)


def pr_edit(root: Path, number, title: str | None = None, body: str | None = None, base: str | None = None) -> Result:
    args = ["pr", "edit", _num(number)]
    if title is not None:
        args += ["--title", title]
    if body is not None:
        args += ["--body", body]
    if base:
        if not BRANCH_RE.match(base):
            return Result(False, "gh pr edit", f"Not a branch name: {base!r}")
        args += ["--base", base]
    return gh(root, *args)
