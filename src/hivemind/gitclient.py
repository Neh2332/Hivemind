from __future__ import annotations

import contextlib
import os
import re
import subprocess
import threading
from dataclasses import dataclass, field
from pathlib import Path

NETWORK_TIMEOUT = 180
LOCAL_TIMEOUT = 60
CONFLICT_CODES = {"DD", "AU", "UD", "UA", "DU", "AA", "UU"}
MAX_DIFF_LINES = 6000


class GitClientError(Exception):
    pass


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
class Change:
    path: str
    index: str
    work: str
    orig: str = ""

    @property
    def conflicted(self) -> bool:
        return (self.index + self.work) in CONFLICT_CODES

    @property
    def staged(self) -> bool:
        return not self.conflicted and self.index not in (" ", "?", "!")

    @property
    def unstaged(self) -> bool:
        return not self.conflicted and self.work != " "

    @property
    def untracked(self) -> bool:
        return self.index == "?"


@dataclass
class RepoStatus:
    is_repo: bool = False
    branch: str = ""
    detached: bool = False
    upstream: str = ""
    ahead: int = 0
    behind: int = 0
    no_commits: bool = False
    changes: list[Change] = field(default_factory=list)
    error: str = ""
    operation: str = ""

    @property
    def staged(self) -> list[Change]:
        return [c for c in self.changes if c.staged]

    @property
    def unstaged(self) -> list[Change]:
        return [c for c in self.changes if c.unstaged]

    @property
    def conflicts(self) -> list[Change]:
        return [c for c in self.changes if c.conflicted]


@dataclass
class Branch:
    name: str
    remote: bool
    current: bool
    upstream: str
    track: str
    date: str
    subject: str


@dataclass
class Commit:
    graph: str
    sha: str = ""
    author: str = ""
    date: str = ""
    refs: str = ""
    subject: str = ""


@dataclass
class Stash:
    ref: str
    subject: str


def available() -> bool:
    from hivemind.gitexclude import git_exe

    return git_exe() is not None


NETWORK_COMMANDS = ("fetch", "pull", "push", "clone", "ls-remote")


def _env(root: Path, network: bool = False) -> dict:
    from hivemind.gitexclude import ceiling_env

    env = ceiling_env(root)
    if network and not env.get("GIT_SSH_COMMAND"):
        env["GIT_SSH_COMMAND"] = "ssh -o BatchMode=yes"
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["GIT_OPTIONAL_LOCKS"] = "0"
    env.setdefault("GIT_EDITOR", "true")
    env["LC_ALL"] = env.get("LC_ALL", "C.UTF-8")
    return env


def git(root: Path, *args: str, timeout: int = LOCAL_TIMEOUT, stdin: str | None = None) -> Result:
    from hivemind.gitexclude import git_argv

    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        cmd = git_argv(root, *args)
        proc = subprocess.run(
            cmd, capture_output=True, text=True, encoding="utf-8", errors="replace",
            creationflags=flags, env=_env(root, bool(args) and args[0] in NETWORK_COMMANDS), timeout=timeout,
            **({"input": stdin} if stdin is not None else {"stdin": subprocess.DEVNULL}),
        )
    except subprocess.TimeoutExpired:
        return Result(False, "git " + " ".join(args), f"git {args[0]} timed out after {timeout} s.")
    except OSError as exc:
        return Result(False, "git " + " ".join(args), str(exc))
    out = (proc.stdout or "") + (("\n" + proc.stderr) if proc.stderr else "")
    return Result(proc.returncode == 0, "git " + " ".join(args), out.strip(), proc.stdout or "")


def is_repo(root: Path) -> bool:
    return available() and git(root, "rev-parse", "--is-inside-work-tree").ok


def head_branch(root: Path) -> str:
    gitdir = root / ".git"
    try:
        if gitdir.is_file():
            ref = gitdir.read_text(encoding="utf-8").strip()
            if ref.startswith("gitdir:"):
                gitdir = (root / ref.split(":", 1)[1].strip()).resolve()
        head = (gitdir / "HEAD").read_text(encoding="utf-8").strip()
    except OSError:
        return ""
    if head.startswith("ref: refs/heads/"):
        return head[len("ref: refs/heads/"):]
    return head[:7] + " (detached)" if head else ""


