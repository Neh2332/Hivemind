from __future__ import annotations

import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

READ_ONLY = {
    "diff", "log", "show", "status", "rev-parse", "branch", "for-each-ref", "ls-files",
    "merge-base", "symbolic-ref", "worktree", "config", "init", "rev-list",
}


class GitError(Exception):
    pass


def git_available() -> bool:
    from hivemind.gitexclude import git_exe

    return git_exe() is not None


def run(root: Path, *args: str, check: bool = True) -> subprocess.CompletedProcess:
    flags = 0
    if hasattr(subprocess, "CREATE_NO_WINDOW"):
        flags = subprocess.CREATE_NO_WINDOW
    from hivemind.gitexclude import ceiling_env, git_argv

    try:
        cmd = git_argv(root, *args)
    except FileNotFoundError as e:
        raise GitError(str(e))

    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", creationflags=flags, env=ceiling_env(root))
    if check and proc.returncode != 0:
        raise GitError(proc.stderr.strip() or proc.stdout.strip() or f"git {' '.join(args)} failed")
    return proc


def is_repo(root: Path) -> bool:
    if not git_available():
        return False
    return run(root, "rev-parse", "--is-inside-work-tree", check=False).returncode == 0


def has_commits(root: Path) -> bool:
    return run(root, "rev-parse", "--verify", "HEAD", check=False).returncode == 0


def current_branch(root: Path) -> str:
    proc = run(root, "symbolic-ref", "--short", "HEAD", check=False)
    return proc.stdout.strip()


def base_branch(root: Path) -> str:
    if not is_repo(root):
        return "main"
    for name in ("main", "master"):
        if run(root, "rev-parse", "--verify", f"refs/heads/{name}", check=False).returncode == 0:
            return name
    return current_branch(root) or "main"


def branch_exists(root: Path, branch: str) -> bool:
    return bool(branch) and run(root, "rev-parse", "--verify", f"refs/heads/{branch}", check=False).returncode == 0


def is_clean(root: Path) -> bool:
    out = run(root, "status", "--porcelain", "--untracked-files=no").stdout
    return not out.strip()


@dataclass
class FileStat:
    path: str
    added: int
    removed: int


@dataclass
class DiffInfo:
    files: list[FileStat] = field(default_factory=list)
    error: str = ""


def diff_stat(root: Path, base: str, branch: str) -> DiffInfo:
    if not branch_exists(root, branch):
        return DiffInfo(error=f"branch {branch} does not exist")
    proc = run(root, "diff", "--numstat", f"{base}...{branch}", check=False)
    if proc.returncode != 0:
        return DiffInfo(error=proc.stderr.strip())
    files = []
    for line in proc.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) >= 3:
            a = int(parts[0]) if parts[0].isdigit() else 0
            r = int(parts[1]) if parts[1].isdigit() else 0
            files.append(FileStat(parts[2], a, r))
    return DiffInfo(files=files)


def diff_file(root: Path, base: str, branch: str, path: str) -> str:
    proc = run(root, "diff", f"{base}...{branch}", "--", path, check=False)
    return proc.stdout if proc.returncode == 0 else proc.stderr


@dataclass
class MergeResult:
    ok: bool
    message: str
    conflicts: list[str] = field(default_factory=list)


def merge_task(root: Path, branch: str, base: str, verdict: str, override: bool = False) -> MergeResult:
    if not branch_exists(root, branch):
        return MergeResult(False, f"Branch {branch} does not exist.")
    if verdict != "PASS" and not override:
        return MergeResult(False, "Review verdict is not PASS.")
    cur = current_branch(root)
    if cur != base:
        return MergeResult(False, f"The main checkout is on '{cur or 'detached HEAD'}', not '{base}'. Switch it to {base} yourself, then approve again.")
    if not is_clean(root):
        return MergeResult(False, "The working tree has uncommitted changes. Commit or stash them, then approve again.")
    proc = run(root, "merge", "--no-ff", "--no-edit", branch, check=False)
    if proc.returncode == 0:
        return MergeResult(True, f"Merged {branch} into {base}.")
    conflicts = run(root, "diff", "--name-only", "--diff-filter=U", check=False).stdout.split()
    run(root, "merge", "--abort", check=False)
    return MergeResult(False, "Merge conflicts. The merge was aborted; nothing changed.", conflicts)


def worktree_path(root: Path, task_id: int) -> Path:
    return root / ".hivemind" / "wt" / str(task_id)


def add_worktree(root: Path, task_id: int, branch: str, base: str) -> Path:
    path = worktree_path(root, task_id)
    if path.exists():
        return path
    if not has_commits(root):
        raise GitError("The repository has no commits yet. Make an initial commit first.")
    path.parent.mkdir(parents=True, exist_ok=True)
    if branch_exists(root, branch):
        run(root, "worktree", "add", str(path), branch)
    else:
        run(root, "worktree", "add", "-b", branch, str(path), base)
    return path


def remove_worktree(root: Path, task_id: int) -> None:
    path = worktree_path(root, task_id)
    if path.exists():
        run(root, "worktree", "remove", "--force", str(path), check=False)
    run(root, "worktree", "prune", check=False)


def list_branches(root: Path, prefix: str = "hivemind/") -> list[str]:
    out = run(root, "for-each-ref", "--format=%(refname:short)", f"refs/heads/{prefix}", check=False).stdout
    return [b for b in out.split() if b]


def safe_branch(name: str) -> bool:
    return bool(re.match(r"^hivemind/[\w.-]+$", name))


def working_diff_stat(root: Path) -> DiffInfo:
    if not is_repo(root):
        return DiffInfo(error="This folder is not a git repository, so there is no diff to show.")
    args = ["diff", "--numstat", "HEAD"] if has_commits(root) else ["diff", "--numstat", "--cached"]
    proc = run(root, *args, check=False)
    files = []
    for line in proc.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) >= 3:
            files.append(FileStat(parts[2], int(parts[0]) if parts[0].isdigit() else 0, int(parts[1]) if parts[1].isdigit() else 0))
    untracked = run(root, "ls-files", "--others", "--exclude-standard", check=False).stdout.splitlines()
    for path in untracked:
        if path.startswith((".hivemind/", ".claude/")):
            continue
        try:
            count = len((root / path).read_text(encoding="utf-8", errors="replace").splitlines())
        except OSError:
            count = 0
        files.append(FileStat(path, count, 0))
    return DiffInfo(files=files)


def working_diff_file(root: Path, path: str) -> str:
    tracked = run(root, "ls-files", "--error-unmatch", "--", path, check=False).returncode == 0
    if tracked:
        args = ["diff", "HEAD", "--", path] if has_commits(root) else ["diff", "--cached", "--", path]
        return run(root, *args, check=False).stdout
    try:
        text = (root / path).read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        return str(exc)
    lines = text.splitlines()
    return f"new file {path}\n--- /dev/null\n+++ b/{path}\n@@ -0,0 +1,{len(lines)} @@\n" + "\n".join("+" + ln for ln in lines)
