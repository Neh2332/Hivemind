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


def gh(root: Path | None, *args: str, timeout: int = TIMEOUT, stdin: str | None = None) -> Result:
    exe = gh_exe()
    label = "gh " + " ".join(args)
    if not exe:
        return Result(False, label, "The GitHub CLI (gh) is not installed. Install it from https://cli.github.com and run `gh auth login`.")
    argv = [exe, *args]
    if exe.lower().endswith(".py"):
        import sys

        argv = [sys.executable, exe, *args]
    feed = {"stdin": subprocess.DEVNULL} if stdin is None else {"input": stdin.encode("utf-8")}
    try:
        proc = subprocess.run(argv, capture_output=True, env=_env(), cwd=str(root) if root else None, timeout=timeout,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), **feed)
    except subprocess.TimeoutExpired:
        return Result(False, label, f"gh {args[0]} timed out after {timeout} s.")
    except OSError as exc:
        return Result(False, label, str(exc))
    stdout = (proc.stdout or b"").decode("utf-8", errors="replace")
    stderr = (proc.stderr or b"").decode("utf-8", errors="replace")
    out = stdout + (("\n" + stderr) if stderr else "")
    return Result(proc.returncode == 0, label, out.strip(), stdout)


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
                  "additions,deletions,changedFiles,labels,statusCheckRollup,isCrossRepository,headRepositoryOwner")
PR_VIEW_FIELDS = (PR_LIST_FIELDS + ",body,comments,reviews,commits,files,mergeable,mergeStateStatus,closed,mergedAt,mergedBy,"
                  "reviewRequests,assignees,headRefOid")
BRANCH_RE = re.compile(r"^(?!-)(?!.*\.\.)[A-Za-z0-9._/+-]{1,250}$")
MERGE_METHODS = ("merge", "squash", "rebase")
REVIEW_EVENTS = {"approve": "--approve", "request_changes": "--request-changes", "comment": "--comment"}
PR_STATES = ("open", "closed", "merged", "all")
CHECK_FIELDS = "name,state,bucket,link,workflow,description"
META_FIELDS = "labels,assignableUsers,mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed,deleteBranchOnMerge,viewerDefaultMergeMethod"
REVIEWER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}(/[A-Za-z0-9._-]{1,100})?\Z")
HEAD_SHA_RE = re.compile(r"^[0-9a-f]{40}\Z")
DIFF_HEADER_RE = re.compile(r'^diff --git (?:"a/.*?"|a/.+?) (?:"b/(.*)"|b/(.+))$')
C_ESCAPES = {"a": 7, "b": 8, "t": 9, "n": 10, "v": 11, "f": 12, "r": 13, '"': 34, "\\": 92}
OCTAL_RE = re.compile(r"[0-7]{3}")
EXPLAIN_RULES = (
    (("rate limit",), "GitHub's rate limit was reached. Try again in a few minutes."),
    (("error connecting to", "could not resolve host", "timed out", "connection refused", "tls handshake", "no such host"),
     "Couldn't reach GitHub. Check your internet connection and try again."),
    (("gh auth login", "not logged in", "http 401"), "gh isn't signed in to GitHub. Link GitHub again from the GitHub view."),
    (("no git remotes", "none of the git remotes"), "This workspace has no GitHub remote."),
    (("set-default",), "gh doesn't know which repository to use. Ask Claude to run gh repo set-default in this folder."),
)


def label_ok(name: str) -> bool:
    return 1 <= len(name) <= 50 and "," not in name and not any(ord(c) < 32 or ord(c) == 127 for c in name)


def explain(res: Result) -> str:
    text = (res.output or res.summary).strip()[-4000:]
    low = text.lower()
    for needles, sentence in EXPLAIN_RULES:
        if any(n in low for n in needles):
            return f"{sentence}\n\n{text}"
    return text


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
        "cross_repo": bool(d.get("isCrossRepository")),
        "head_owner": _login(d.get("headRepositoryOwner")),
    }