def _operation(root: Path) -> str:
    res = git(root, "rev-parse", "--git-dir")
    if not res.ok:
        return ""
    gitdir = Path(res.output.splitlines()[0])
    if not gitdir.is_absolute():
        gitdir = root / gitdir
    for name, label in (("MERGE_HEAD", "merge"), ("rebase-merge", "rebase"), ("rebase-apply", "rebase"),
                        ("CHERRY_PICK_HEAD", "cherry-pick"), ("REVERT_HEAD", "revert")):
        if (gitdir / name).exists():
            return label
    return ""


def status(root: Path) -> RepoStatus:
    if not available():
        return RepoStatus(error="git is not installed or not on PATH.")
    res = git(root, "status", "--porcelain=v1", "--branch", "-z", "--untracked-files=all")
    if not res.ok:
        if "not a git repository" in res.output.lower():
            from hivemind.gitexclude import enclosing_repo

            outer = enclosing_repo(root)
            if outer:
                return RepoStatus(error=f"This workspace has no git repository of its own. It sits inside the repository at {outer}, "
                                        "which Hivemind does not show here so the two are never mixed up. Initialize gives this workspace its own repository.")
            return RepoStatus(error="This folder is not a git repository.")
        return RepoStatus(error=res.output)
    st = RepoStatus(is_repo=True)
    parts = res.stdout.split("\0")
    i = 0
    while i < len(parts):
        entry = parts[i]
        i += 1
        if not entry:
            continue
        if entry.startswith("## "):
            _parse_branch(st, entry[3:])
            continue
        if len(entry) < 4:
            continue
        x, y, path = entry[0], entry[1], entry[3:]
        orig = ""
        if x in "RC" and i < len(parts):
            orig = parts[i]
            i += 1
        st.changes.append(Change(path, x, y, orig))
    st.operation = _operation(root)
    return st


def _parse_branch(st: RepoStatus, text: str) -> None:
    if text.startswith("No commits yet on "):
        st.no_commits = True
        st.branch = text[len("No commits yet on "):].split("...")[0]
        return
    if text.startswith("HEAD (no branch)"):
        st.detached = True
        st.branch = "detached HEAD"
        return
    track = ""
    if " [" in text and text.endswith("]"):
        text, track = text[:-1].split(" [", 1)
    if "..." in text:
        st.branch, st.upstream = text.split("...", 1)
    else:
        st.branch = text
    for piece in track.split(","):
        piece = piece.strip()
        if piece.startswith("ahead "):
            st.ahead = int(piece[6:] or 0)
        elif piece.startswith("behind "):
            st.behind = int(piece[7:] or 0)
        elif piece == "gone":
            st.upstream += " (gone)"


def _untracked_diff(root: Path, path: str) -> str:
    try:
        text = (root / path).read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        return str(exc)
    if "\0" in text[:4096]:
        return f"new binary file {path}"
    lines = text.splitlines()
    return f"new file {path}\n--- /dev/null\n+++ b/{path}\n@@ -0,0 +1,{len(lines)} @@\n" + "\n".join("+" + ln for ln in lines)


def clip(text: str) -> str:
    lines = text.splitlines()
    if len(lines) <= MAX_DIFF_LINES:
        return text
    return "\n".join(lines[:MAX_DIFF_LINES]) + f"\n\n... {len(lines) - MAX_DIFF_LINES} more lines not shown"


def file_diff(root: Path, change: Change, staged: bool) -> str:
    if change.untracked:
        return clip(_untracked_diff(root, change.path))
    args = ["diff", "--no-color", "--no-ext-diff"]
    if staged:
        args.append("--cached")
    paths = [change.path] + ([change.orig] if change.orig else [])
    res = git(root, *args, "--", *paths)
    return clip(res.output) or "(no textual changes)"


def stage(root: Path, paths: list[str]) -> Result:
    return git(root, "add", "-A", "--", *paths)


def stage_all(root: Path) -> Result:
    return git(root, "add", "-A")


def unstage(root: Path, paths: list[str]) -> Result:
    if not git(root, "rev-parse", "--verify", "HEAD").ok:
        return git(root, "rm", "--cached", "-r", "-q", "--", *paths)
    return git(root, "restore", "--staged", "--", *paths)


def unstage_all(root: Path) -> Result:
    if not git(root, "rev-parse", "--verify", "HEAD").ok:
        return git(root, "rm", "--cached", "-r", "-q", ".")
    return git(root, "reset", "-q")


