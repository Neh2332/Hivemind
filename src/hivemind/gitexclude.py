from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

START = "# hivemind:start (written by Hivemind, local to this clone, never committed)"
END = "# hivemind:end"
BASE_PATTERNS = ["/.hivemind/", "/CLAUDE.local.md", "/.claude/settings.local.json", "/.serena/", "/.beads/", "/_bmad/", "/_bmad-output/",
                 "/.claude/skills/bmad-*/"]


def ceiling_env(root: Path, base: dict | None = None) -> dict:
    env = dict(os.environ if base is None else base)
    try:
        parent = Path(root).resolve().parent
    except OSError:
        parent = Path(root).parent
    env["GIT_CEILING_DIRECTORIES"] = str(parent)
    return env


SAFE_GIT_CONFIG = [
    "-c", "core.fsmonitor=false", "-c", "core.pager=cat", "-c", "diff.external=", "-c", "protocol.ext.allow=never",
    "-c", "uploadpack.packObjectsHook=", "-c", "core.alternateRefsCommand=",
]
DIFF_COMMANDS = {"diff", "show", "log", "format-patch", "blame"}


def git_exe() -> str | None:
    from hivemind.paths import safe_which

    return safe_which("git")


_FILTER_CACHE: dict[str, tuple[tuple, list[str]]] = {}


def _config_stamp(root: Path) -> tuple:
    out = []
    for rel in (".git/config", ".git/info/attributes", ".gitattributes", ".git/config.worktree"):
        try:
            out.append((rel, (Path(root) / rel).stat().st_mtime_ns))
        except OSError:
            out.append((rel, 0))
    return tuple(out)


def local_filter_overrides(root: Path) -> list[str]:
    exe = git_exe()
    if exe is None or not (Path(root) / ".git").exists():
        return []
    key = str(root)
    stamp = _config_stamp(root)
    cached = _FILTER_CACHE.get(key)
    if cached and cached[0] == stamp:
        return cached[1]
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    names: set[str] = set()
    try:
        proc = subprocess.run([exe, *SAFE_GIT_CONFIG, "-C", str(root), "config", "--local", "--includes", "--name-only", "--get-regexp",
                               r"^(filter|merge|diff)\..+\.(clean|smudge|process|driver|textconv|command)$"],
                              capture_output=True, text=True, encoding="utf-8", errors="replace", creationflags=flags, timeout=10,
                              env=ceiling_env(root))
        for line in proc.stdout.splitlines():
            parts = line.strip().split(".")
            if len(parts) >= 3:
                names.add((parts[0], ".".join(parts[1:-1])))
    except (OSError, subprocess.TimeoutExpired):
        pass
    out: list[str] = []
    for kind, name in sorted(names):
        if kind == "filter":
            out += ["-c", f"filter.{name}.clean=", "-c", f"filter.{name}.smudge=", "-c", f"filter.{name}.process=",
                    "-c", f"filter.{name}.required=false"]
        elif kind == "merge":
            out += ["-c", f"merge.{name}.driver="]
        else:
            out += ["-c", f"diff.{name}.textconv=", "-c", f"diff.{name}.command="]
    _FILTER_CACHE[key] = (stamp, out)
    return out


def git_argv(root: Path, *args: str) -> list[str]:
    exe = git_exe()
    if exe is None:
        raise FileNotFoundError("git was not found on PATH")
    rest = list(args)
    if rest and rest[0] in DIFF_COMMANDS:
        rest = [rest[0], "--no-ext-diff", "--no-textconv", *rest[1:]] if rest[0] != "blame" else [rest[0], "--no-textconv", *rest[1:]]
    return [exe, *SAFE_GIT_CONFIG, *local_filter_overrides(root), "-C", str(root), *rest]


def enclosing_repo(root: Path) -> str:
    if git_exe() is None or (Path(root) / ".git").exists():
        return ""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        proc = subprocess.run(git_argv(root, "rev-parse", "--show-toplevel"), capture_output=True, text=True,
                              encoding="utf-8", errors="replace", creationflags=flags, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return proc.stdout.strip() if proc.returncode == 0 else ""


def _git(root: Path, *args: str) -> subprocess.CompletedProcess | None:
    if git_exe() is None:
        return None
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        return subprocess.run(git_argv(root, *args), capture_output=True, text=True, encoding="utf-8",
                              errors="replace", creationflags=flags, timeout=20, env=ceiling_env(root))
    except (OSError, subprocess.TimeoutExpired):
        return None


def exclude_file(root: Path) -> Path | None:
    proc = _git(root, "rev-parse", "--git-path", "info/exclude")
    if proc is None or proc.returncode != 0 or not proc.stdout.strip():
        return None
    p = Path(proc.stdout.strip())
    return p if p.is_absolute() else (root / p)


def patterns(root: Path) -> list[str]:
    out = list(BASE_PATTERNS)
    try:
        record = json.loads((root / ".hivemind" / "generated.json").read_text(encoding="utf-8"))
        files = record.get("files", [])
    except Exception:
        files = []
    out += [f"/.claude/agents/{name}" for name in sorted(files)]
    return out


def block(root: Path) -> str:
    return "\n".join([START, *patterns(root), END]) + "\n"


def strip_block(text: str) -> str:
    if START.split(" (")[0] not in text or END not in text:
        return text
    before, _, rest = text.partition(START.split(" (")[0])
    _, _, after = rest.partition(END)
    before = before.rstrip("\n")
    after = after.lstrip("\n")
    joined = before + ("\n" if before else "") + after
    return joined


def ensure(root: Path) -> bool:
    path = exclude_file(root)
    if path is None:
        return False
    try:
        existing = path.read_text(encoding="utf-8") if path.exists() else ""
    except OSError:
        return False
    rest = strip_block(existing)
    new = rest.rstrip("\n") + ("\n" if rest.strip() else "") + block(root)
    if new == existing:
        return False
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(new, encoding="utf-8", newline="\n")
    except OSError:
        return False
    return True
