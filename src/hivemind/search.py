from __future__ import annotations

import json
import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path

SKIP_DIRS = {".git", ".hivemind", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next", "target", ".mypy_cache",
             ".pytest_cache", ".ruff_cache", ".tox", ".idea", ".vscode", "coverage"}
MAX_FILE = 2_000_000
PER_FILE = 50
LIMIT = 500
MAX_PATHS = 50_000


@dataclass
class Hit:
    path: str
    line: int
    col: int
    text: str


def rg_exe() -> str | None:
    from hivemind.paths import safe_which

    return safe_which("rg")


def search(root: Path, pattern: str, regex: bool = False, case: bool = False, limit: int = LIMIT) -> tuple[list[Hit], str, bool]:
    if not pattern:
        return [], "", False
    if regex:
        try:
            re.compile(pattern)
        except re.error as exc:
            raise ValueError(f"not a valid regular expression: {exc}") from exc
    exe = rg_exe()
    if exe:
        hits, truncated = _rg(exe, root, pattern, regex, case, limit)
        if hits is not None:
            return hits, "ripgrep", truncated
    hits, truncated = _python(root, pattern, regex, case, limit)
    return hits, "built-in search", truncated


def _rg(exe: str, root: Path, pattern: str, regex: bool, case: bool, limit: int) -> tuple[list[Hit] | None, bool]:
    argv = [exe, "--json", "--max-count", str(PER_FILE), "--max-columns", "400", "--max-filesize", "2M", "--hidden",
            "--no-config"]
    for d in sorted(SKIP_DIRS):
        argv += ["--glob", f"!{d}/"]
    if not regex:
        argv.append("--fixed-strings")
    argv.append("--case-sensitive" if case else "--smart-case")
    argv += ["--", pattern, "."]
    try:
        proc = subprocess.Popen(argv, cwd=str(root), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except OSError:
        return None, False
    hits: list[Hit] = []
    truncated = False
    try:
        for raw in proc.stdout:
            try:
                obj = json.loads(raw)
            except ValueError:
                continue
            if obj.get("type") != "match":
                continue
            data = obj["data"]
            path = (data.get("path") or {}).get("text", "")
            text = (data.get("lines") or {}).get("text", "")
            subs = data.get("submatches") or [{}]
            hits.append(Hit(path.removeprefix("./").removeprefix(".\\").replace("\\", "/"), int(data.get("line_number") or 0),
                            int(subs[0].get("start", 0)) + 1, text.rstrip("\r\n")[:400]))
            if len(hits) >= limit:
                truncated = True
                break
    finally:
        proc.kill()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
    return hits, truncated


def _python(root: Path, pattern: str, regex: bool, case: bool, limit: int) -> tuple[list[Hit], bool]:
    smart_case = not case and pattern == pattern.lower()
    flags = re.IGNORECASE if smart_case else 0
    rx = re.compile(pattern if regex else re.escape(pattern), flags)
    hits: list[Hit] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for name in sorted(filenames):
            p = Path(dirpath) / name
            try:
                if p.stat().st_size > MAX_FILE:
                    continue
                data = p.read_bytes()
            except OSError:
                continue
            if b"\0" in data[:8000]:
                continue
            text = data.decode("utf-8", errors="replace")
            found = 0
            for i, line in enumerate(text.splitlines(), start=1):
                m = rx.search(line)
                if m:
                    hits.append(Hit(p.relative_to(root).as_posix(), i, m.start() + 1, line[:400]))
                    found += 1
                    if len(hits) >= limit:
                        return hits, True
                    if found >= PER_FILE:
                        break
    return hits, False


def read_file(root: Path, rel: str, limit: int = MAX_FILE) -> tuple[str, str]:
    p = (root / rel).resolve()
    try:
        p.relative_to(root.resolve())
    except ValueError:
        return "", "That file is outside the workspace."
    try:
        size = p.stat().st_size
        with open(p, "rb") as fh:
            data = fh.read(limit)
    except OSError as exc:
        return "", str(exc)
    if b"\0" in data[:8000]:
        return "", f"Binary file ({size:,} bytes)."
    note = f"Showing the first {limit:,} of {size:,} bytes." if size > limit else ""
    return data.decode("utf-8", errors="replace"), note


def _rg_files(exe: str, root: Path, cap: int) -> list[str] | None:
    from hivemind import filekinds

    argv = [exe, "--files", "--hidden", "--no-config"]
    for d in sorted(SKIP_DIRS):
        argv += ["--glob", f"!{d}/"]
    argv.append(".")
    try:
        proc = subprocess.Popen(argv, cwd=str(root), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except OSError:
        return None
    paths: list[str] = []
    try:
        for raw in proc.stdout:
            rel = raw.decode("utf-8", errors="replace").rstrip("\r\n").removeprefix("./").removeprefix(".\\").replace("\\", "/")
            if rel and not filekinds.blocked(rel):
                paths.append(rel)
                if len(paths) > cap:
                    break
    finally:
        proc.kill()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
    return paths


def _inside(real_root: str, path: str) -> bool:
    try:
        common = os.path.commonpath([real_root, os.path.realpath(path)])
    except ValueError:
        return False
    return os.path.normcase(common) == os.path.normcase(real_root)


def _walk_files(root: Path, cap: int) -> list[str]:
    from hivemind import filekinds

    paths: list[str] = []
    real_root = os.path.realpath(root)
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and _inside(real_root, os.path.join(dirpath, d)))
        base = Path(dirpath).relative_to(root)
        for name in sorted(filenames):
            rel = (base / name).as_posix()
            if not filekinds.blocked(rel):
                paths.append(rel)
                if len(paths) > cap:
                    return paths
    return paths


def _subsequence(needle: str, hay: str) -> bool:
    it = iter(hay)
    return all(ch in it for ch in needle)


def find_files(root: Path, q: str, limit: int = 50) -> tuple[list[str], bool]:
    needle = q.strip().lower()
    if not needle:
        return [], False
    exe = rg_exe()
    paths = _rg_files(exe, root, MAX_PATHS) if exe else None
    if paths is None:
        paths = _walk_files(root, MAX_PATHS)
    truncated = len(paths) > MAX_PATHS
    ranked = []
    for rel in paths[:MAX_PATHS]:
        low = rel.lower()
        name = low.rsplit("/", 1)[-1]
        if needle in name:
            tier = 0
        elif needle in low:
            tier = 1
        elif _subsequence(needle, low):
            tier = 2
        else:
            continue
        ranked.append((tier, len(rel), name, rel))
    ranked.sort()
    return [r[3] for r in ranked[:limit]], truncated