def discard(root: Path, changes: list[Change]) -> Result:
    tracked = [c.path for c in changes if not c.untracked]
    untracked = [c.path for c in changes if c.untracked]
    outputs = []
    ok = True
    if tracked:
        res = git(root, "restore", "--worktree", "--", *tracked)
        ok = ok and res.ok
        outputs.append(res.output)
    if untracked:
        res = git(root, "clean", "-f", "-q", "--", *untracked)
        ok = ok and res.ok
        outputs.append(res.output)
    return Result(ok, "discard", "\n".join(o for o in outputs if o))


def commit(root: Path, message: str, amend: bool = False, all_changes: bool = False) -> Result:
    args = ["commit", "-F", "-"]
    if amend:
        args.append("--amend")
    if all_changes:
        args.append("-a")
    if amend and not message.strip():
        args = ["commit", "--amend", "--no-edit"] + (["-a"] if all_changes else [])
        return git(root, *args)
    return git(root, *args, stdin=message)


def last_message(root: Path) -> str:
    res = git(root, "log", "-1", "--format=%B")
    return res.output.strip() if res.ok else ""


def undo_last_commit(root: Path) -> Result:
    return git(root, "reset", "--soft", "HEAD~1")


def fetch(root: Path, prune: bool = True) -> Result:
    return git(root, "fetch", "--all", *(["--prune"] if prune else []), timeout=NETWORK_TIMEOUT)


def pull(root: Path, rebase: bool = False, no_rebase: bool = False) -> Result:
    flag = ["--rebase"] if rebase else (["--no-rebase", "--no-edit"] if no_rebase else [])
    return git(root, "pull", *flag, timeout=NETWORK_TIMEOUT)


def push(root: Path, force: bool = False, branch: str = "", remote: str = "") -> Result:
    st = status(root)
    args = ["push"]
    if force:
        args.append("--force-with-lease")
    if not st.upstream and st.branch and not st.detached:
        target = remote or first_remote(root)
        if not target:
            return Result(False, "git push", "This repository has no remote. Add one first (Remotes).")
        args += ["-u", target, branch or st.branch]
    return git(root, *args, timeout=NETWORK_TIMEOUT)


def sync(root: Path) -> Result:
    st = status(root)
    if not st.upstream:
        return push(root)
    first = pull(root)
    if not first.ok:
        return first
    second = git(root, "push", timeout=NETWORK_TIMEOUT)
    return Result(second.ok, "git pull && git push", (first.output + "\n" + second.output).strip())


def push_tags(root: Path) -> Result:
    return git(root, "push", "--tags", timeout=NETWORK_TIMEOUT)


def remotes(root: Path) -> list[tuple[str, str]]:
    res = git(root, "remote", "-v")
    out: dict[str, str] = {}
    for line in res.output.splitlines():
        bits = line.split()
        if len(bits) >= 2 and bits[0] not in out:
            out[bits[0]] = bits[1]
    return list(out.items())


def first_remote(root: Path) -> str:
    names = [n for n, _ in remotes(root)]
    if "origin" in names:
        return "origin"
    return names[0] if names else ""


def add_remote(root: Path, name: str, url: str) -> Result:
    return git(root, "remote", "add", name, url)


def remove_remote(root: Path, name: str) -> Result:
    return git(root, "remote", "remove", name)


def branches(root: Path) -> list[Branch]:
    fmt = "%(HEAD)%00%(refname)%00%(refname:short)%00%(upstream:short)%00%(upstream:track)%00%(committerdate:relative)%00%(subject)"
    res = git(root, "for-each-ref", "--sort=-committerdate", f"--format={fmt}", "refs/heads", "refs/remotes")
    out = []
    for line in res.output.splitlines():
        bits = line.split("\0")
        if len(bits) < 7 or bits[1].endswith("/HEAD"):
            continue
        out.append(Branch(bits[2], bits[1].startswith("refs/remotes/"), bits[0] == "*", bits[3], bits[4], bits[5], bits[6]))
    out.sort(key=lambda b: (b.remote, not b.current))
    return out


def checkout(root: Path, branch: Branch | str) -> Result:
    if isinstance(branch, Branch) and branch.remote:
        local = branch.name.split("/", 1)[1] if "/" in branch.name else branch.name
        if git(root, "rev-parse", "--verify", f"refs/heads/{local}").ok:
            return git(root, "switch", local)
        return git(root, "switch", "--track", branch.name)
    name = branch.name if isinstance(branch, Branch) else branch
    return git(root, "switch", name)


