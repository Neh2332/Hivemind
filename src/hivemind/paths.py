from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path

WS_DIR = ".hivemind"


def global_home() -> Path:
    override = os.environ.get("HIVEMIND_HOME")
    if override:
        return Path(override).expanduser()
    return Path.home() / ".hivemind"


def default_workspaces_root() -> Path:
    override = os.environ.get("HIVEMIND_WORKSPACES_ROOT")
    if override:
        return Path(override).expanduser()
    return Path.home() / "Hivemind"


def claude_home() -> Path:
    override = os.environ.get("CLAUDE_CONFIG_DIR")
    if override:
        return Path(override).expanduser()
    return Path.home() / ".claude"


ACCOUNT_NAME_RE = re.compile(r"^[a-z][a-z0-9-]{0,23}\Z")
ACCOUNT_RESERVED = frozenset({"default", "mem"})
ACCOUNT_DIR_RE = re.compile(r"^\.claude-[a-z][a-z0-9-]{0,23}\Z")
ACCOUNTS_MAX_BYTES = 64 * 1024
ACCOUNTS_MAX_ENTRIES = 20


def accounts_file() -> Path:
    return global_home() / "accounts.json"


def accounts_root() -> Path:
    override = os.environ.get("HIVEMIND_ACCOUNTS_ROOT")
    if override:
        return Path(override).expanduser()
    return Path.home()


def _account_dir_ok(d) -> bool:
    if not isinstance(d, str) or not d or d != os.path.normpath(d) or not os.path.isabs(d):
        return False
    if d.startswith(("\\\\", "//")):
        return False
    if os.name == "nt":
        drive = os.path.splitdrive(d)[0]
        if len(drive) != 2 or not drive[0].isalpha() or drive[1] != ":":
            return False
    elif not d.startswith("/"):
        return False
    base = os.path.basename(d)
    if not ACCOUNT_DIR_RE.match(base) or base == ".claude-mem":
        return False
    home = os.path.normcase(os.path.normpath(str(global_home())))
    folder = os.path.normcase(d)
    return folder != home and not home.startswith(folder + os.sep)


def account_entries() -> list[tuple[str, str]]:
    path = accounts_file()
    try:
        if path.stat().st_size > ACCOUNTS_MAX_BYTES:
            return []
        data = json.loads(path.read_bytes().decode("utf-8-sig"))
        raw = data["accounts"][:ACCOUNTS_MAX_ENTRIES]
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        return []
    out: list[tuple[str, str]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        name, d = item.get("name"), item.get("dir")
        if not isinstance(name, str) or not ACCOUNT_NAME_RE.match(name) or name in ACCOUNT_RESERVED or not _account_dir_ok(d):
            continue
        if any(name == n or os.path.normcase(d) == os.path.normcase(e) for n, e in out):
            continue
        out.append((name, d))
    return out


def account_dirs() -> list[str]:
    return [d for _, d in account_entries()]


def harden_exe_search() -> None:
    if os.name == "nt":
        os.environ["NoDefaultCurrentDirectoryInExePath"] = "1"


def safe_which(name: str) -> str | None:
    import shutil

    harden_exe_search()
    found = shutil.which(name)
    if not found or not os.path.isabs(found):
        return None
    folder = os.path.normcase(os.path.dirname(os.path.abspath(found)))
    try:
        cwd = os.path.normcase(os.path.abspath(os.getcwd()))
    except OSError:
        cwd = ""
    path_dirs = {os.path.normcase(os.path.abspath(d)) for d in os.environ.get("PATH", "").split(os.pathsep) if d.strip()}
    if folder == cwd and folder not in path_dirs:
        return None
    return os.path.abspath(found)


def comspec() -> str:
    system_root = os.environ.get("SystemRoot") or os.environ.get("windir") or r"C:\Windows"
    return os.path.join(system_root, "System32", "cmd.exe")


def find_workspace_root(start: Path | None = None) -> Path | None:
    current = (start or Path.cwd()).resolve()
    for candidate in [current, *current.parents]:
        if (candidate / WS_DIR / "team.yaml").is_file():
            return candidate
    return None


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug or "item"


def encode_project_dir(path: Path) -> str:
    return re.sub(r"[^A-Za-z0-9]", "-", str(path))


@dataclass(frozen=True)
class WorkspacePaths:
    root: Path

    @property
    def hm(self) -> Path:
        return self.root / WS_DIR

    @property
    def team(self) -> Path:
        return self.hm / "team.yaml"

    @property
    def events(self) -> Path:
        return self.hm / "events.jsonl"

    @property
    def archive(self) -> Path:
        return self.hm / "archive"

    @property
    def tasks(self) -> Path:
        return self.hm / "tasks"

    @property
    def plans(self) -> Path:
        return self.hm / "plans"

    @property
    def channels(self) -> Path:
        return self.hm / "channels"

    @property
    def memory(self) -> Path:
        return self.hm / "memory"

    @property
    def memory_log(self) -> Path:
        return self.memory / "log"

    @property
    def memory_archive(self) -> Path:
        return self.memory / "archive"

    @property
    def research(self) -> Path:
        return self.hm / "research"

    @property
    def refs(self) -> Path:
        return self.hm / "refs"

    @property
    def worktrees(self) -> Path:
        return self.hm / "wt"

    @property
    def watch(self) -> Path:
        return self.hm / "watch"

    @property
    def compactions(self) -> Path:
        return self.hm / "compactions"

    @property
    def quarantine(self) -> Path:
        return self.hm / "quarantine"

    @property
    def state(self) -> Path:
        return self.hm / "state.json"

    @property
    def session(self) -> Path:
        return self.hm / "session.json"

    @property
    def layout(self) -> Path:
        return self.hm / "layout.yaml"

    @property
    def index_db(self) -> Path:
        return self.hm / "index.db"

    @property
    def security_log(self) -> Path:
        return self.hm / "security.jsonl"

    @property
    def generated(self) -> Path:
        return self.hm / "generated.json"

    @property
    def agents_dir(self) -> Path:
        return self.root / ".claude" / "agents"

    @property
    def claude_settings(self) -> Path:
        return self.root / ".claude" / "settings.json"

    @property
    def claude_settings_local(self) -> Path:
        return self.root / ".claude" / "settings.local.json"

    @property
    def claude_md(self) -> Path:
        return self.root / "CLAUDE.md"

    @property
    def claude_local_md(self) -> Path:
        return self.root / "CLAUDE.local.md"
