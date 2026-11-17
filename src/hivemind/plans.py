from __future__ import annotations

import json
import os
import re
import threading
import time
from dataclasses import dataclass, replace
from pathlib import Path

from hivemind import transcripts
from hivemind.paths import claude_home

NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,150}$")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,150}$")
AGENT_RE = re.compile(r"^-agent-[A-Za-z0-9]+$")
SOURCES = ("task", "claude")
MAX_PLAN_BYTES = 1_048_576
TITLE_BYTES = 8192
TAIL_BYTES = 524_288
MAX_SESSIONS = 200
SCAN_BUDGET_S = 2.0
MAX_FOLDER_ENTRIES = 5000
MAX_ROWS = 2000
MAX_CACHE = 5000
MAX_TITLE = 200
MARKER_RE = re.compile(rb'"slug"\s*:\s*"')
HEADING_RE = re.compile(r"^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$")
FENCE_RE = re.compile(r"^ {0,3}```")
CTRL_RE = re.compile(r"[\x00-\x1f\x7f]")

_lock = threading.Lock()
_slugs: dict[str, tuple[int, int, str | None, str | None]] = {}
_titles: dict[tuple[str, int, int], str | None] = {}


@dataclass(frozen=True)
class PlanFile:
    source: str
    name: str
    path: Path
    folder: Path
    modified: float
    size: int
    mtime_ns: int
    agent: bool


@dataclass
class Index:
    files: list[PlanFile]
    truncated: bool
    folders: list[Path]
    partial: bool


def clear_caches() -> None:
    with _lock:
        _slugs.clear()
        _titles.clear()


def _norm(path) -> str:
    try:
        return os.path.normcase(os.path.realpath(path))
    except (OSError, ValueError):
        return ""


def _inside(child: str, root: str) -> bool:
    if not child or not root:
        return False
    base = root.rstrip(os.sep)
    return child == root or child.startswith(base + os.sep)


def _setting(root: Path) -> str | None:
    root = Path(root)
    for f in (root / ".claude" / "settings.local.json", root / ".claude" / "settings.json", claude_home() / "settings.json"):
        try:
            data = json.loads(f.read_text(encoding="utf-8-sig"))
        except Exception:
            continue
        value = data.get("plansDirectory") if isinstance(data, dict) else None
        if isinstance(value, str):
            return value
    return None


def plans_directory(root: Path) -> Path | None:
    value = _setting(root)
    if value is None or (os.name != "nt" and "\\" in value):
        return None
    root = Path(root)
    try:
        folder = (root / value).resolve()
    except (OSError, ValueError):
        return None
    return folder if _inside(_norm(folder), _norm(root)) else None


def claude_folders(root: Path) -> list[Path]:
    root = Path(root)
    found = plans_directory(root)
    candidates = [] if found is None or _norm(found) == _norm(root / ".hivemind" / "plans") else [found]
    candidates.append(claude_home() / "plans")
    out: list[Path] = []
    seen: set[str] = set()
    for folder in candidates:
        key = _norm(folder)
        if key not in seen:
            seen.add(key)
            out.append(folder)
    return out


def _read_slug(path: Path, size: int) -> tuple[str | None, str | None]:
    start = max(0, size - TAIL_BYTES)
    with open(path, "rb") as fh:
        fh.seek(start)
        data = fh.read(TAIL_BYTES)
    if start > 0:
        cut = data.find(b"\n")
        data = data[cut + 1:] if cut >= 0 else b""
    if not MARKER_RE.search(data):
        return None, None
    for line in reversed(data.split(b"\n")):
        if not MARKER_RE.search(line):
            continue
        try:
            obj = json.loads(line)
        except Exception:
            continue
        if not isinstance(obj, dict):
            continue
        slug = obj.get("slug")
        if isinstance(slug, str) and SLUG_RE.fullmatch(slug):
            cwd = obj.get("cwd")
            return slug, cwd if isinstance(cwd, str) else None
    return None, None


def _cached(path: Path) -> tuple[str | None, str | None] | None:
    try:
        st = os.stat(path)
    except OSError:
        return None
    with _lock:
        hit = _slugs.get(str(path))
    if hit is not None and (hit[2] is not None or hit[:2] == (st.st_size, st.st_mtime_ns)):
        return hit[2], hit[3]
    return None


def session_slug(path: Path) -> tuple[str | None, str | None]:
    hit = _cached(path)
    if hit is not None:
        return hit
    try:
        st = os.stat(path)
        slug, cwd = _read_slug(path, st.st_size)
    except OSError:
        return None, None
    with _lock:
        if len(_slugs) >= MAX_CACHE:
            _slugs.clear()
        _slugs[str(path)] = (st.st_size, st.st_mtime_ns, slug, cwd)
    return slug, cwd


def workspace_slugs(root: Path, budget_s: float = SCAN_BUDGET_S, clock=time.monotonic) -> tuple[set[str], bool]:
    try:
        files = transcripts.list_session_files(Path(root))[:MAX_SESSIONS]
    except OSError:
        return set(), False
    root_key = _norm(root)
    deadline = clock() + budget_s
    slugs: set[str] = set()
    partial = False
    for f in files:
        if clock() <= deadline:
            slug, cwd = session_slug(f)
        else:
            hit = _cached(f)
            if hit is None:
                partial = True
                continue
            slug, cwd = hit
        if slug and (cwd is None or _inside(_norm(cwd), root_key)):
            slugs.add(slug)
    return slugs, partial