def checkout_commit(root: Path, sha: str) -> Result:
    return git(root, "switch", "--detach", sha)


def create_branch(root: Path, name: str, start: str = "", switch: bool = True) -> Result:
    if switch:
        return git(root, "switch", "-c", name, *([start] if start else []))
    return git(root, "branch", name, *([start] if start else []))


def rename_branch(root: Path, old: str, new: str) -> Result:
    return git(root, "branch", "-m", old, new)


def delete_branch(root: Path, branch: Branch, force: bool = False) -> Result:
    if branch.remote:
        remote, _, name = branch.name.partition("/")
        return git(root, "push", remote, "--delete", name, timeout=NETWORK_TIMEOUT)
    return git(root, "branch", "-D" if force else "-d", branch.name)


def merge(root: Path, ref: str) -> Result:
    return git(root, "merge", "--no-edit", ref)


def rebase(root: Path, ref: str) -> Result:
    return git(root, "rebase", ref)


def abort(root: Path, operation: str) -> Result:
    if operation in ("merge", "rebase", "cherry-pick", "revert"):
        return git(root, operation, "--abort")
    return Result(False, "abort", "Nothing to abort.")


def continue_op(root: Path, operation: str) -> Result:
    if operation == "merge":
        return git(root, "commit", "--no-edit")
    if operation in ("rebase", "cherry-pick", "revert"):
        return git(root, operation, "--continue")
    return Result(False, "continue", "Nothing to continue.")


def log(root: Path, limit: int = 300, all_branches: bool = True) -> list[Commit]:
    fmt = "%x00%h%x00%an%x00%ar%x00%D%x00%s"
    args = ["log", "--graph", "--date-order", f"-n{limit}", f"--format={fmt}", "--color=never"]
    if all_branches:
        args.append("--all")
    res = git(root, *args)
    if not res.ok:
        return []
    out = []
    for line in res.output.splitlines():
        if "\0" in line:
            bits = line.split("\0")
            bits += [""] * (6 - len(bits))
            out.append(Commit(bits[0], bits[1], bits[2], bits[3], bits[4], bits[5]))
        else:
            out.append(Commit(line))
    return out


def show_commit(root: Path, sha: str) -> str:
    res = git(root, "show", "--stat", "--patch", "--no-color", "--format=commit %H%nAuthor: %an <%ae>%nDate:   %ad%n%n%B", sha)
    return clip(res.output)


def cherry_pick(root: Path, sha: str) -> Result:
    return git(root, "cherry-pick", sha)


def revert(root: Path, sha: str) -> Result:
    return git(root, "revert", "--no-edit", sha)


def reset_to(root: Path, sha: str, mode: str = "mixed") -> Result:
    return git(root, "reset", f"--{mode}", sha)


def tags(root: Path) -> list[str]:
    res = git(root, "tag", "--sort=-creatordate")
    return [t for t in res.output.splitlines() if t.strip()] if res.ok else []


def create_tag(root: Path, name: str, sha: str = "", message: str = "") -> Result:
    if message:
        return git(root, "tag", "-a", name, "-m", message, *([sha] if sha else []))
    return git(root, "tag", name, *([sha] if sha else []))


def delete_tag(root: Path, name: str) -> Result:
    return git(root, "tag", "-d", name)


def stashes(root: Path) -> list[Stash]:
    res = git(root, "stash", "list", "--format=%gd%x00%s")
    out = []
    for line in res.output.splitlines():
        if "\0" in line:
            ref, subject = line.split("\0", 1)
            out.append(Stash(ref, subject))
    return out


def stash_push(root: Path, message: str = "", include_untracked: bool = True, staged_only: bool = False) -> Result:
    args = ["stash", "push"]
    if include_untracked and not staged_only:
        args.append("--include-untracked")
    if staged_only:
        args.append("--staged")
    if message:
        args += ["-m", message]
    return git(root, *args)


def stash_apply(root: Path, ref: str, pop: bool = False) -> Result:
    return git(root, "stash", "pop" if pop else "apply", ref)


def stash_drop(root: Path, ref: str) -> Result:
    return git(root, "stash", "drop", ref)


def show_stash(root: Path, ref: str) -> str:
    res = git(root, "stash", "show", "-p", "--include-untracked", "--no-color", ref)
    if not res.ok:
        res = git(root, "stash", "show", "-p", "--no-color", ref)
    return clip(res.output)