def pr_list(root: Path, state: str = "open", limit: int = 50, head: str = "") -> tuple[list[dict], str]:
    if state not in PR_STATES:
        state = "open"
    args = ["pr", "list", "--state", state, "--limit", str(max(1, min(200, limit))), "--json", PR_LIST_FIELDS]
    if head:
        if not BRANCH_RE.match(head):
            return [], f"Not a branch name: {head!r}"
        args += ["--head", head]
    res = gh(root, *args)
    data = _json(res)
    if not isinstance(data, list):
        return [], explain(res)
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
        return None, explain(res)
    out = _pr(d)
    sha = str(d.get("headRefOid") or "")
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
        "head_sha": sha if HEAD_SHA_RE.match(sha) else "",
    })
    return out, ""


def pr_diff(root: Path, number) -> Result:
    return gh(root, "pr", "diff", _num(number), "--color", "never")


def pr_create(root: Path, title: str, body: str, base: str, head: str, draft: bool = False,
              reviewers=(), labels=()) -> Result:
    for b in (base, head):
        if b and not BRANCH_RE.match(b):
            return Result(False, "gh pr create", f"Not a branch name: {b!r}")
    args = ["pr", "create", "--title", title, "--body-file", "-"]
    if base:
        args += ["--base", base]
    if head:
        args += ["--head", head]
    if draft:
        args.append("--draft")
    for r in reviewers:
        args += ["--reviewer", r]
    for lb in labels:
        args += ["--label", lb]
    return gh(root, *args, stdin=body or "")


def pr_merge(root: Path, number, method: str = "merge", delete_branch: bool = False, match_head: str = "") -> Result:
    if method not in MERGE_METHODS:
        return Result(False, "gh pr merge", f"Unknown merge method {method!r}.")
    if match_head and not HEAD_SHA_RE.match(match_head):
        return Result(False, "gh pr merge", "Not a commit id.")
    args = ["pr", "merge", _num(number), f"--{method}"]
    if delete_branch:
        args.append("--delete-branch")
    if match_head:
        args += ["--match-head-commit", match_head]
    return gh(root, *args)


def pr_state(root: Path, number, action: str) -> Result:
    if action not in ("close", "reopen", "ready", "draft", "checkout"):
        return Result(False, "gh pr", f"Unknown action {action!r}.")
    if action == "draft":
        return gh(root, "pr", "ready", _num(number), "--undo")
    return gh(root, "pr", action, _num(number))


def pr_comment(root: Path, number, body: str) -> Result:
    return gh(root, "pr", "comment", _num(number), "--body-file", "-", stdin=body)


def pr_review(root: Path, number, event: str, body: str = "") -> Result:
    flag = REVIEW_EVENTS.get(event)
    if flag is None:
        return Result(False, "gh pr review", f"Unknown review type {event!r}.")
    args = ["pr", "review", _num(number), flag]
    if body or event != "approve":
        return gh(root, *args, "--body-file", "-", stdin=body)
    return gh(root, *args)


def pr_edit(root: Path, number, title: str | None = None, body: str | None = None, base: str | None = None,
            add_reviewers=(), remove_reviewers=(), add_labels=(), remove_labels=()) -> Result:
    args = ["pr", "edit", _num(number)]
    if title is not None:
        args += ["--title", title]
    if body is not None:
        args += ["--body-file", "-"]
    if base:
        if not BRANCH_RE.match(base):
            return Result(False, "gh pr edit", f"Not a branch name: {base!r}")
        args += ["--base", base]
    for flag, values in (("--add-reviewer", add_reviewers), ("--remove-reviewer", remove_reviewers),
                         ("--add-label", add_labels), ("--remove-label", remove_labels)):
        for v in values:
            args += [flag, v]
    return gh(root, *args, stdin=body)