def _scan(folder: Path, source: str) -> list[PlanFile]:
    out: list[PlanFile] = []
    try:
        with os.scandir(folder) as entries:
            for i, entry in enumerate(entries):
                if i >= MAX_FOLDER_ENTRIES:
                    break
                name = entry.name
                if not name.lower().endswith(".md") or not NAME_RE.fullmatch(name[:-3]):
                    continue
                try:
                    if entry.is_symlink() or not entry.is_file(follow_symlinks=False):
                        continue
                    st = entry.stat(follow_symlinks=False)
                except OSError:
                    continue
                out.append(PlanFile(source, name[:-3], Path(entry.path), folder, st.st_mtime, st.st_size, st.st_mtime_ns, False))
    except OSError:
        pass
    return out


def _agent_of(name: str, slugs: set[str]) -> bool:
    cut = name.rfind("-agent-")
    return cut > 0 and name[:cut] in slugs and bool(AGENT_RE.fullmatch(name[cut:]))


def index(root: Path, budget_s: float = SCAN_BUDGET_S, clock=time.monotonic) -> Index:
    root = Path(root)
    files = _scan(root / ".hivemind" / "plans", "task")
    folders = claude_folders(root)
    candidates = [pf for folder in folders for pf in _scan(folder, "claude")]
    slugs, partial = workspace_slugs(root, budget_s, clock) if candidates else (set(), False)
    best: dict[str, PlanFile] = {}
    for pf in candidates:
        if pf.name not in slugs:
            if not _agent_of(pf.name, slugs):
                continue
            pf = replace(pf, agent=True)
        old = best.get(pf.name)
        if old is None or pf.modified > old.modified:
            best[pf.name] = pf
    files.extend(best.values())
    files.sort(key=lambda p: (-p.modified, p.name))
    truncated = len(files) > MAX_ROWS
    return Index(files=files[:MAX_ROWS], truncated=truncated, folders=folders, partial=partial)


def find(root: Path, source: str, name: str) -> PlanFile | None:
    if source not in SOURCES or not isinstance(name, str) or not NAME_RE.fullmatch(name):
        return None
    files = _scan(Path(root) / ".hivemind" / "plans", "task") if source == "task" else index(root).files
    for pf in files:
        if pf.source == source and pf.name == name:
            try:
                ok = pf.path.is_file() and _inside(_norm(pf.path.resolve()), _norm(pf.folder.resolve()))
            except (OSError, ValueError):
                ok = False
            return pf if ok else None
    return None


def _heading(text: str) -> str | None:
    fence = False
    for line in text.split("\n"):
        if FENCE_RE.match(line):
            fence = not fence
            continue
        if fence:
            continue
        m = HEADING_RE.match(line)
        if m:
            title = CTRL_RE.sub("", m.group(1)).strip()[:MAX_TITLE]
            if title:
                return title
    return None


def title_of(pf: PlanFile) -> str | None:
    key = (str(pf.path), pf.mtime_ns, pf.size)
    with _lock:
        if key in _titles:
            return _titles[key]
    try:
        with open(pf.path, "rb") as fh:
            raw = fh.read(TITLE_BYTES)
    except OSError:
        return None
    title = _heading(raw.decode("utf-8", errors="replace").lstrip("\ufeff"))
    with _lock:
        if len(_titles) >= MAX_CACHE:
            _titles.clear()
        _titles[key] = title
    return title


def read_plan(pf: PlanFile) -> tuple[str, bool]:
    with open(pf.path, "rb") as fh:
        raw = fh.read(MAX_PLAN_BYTES + 1)
    truncated = len(raw) > MAX_PLAN_BYTES
    if truncated:
        raw = raw[:MAX_PLAN_BYTES]
        cut = raw.rfind(b"\n")
        if cut >= 0:
            raw = raw[:cut]
    text = raw.decode("utf-8", errors="replace")
    return (text[1:] if text.startswith("\ufeff") else text), truncated


class DisplayBases:
    def __init__(self, root: Path):
        self.root = os.path.realpath(root)
        self._home: str | None = None
        self._parents: dict[str, str] = {}

    @property
    def home(self) -> str:
        if self._home is None:
            self._home = os.path.realpath(Path.home())
        return self._home

    def real(self, path) -> str:
        path = os.fspath(path)
        if os.path.islink(path):
            return os.path.realpath(path)
        parent, name = os.path.split(path)
        resolved = self._parents.get(parent)
        if resolved is None:
            resolved = self._parents[parent] = os.path.realpath(parent)
        return os.path.join(resolved, name)


def _relative(p: str, base: str) -> str | None:
    b = base.rstrip(os.sep)
    pn, bn = os.path.normcase(p), os.path.normcase(b)
    if pn == bn:
        return ""
    if pn.startswith(bn + os.sep):
        return p[len(b) + 1:].replace(os.sep, "/")
    return None


def display_path(root: Path, path: Path, bases: DisplayBases | None = None) -> str:
    try:
        bases = bases or DisplayBases(Path(root))
        real = bases.real(path)
        rel = _relative(real, bases.root)
        if rel is not None:
            return rel or "."
        rel = _relative(real, bases.home)
        if rel is not None:
            return f"~/{rel}" if rel else "~"
    except (OSError, ValueError, RuntimeError):
        pass
    return Path(path).as_posix()