def init(root: Path) -> Result:
    res = git(root, "init")
    if res.ok:
        from hivemind import gitexclude

        gitexclude.ensure(root)
    return res


def valid_ref_name(root: Path, name: str) -> bool:
    if not name or name.startswith("-") or any(c.isspace() for c in name):
        return False
    return git(root, "check-ref-format", "--branch", name).ok


REF_RE = re.compile(r"^(?!-)(?!.*\.\.)[A-Za-z0-9._/@{}^~+-]{1,250}$")
SHA_RE = re.compile(r"^[0-9a-fA-F]{4,64}$")


def ref_ok(ref: str) -> bool:
    return bool(REF_RE.match(ref or "")) and "@{" not in (ref or "").replace("@{u}", "").replace("@{upstream}", "")


@dataclass
class CommitInfo:
    sha: str
    short: str
    author: str
    email: str
    date: str
    relative: str
    refs: str
    subject: str
    body: str
    parents: list[str] = field(default_factory=list)


@dataclass
class FileChange:
    path: str
    added: int
    removed: int
    binary: bool = False


def _numstat(text: str) -> list[FileChange]:
    out = []
    for line in text.splitlines():
        parts = line.split("\t")
        if len(parts) < 3:
            continue
        path = parts[-1]
        if " => " in path:
            path = re.sub(r"\{[^{}]* => ([^{}]*)\}", r"\1", path)
            path = path.split(" => ")[-1]
        binary = parts[0] == "-"
        out.append(FileChange(path.replace("//", "/"), int(parts[0]) if parts[0].isdigit() else 0, int(parts[1]) if parts[1].isdigit() else 0, binary))
    return out


_LOG_FMT = "%H%x00%h%x00%an%x00%ae%x00%aI%x00%ar%x00%D%x00%s%x00%P%x1e"


def _parse_log(text: str) -> list[CommitInfo]:
    out = []
    for rec in text.split("\x1e"):
        bits = rec.strip("\n").split("\0")
        if len(bits) < 9:
            continue
        out.append(CommitInfo(bits[0], bits[1], bits[2], bits[3], bits[4], bits[5], bits[6], bits[7], "", bits[8].split()))
    return out


def log_ref(root: Path, ref: str = "", limit: int = 200, path: str = "", skip: int = 0) -> list[CommitInfo]:
    if ref and not ref_ok(ref):
        return []
    args = ["log", f"-n{max(1, min(limit, 2000))}", f"--skip={max(0, skip)}", f"--format={_LOG_FMT}", "--no-color"]
    args.append(ref or "HEAD")
    if path:
        args += ["--", path]
    res = git(root, *args)
    return _parse_log(res.stdout) if res.ok else []


def commit_info(root: Path, sha: str) -> CommitInfo | None:
    if not SHA_RE.match(sha or "") and not ref_ok(sha):
        return None
    res = git(root, "show", "-s", f"--format={_LOG_FMT}%B", sha)
    if not res.ok:
        return None
    head, _, body = res.stdout.partition("\x1e")
    found = _parse_log(head + "\x1e")
    if not found:
        return None
    info = found[0]
    info.body = body.strip()
    return info


def commit_files(root: Path, sha: str) -> list[FileChange]:
    info = commit_info(root, sha)
    if info is None:
        return []
    if info.parents:
        res = git(root, "diff", "--numstat", "-M", info.parents[0], info.sha)
    else:
        res = git(root, "show", "--numstat", "-M", "--format=", info.sha)
    return _numstat(res.stdout) if res.ok else []


def commit_file_diff(root: Path, sha: str, path: str) -> str:
    info = commit_info(root, sha)
    if info is None:
        return ""
    if info.parents:
        res = git(root, "diff", "--no-color", "-M", info.parents[0], info.sha, "--", path)
    else:
        res = git(root, "show", "--no-color", "--format=", info.sha, "--", path)
    return clip(res.output if not res.ok else res.stdout)