def pr_checks(root: Path, number) -> tuple[list[dict], str]:
    res = gh(root, "pr", "checks", _num(number), "--json", CHECK_FIELDS)
    try:
        data = json.loads(res.stdout or "null")
    except ValueError:
        data = None
    if isinstance(data, list):
        keys = CHECK_FIELDS.split(",")
        return [{k: str(d.get(k) or "") for k in keys} for d in data if isinstance(d, dict)], ""
    if "no checks reported" in res.output.lower():
        return [], ""
    return [], explain(res)


def repo_meta(root: Path) -> dict:
    res = gh(root, "repo", "view", "--json", META_FIELDS)
    data = _json(res)
    if not isinstance(data, dict):
        return {"labels": [], "assignable": [], "merge_methods": ["squash", "merge", "rebase"], "default_method": "squash",
                "delete_branch_on_merge": True, "error": explain(res)}
    allowed = {"merge": data.get("mergeCommitAllowed"), "squash": data.get("squashMergeAllowed"), "rebase": data.get("rebaseMergeAllowed")}
    methods = [m for m in ("squash", "merge", "rebase") if allowed[m]]
    default = str(data.get("viewerDefaultMergeMethod") or "").lower()
    return {
        "labels": [{"name": str(lb.get("name", "")), "color": str(lb.get("color") or ""), "description": str(lb.get("description") or "")}
                   for lb in data.get("labels") or [] if isinstance(lb, dict)],
        "assignable": [_login(u) for u in data.get("assignableUsers") or [] if _login(u)],
        "merge_methods": methods,
        "default_method": default if default in methods else (methods[0] if methods else "squash"),
        "delete_branch_on_merge": bool(data.get("deleteBranchOnMerge")),
        "error": "",
    }


def _section_stats(lines: list[str]) -> tuple[int, int, bool]:
    first = next((i for i, ln in enumerate(lines) if ln.startswith("@@")), None)
    if first is None:
        return 0, 0, any(ln.startswith("Binary files") for ln in lines)
    body = lines[first:]
    return sum(ln.startswith("+") for ln in body), sum(ln.startswith("-") for ln in body), False


def unquote_path(quoted: str) -> str:
    out = bytearray()
    i = 0
    while i < len(quoted):
        ch = quoted[i]
        octal = OCTAL_RE.match(quoted, i + 1) if ch == "\\" else None
        if octal:
            out.append(int(octal.group(), 8) & 255)
            i += 4
        elif ch == "\\" and quoted[i + 1:i + 2] in C_ESCAPES:
            out.append(C_ESCAPES[quoted[i + 1]])
            i += 2
        else:
            out += ch.encode("utf-8")
            i += 1
    return out.decode("utf-8", errors="replace")


def diff_path(match: re.Match) -> str:
    return unquote_path(match.group(1)) if match.group(1) is not None else match.group(2)


def split_diff(text: str, file_lines: int = 2000, max_files: int = 300, max_lines: int = 60000) -> tuple[str, list[dict], int]:
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    marks = [(i, diff_path(m)) for i, ln in enumerate(lines) if (m := DIFF_HEADER_RE.match(ln.rstrip("\r")))]
    shown_lines: list[str] = []
    files: list[dict] = []
    open_budget = True
    for n, (start, path) in enumerate(marks):
        section = lines[start:marks[n + 1][0] if n + 1 < len(marks) else len(lines)]
        added, removed, binary = _section_stats(section)
        sent = section
        if len(section) > file_lines:
            sent = section[:file_lines] + [f"... {len(section) - file_lines} more lines not shown"]
        open_budget = open_budget and len(files) < max_files and len(shown_lines) + len(sent) <= max_lines
        if open_budget:
            shown_lines += sent
        files.append({"path": path, "added": added, "removed": removed, "binary": binary, "shown": open_budget})
    return ("\n".join(shown_lines) + "\n" if shown_lines else ""), files, len(marks)