def compare(root: Path, base: str, head: str) -> dict:
    if not (ref_ok(base) and ref_ok(head)):
        return {"error": "Not a branch or commit name.", "files": [], "commits": [], "ahead": 0, "behind": 0}
    counts = git(root, "rev-list", "--left-right", "--count", f"{base}...{head}")
    behind, ahead = 0, 0
    if counts.ok and counts.stdout.split():
        behind, ahead = (int(x) for x in counts.stdout.split()[:2])
    elif not counts.ok:
        return {"error": counts.summary, "files": [], "commits": [], "ahead": 0, "behind": 0}
    files = git(root, "diff", "--numstat", "-M", f"{base}...{head}")
    commits = git(root, "log", "-n500", f"--format={_LOG_FMT}", f"{base}..{head}")
    return {
        "error": "",
        "ahead": ahead,
        "behind": behind,
        "files": [vars(f) for f in _numstat(files.stdout)] if files.ok else [],
        "commits": [vars(c) for c in _parse_log(commits.stdout)] if commits.ok else [],
    }


def compare_file_diff(root: Path, base: str, head: str, path: str) -> str:
    if not (ref_ok(base) and ref_ok(head)):
        return ""
    res = git(root, "diff", "--no-color", "-M", f"{base}...{head}", "--", path)
    return clip(res.stdout if res.ok else res.output)


def head_sha(root: Path) -> str:
    res = git(root, "rev-parse", "HEAD")
    return res.stdout.strip() if res.ok else ""


BUSY_TEXT = "Another push, pull or fetch is still running in this workspace. Wait for it to finish."
NO_REMOTE_TEXT = "This repository has no remote. Add one first (Stashes, tags and remotes)."
DETACHED_TEXT = "You're not on a branch. Create a branch first, then push."
UNBORN_TEXT = "There are no commits yet. Make the first commit, then push."
BRANCH_NAME_RE = re.compile(r"^(?!-)(?!.*\.\.)[A-Za-z0-9._/+-]{1,250}$")
_REJECTED_RE = re.compile(r"\[rejected\]|\(fetch first\)|\(non-fast-forward\)|Updates were rejected")
_TRACK_RE = re.compile(r"(ahead|behind) (\d+)")
SYNC_LOG_LIMIT = 50


class Busy(GitClientError):
    pass


_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


@contextlib.contextmanager
def network_lock(root: Path):
    key = os.path.normcase(os.path.realpath(root))
    with _locks_guard:
        lock = _locks.setdefault(key, threading.Lock())
    if not lock.acquire(blocking=False):
        raise Busy(BUSY_TEXT)
    try:
        yield
    finally:
        lock.release()


def branch_exists(root: Path, branch: str) -> bool:
    return git(root, "show-ref", "--verify", "--quiet", f"refs/heads/{branch}").ok


def rev_sha(root: Path, ref: str) -> str:
    res = git(root, "rev-parse", "-q", "--verify", ref)
    return res.stdout.strip() if res.ok else ""


def rev_short(root: Path, ref: str = "HEAD") -> str:
    res = git(root, "rev-parse", "--short", ref)
    return res.stdout.strip() if res.ok else ""


def tracked_dirty(root: Path) -> bool:
    res = git(root, "status", "--porcelain", "-uno")
    return res.ok and bool(res.stdout.strip())


def push_rejected(output: str) -> bool:
    return bool(_REJECTED_RE.search(output or ""))


def _sync_default() -> dict:
    return {
        "available": False, "is_repo": False, "branch": "", "detached": False, "head": "", "no_commits": False,
        "upstream": "", "upstream_gone": False, "upstream_branch": "", "remote": "", "remotes": [],
        "push_remote": "", "push_ref": "", "push_blocked": "",
        "ahead": 0, "behind": 0, "outgoing": [], "incoming": [], "fetched": "", "error": "",
    }


def _fetched_at(gitdir: Path) -> str:
    from datetime import UTC, datetime

    try:
        mtime = (gitdir / "FETCH_HEAD").stat().st_mtime
    except OSError:
        return ""
    return datetime.fromtimestamp(mtime, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _log_range(root: Path, *revs: str) -> list[dict]:
    res = git(root, "log", f"-n{SYNC_LOG_LIMIT}", f"--format={_LOG_FMT}", "--no-color", *revs)
    return [vars(c) for c in _parse_log(res.stdout)] if res.ok else []


def _push_target(s: dict, up_remote: str, up_ref: str, push_remote: str, push_default: str) -> None:
    remotes = s["remotes"]
    if not remotes:
        return
    b = s["branch"]
    first = "origin" if "origin" in remotes else remotes[0]
    if s["upstream"] and not s["upstream_gone"]:
        safe = (
            up_remote in remotes
            and up_ref == f"refs/heads/{b}"
            and push_default != "nothing"
            and (not push_remote or push_remote in remotes)
        )
        if not safe:
            s["push_blocked"] = f"{b} tracks {s['upstream']}, which has a different name. Push it from a terminal."
            return
        s["push_remote"] = push_remote or up_remote
    elif s["upstream_gone"] and up_remote in remotes:
        s["push_remote"] = up_remote
    else:
        s["push_remote"] = push_remote if push_remote in remotes else first
    s["push_ref"] = b


def sync_state(root: Path, branch: str = "") -> dict:
    if branch and not BRANCH_NAME_RE.match(branch):
        raise ValueError(f"Not a branch name: {branch!r}")
    s = _sync_default()
    if not available():
        return s
    s["available"] = True
    gd = git(root, "rev-parse", "--absolute-git-dir")
    if not gd.ok:
        s["error"] = gd.output
        return s
    s["is_repo"] = True
    s["fetched"] = _fetched_at(Path(gd.stdout.strip()))
    rem = git(root, "remote")
    remotes = [ln.strip() for ln in rem.stdout.splitlines() if ln.strip()] if rem.ok else []
    s["remotes"] = remotes
    first = "origin" if "origin" in remotes else (remotes[0] if remotes else "")
    if branch:
        if not branch_exists(root, branch):
            raise LookupError(f"No branch {branch}.")
    else:
        sym = git(root, "symbolic-ref", "-q", "--short", "HEAD")
        branch = sym.stdout.strip() if sym.ok else ""
        if not branch:
            s["detached"] = True
            s["head"] = rev_short(root)
            s["remote"] = first
            return s
    s["branch"] = branch
    ref = f"refs/heads/{branch}"
    fmt = "%(refname)%00%(upstream)%00%(upstream:short)%00%(upstream:track)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(push:remotename)%00%(objectname:short)"
    res = git(root, "for-each-ref", f"--format={fmt}", ref)
    fields = next((ln.split("\0") for ln in res.stdout.splitlines() if ln.startswith(ref + "\0")), None)
    if fields is None or len(fields) < 8:
        s["no_commits"] = True
        s["remote"] = first
        return s
    upstream, short, track, up_remote, up_ref, push_remote, s["head"] = (f.strip() for f in fields[1:8])
    s["upstream"] = short if upstream else ""
    s["upstream_gone"] = bool(upstream) and "gone" in track
    s["upstream_branch"] = up_ref[len("refs/heads/"):] if up_ref.startswith("refs/heads/") else up_ref
    s["remote"] = up_remote if up_remote in remotes else (push_remote if push_remote in remotes else first)
    if upstream and not s["upstream_gone"]:
        counts = {k: int(v) for k, v in _TRACK_RE.findall(track)}
        s["ahead"], s["behind"] = counts.get("ahead", 0), counts.get("behind", 0)
        if s["ahead"]:
            s["outgoing"] = _log_range(root, f"{upstream}..{ref}")
        if s["behind"]:
            s["incoming"] = _log_range(root, f"{ref}..{upstream}")
    else:
        scope = ["--not", f"--remotes={s['remote']}"] if s["remote"] else []
        cnt = git(root, "rev-list", "--count", ref, *scope)
        s["ahead"] = int(cnt.stdout.strip() or 0) if cnt.ok else 0
        if s["ahead"]:
            s["outgoing"] = _log_range(root, ref, *scope)
    pd = git(root, "config", "--get", "push.default")
    _push_target(s, up_remote, up_ref, push_remote, pd.stdout.strip().lower() if pd.ok else "")
    return s


def push_branch(root: Path, branch: str) -> Result:
    try:
        s = sync_state(root, branch)
    except (ValueError, LookupError):
        return Result(False, "git push", f"Hivemind can't push {branch!r}. Push it from a terminal.")
    if not s["is_repo"]:
        return Result(False, "git push", s["error"] or "This folder is not a git repository.")
    if s["detached"]:
        return Result(False, "git push", DETACHED_TEXT)
    if s["no_commits"]:
        return Result(False, "git push", UNBORN_TEXT)
    if s["push_blocked"]:
        return Result(False, "git push", s["push_blocked"])
    if not s["push_remote"]:
        return Result(False, "git push", NO_REMOTE_TEXT)
    b = s["branch"]
    published = bool(s["upstream"]) and not s["upstream_gone"]
    return git(root, "push", *([] if published else ["-u"]), s["push_remote"], f"refs/heads/{b}:refs/heads/{b}", timeout=NETWORK_TIMEOUT)
