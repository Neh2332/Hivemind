from __future__ import annotations

import json
import os
import re
import shutil
import stat
import time
from dataclasses import dataclass
from pathlib import Path

from hivemind import atomicio, paths, uiprefs
from hivemind.statusline import WINDOW_FIELDS, WINDOWS, _num, _numbers
from hivemind.store.files import write_text

DEFAULT = "default"
RESERVED = paths.ACCOUNT_RESERVED
NAME_RE = paths.ACCOUNT_NAME_RE
SHARED = ("projects", "plans", "plugins", "skills", "agents", "commands", "file-history")
COPIED = ("settings.json", "CLAUDE.md")
BASE_ENV = "HIVEMIND_CLAUDE_BASE"
LOCK_WAIT_S = 3.0
EMAIL_MAX_FILE = 32 * 1024 * 1024
EMAIL_MAX_LEN = 254
CTRL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]")
CLAUDE_MD_BAD_RE = re.compile(r"[#\\]|[^\S ]")
DEFAULT_LOCKED = "The default account can't be renamed or removed."
FULL = f"Hivemind keeps at most {paths.ACCOUNTS_MAX_ENTRIES} accounts. Remove one first."
_email_cache: dict[tuple, str] = {}


class AccountError(Exception):
    pass


@dataclass(frozen=True)
class Account:
    name: str
    dir: Path | None = None

    @property
    def default(self) -> bool:
        return self.dir is None

    @property
    def home(self) -> Path:
        return default_home() if self.dir is None else self.dir

    def env_dir(self) -> str:
        return "" if self.dir is None else str(self.dir)


def default_env_dir() -> str | None:
    if BASE_ENV in os.environ:
        return os.environ[BASE_ENV] or None
    return os.environ.get("CLAUDE_CONFIG_DIR") or None


def default_home() -> Path:
    base = default_env_dir()
    return Path(base).expanduser() if base else Path.home() / ".claude"


def apply_env(env: dict, config_dir: str) -> dict:
    out = dict(env)
    if config_dir:
        out[BASE_ENV] = env[BASE_ENV] if BASE_ENV in env else env.get("CLAUDE_CONFIG_DIR", "")
        out["CLAUDE_CONFIG_DIR"] = config_dir
    elif BASE_ENV in env:
        base = out.pop(BASE_ENV)
        if base:
            out["CLAUDE_CONFIG_DIR"] = base
        else:
            out.pop("CLAUDE_CONFIG_DIR", None)
    return out


def normalize_process_env() -> None:
    want = apply_env(dict(os.environ), "")
    if want.get("CLAUDE_CONFIG_DIR") == "":
        del want["CLAUDE_CONFIG_DIR"]
    for name in [k for k in os.environ if k not in want]:
        del os.environ[name]
    for name, value in want.items():
        if os.environ.get(name) != value:
            os.environ[name] = value


def load() -> list[Account]:
    return [Account(DEFAULT), *(Account(n, Path(d)) for n, d in paths.account_entries())]


def get(name: str) -> Account | None:
    return next((a for a in load() if a.name == name), None)


def active() -> Account:
    name = uiprefs.ui_prefs().get("claude_account")
    return (get(name) if isinstance(name, str) else None) or Account(DEFAULT)


def use(name: str) -> Account:
    acc = get(name)
    if acc is None:
        raise AccountError(f"There is no account named {name}.")
    uiprefs.save_ui_prefs(claude_account=name)
    if uiprefs.ui_prefs().get("claude_account") != name:
        raise AccountError("Hivemind couldn't save the active account. Try again.")
    return acc


def _lock() -> Path:
    return paths.global_home() / "accounts.lock"


def _entries(data: dict) -> list:
    entries = data.get("accounts")
    return entries if isinstance(entries, list) else []


def _norm(p) -> str:
    text = str(p)
    if text.startswith("\\\\?\\"):
        text = text[4:]
    return os.path.normcase(os.path.normpath(text))


def _same(a, b) -> bool:
    return os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))


def _is_link(p) -> bool:
    try:
        st = os.lstat(p)
    except OSError:
        return False
    if stat.S_ISLNK(st.st_mode):
        return True
    return os.name == "nt" and getattr(st, "st_reparse_tag", 0) == stat.IO_REPARSE_TAG_MOUNT_POINT


def _link(target: Path, link: Path) -> None:
    if os.name == "nt":
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
    else:
        os.symlink(target, link, target_is_directory=True)


def _unlink(p) -> None:
    if not _is_link(p):
        return
    if os.name == "nt":
        os.rmdir(p)
    else:
        os.unlink(p)


def _points_home(p, s: str) -> bool:
    if not _is_link(p):
        return False
    target = default_home() / s
    if _same(p, target):
        return True
    try:
        return _norm(os.readlink(p)) == _norm(target)
    except OSError:
        return False


def _claude_md_line(home: Path) -> str | None:
    path = home / "CLAUDE.md"
    try:
        text = "~/" + path.relative_to(Path.home()).as_posix()
    except ValueError:
        text = path.as_posix()
    if CLAUDE_MD_BAD_RE.search(text):
        return None
    return "@" + text.replace(" ", "\\ ")


def _copy_settings(src: Path, dst: Path) -> None:
    try:
        data = json.loads(src.read_text(encoding="utf-8-sig"))
    except ValueError:
        shutil.copy2(src, dst)
        return
    env = data.get("env") if isinstance(data, dict) else None
    if isinstance(env, dict) and "CLAUDE_CONFIG_DIR" in env:
        del env["CLAUDE_CONFIG_DIR"]
        if not env:
            del data["env"]
    write_text(dst, json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def setup(acc: Account, relink: bool = False) -> list[str]:
    if acc.dir is None:
        return []
    notes: list[str] = []
    home = default_home()
    acc.dir.mkdir(parents=True, exist_ok=True)
    for s in SHARED:
        target = home / s
        target.mkdir(parents=True, exist_ok=True)
        link = acc.dir / s
        if _is_link(link):
            if _points_home(link, s):
                notes.append(f"{s} is shared.")
            elif relink:
                _unlink(link)
                _link(target, link)
                notes.append(f"Re-linked {s} to {target}.")
            else:
                notes.append(f"{s} points somewhere other than {target}.")
        elif os.path.lexists(link):
            notes.append(f"Kept this account's own {s} folder (not shared).")
        else:
            _link(target, link)
            notes.append(f"Linked {s} to {target}.")
    settings, md = home / "settings.json", home / "CLAUDE.md"
    if os.path.lexists(acc.dir / "settings.json"):
        notes.append("Kept this account's settings.json.")
    elif settings.is_file():
        _copy_settings(settings, acc.dir / "settings.json")
        notes.append(f"Copied settings.json once. Later changes to {settings} do not reach this account.")
    if os.path.lexists(acc.dir / "CLAUDE.md"):
        notes.append("Kept this account's CLAUDE.md.")
    else:
        line = _claude_md_line(home)
        if line:
            write_text(acc.dir / "CLAUDE.md", line + "\n")
            notes.append(f"CLAUDE.md reads {md}, so later edits there reach this account.")
        elif md.is_file():
            shutil.copy2(md, acc.dir / "CLAUDE.md")
            notes.append(f"Copied CLAUDE.md once. Later changes to {md} do not reach this account.")
    return notes


def exists(acc: Account) -> bool:
    return acc.dir is None or acc.dir.is_dir()


def email(acc: Account) -> str:
    if acc.dir is None:
        base = default_env_dir()
        path = (Path(base).expanduser() if base else Path.home()) / ".claude.json"
    else:
        path = acc.dir / ".claude.json"
    try:
        st = os.stat(path)
    except OSError:
        return ""
    if st.st_size > EMAIL_MAX_FILE:
        return ""
    key = (str(path), st.st_mtime_ns, st.st_size)
    if key in _email_cache:
        return _email_cache[key]
    value = ""
    try:
        with open(path, encoding="utf-8-sig") as fh:
            data = json.load(fh)
        found = data["oauthAccount"]["emailAddress"]
        if isinstance(found, str):
            value = CTRL_RE.sub("", found)[:EMAIL_MAX_LEN]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    if len(_email_cache) > 64:
        _email_cache.clear()
    _email_cache[key] = value
    return value


def check(acc: Account) -> list[str]:
    if acc.dir is None:
        return []
    if not acc.dir.is_dir():
        return [f"The folder {acc.dir} is missing."]
    home = default_home()
    problems: list[str] = []
    if _same(acc.dir, home):
        problems.append("This folder is also Claude Code's default home (CLAUDE_CONFIG_DIR).")
    for s in SHARED:
        link, target = acc.dir / s, home / s
        if _is_link(link):
            if not _points_home(link, s):
                problems.append(f"{s} points somewhere other than {target}.")
            elif not os.path.exists(link):
                problems.append(f"{s} points to a folder that no longer exists.")
        elif os.path.lexists(link):
            what = "chats" if s == "projects" else s
            problems.append(f"{s} is its own folder here, so its {what} are not shared. Move what's in it to {target}, delete it, then click Repair.")
        else:
            problems.append(f"{s} is not linked to the default Claude folder.")
    if not email(acc):
        problems.append("Not logged in yet.")
    return problems


def _check_name(name: str) -> None:
    if not isinstance(name, str) or not NAME_RE.match(name):
        raise AccountError("Account names use lowercase letters, digits and dashes, start with a letter and have at most 24 characters.")
    if name in RESERVED:
        raise AccountError('"default" and "mem" are reserved names.')


def _adoptable(folder: Path) -> bool:
    try:
        names = {e.name for e in os.scandir(folder)}
    except FileNotFoundError:
        return True
    except OSError:
        return False
    return ".claude.json" in names or names <= {*SHARED, *COPIED}


def add(name: str) -> tuple[Account, list[str]]:
    _check_name(name)
    existing = get(name)
    if existing is not None:
        return existing, [f"Account {name} already exists. Checked its folder:", *setup(existing)]
    home = default_home()
    if str(home).startswith(("\\\\", "//")):
        raise AccountError("Claude Code's home is on a network path, so Hivemind can't link to it.")
    folder = Path(os.path.abspath(paths.accounts_root() / f".claude-{name}"))
    if _same(folder, home):
        raise AccountError("That folder is Claude Code's default home (CLAUDE_CONFIG_DIR). Pick another name.")
    for other in load()[1:]:
        if _norm(other.dir) == _norm(folder):
            raise AccountError(f"{folder} belongs to the account {other.name}.")
    if not _adoptable(folder):
        raise AccountError(f"{folder} already exists and isn't a Claude Code folder. Pick another name.")
    if not paths._account_dir_ok(str(folder)):
        raise AccountError(f"{folder} can't be used as an account folder.")
    raw = _entries(atomicio._read_dict(paths.accounts_file()))
    if any(isinstance(e, dict) and e.get("name") == name for e in raw):
        raise AccountError(f"accounts.json has an unusable entry named {name}. Remove it by hand first.")
    if len(raw) >= paths.ACCOUNTS_MAX_ENTRIES:
        raise AccountError(FULL)
    acc = Account(name, folder)
    notes = setup(acc)
    full: list[bool] = []

    def change(data: dict) -> bool:
        entries = _entries(data)
        if any(isinstance(e, dict) and e.get("name") == name for e in entries):
            return False
        if len(entries) >= paths.ACCOUNTS_MAX_ENTRIES:
            full.append(True)
            return False
        data["v"] = 1
        data["accounts"] = [*entries, {"name": name, "dir": str(folder), "added": time.time()}]
        return True

    atomicio.update_json(paths.accounts_file(), change, lock_path=_lock(), timeout=LOCK_WAIT_S)
    if full:
        raise AccountError(FULL)
    registered = get(name)
    if registered is None:
        raise AccountError(f"{folder} can't be used as an account folder.")
    return registered, notes


def _usage_path() -> Path:
    return paths.global_home() / "account-usage.json"


def usage_map() -> dict[str, dict]:
    try:
        data = json.loads(_usage_path().read_text(encoding="utf-8"))
        usage = data["usage"]
    except (OSError, ValueError, KeyError, TypeError):
        return {}
    return {k: v for k, v in usage.items() if isinstance(v, dict)} if isinstance(usage, dict) else {}


def _move_usage(old: str, new: str | None) -> None:
    def change(data: dict) -> bool:
        usage = data.get("usage")
        if not isinstance(usage, dict) or old not in usage:
            return False
        value = usage.pop(old)
        if new:
            usage[new] = value
        return True

    atomicio.update_json(_usage_path(), change, lock_path=_lock(), timeout=LOCK_WAIT_S)


def note_usage(name: str, usage: dict) -> bool:
    at = usage.get("received_at") if isinstance(usage, dict) else None
    if not _num(at):
        return False
    entry: dict = {"received_at": float(at)}
    for window in WINDOWS:
        kept = _numbers(usage.get(window), WINDOW_FIELDS)
        if kept:
            entry[window] = kept
    stored: list[bool] = []

    def change(data: dict) -> bool:
        current = data.get("usage")
        current = current if isinstance(current, dict) else {}
        old = current.get(name)
        old_at = old.get("received_at") if isinstance(old, dict) else None
        if _num(old_at) and old_at >= at:
            return False
        data["v"] = 1
        data["usage"] = {**current, name: entry}
        stored.append(True)
        return True

    atomicio.update_json(_usage_path(), change, lock_path=_lock(), timeout=LOCK_WAIT_S, on_busy="skip")
    return bool(stored)


def rename(old: str, new: str) -> Account:
    if old == DEFAULT:
        raise AccountError(DEFAULT_LOCKED)
    acc = get(old)
    if acc is None:
        raise AccountError(f"There is no account named {old}.")
    _check_name(new)
    if get(new) is not None:
        raise AccountError(f"An account named {new} already exists.")

    def change(data: dict) -> bool:
        hit = [e for e in _entries(data) if isinstance(e, dict) and e.get("name") == old]
        for e in hit:
            e["name"] = new
        return bool(hit)

    atomicio.update_json(paths.accounts_file(), change, lock_path=_lock(), timeout=LOCK_WAIT_S)
    if uiprefs.ui_prefs().get("claude_account") == old:
        uiprefs.save_ui_prefs(claude_account=new)
    _move_usage(old, new)
    return Account(new, acc.dir)


def remove(name: str, running: set[str] = frozenset()) -> list[str]:
    if name == DEFAULT:
        raise AccountError(DEFAULT_LOCKED)
    acc = get(name)
    if acc is None:
        raise AccountError(f"There is no account named {name}.")
    if active().name == name:
        raise AccountError(f"Switch to another account before removing {name}.")
    if name in running:
        raise AccountError(f"Claude is running on {name} in Hivemind. Switch it or close it first.")
    notes: list[str] = []
    if _same(acc.dir, default_home()):
        notes.append("This folder is also Claude Code's default home (CLAUDE_CONFIG_DIR).")
    else:
        for s in SHARED:
            link = acc.dir / s
            if not _is_link(link):
                continue
            if _points_home(link, s):
                _unlink(link)
            else:
                notes.append(f"{s} points somewhere other than {default_home() / s}.")

    def change(data: dict) -> bool:
        entries = _entries(data)
        keep = [e for e in entries if not (isinstance(e, dict) and e.get("name") == name)]
        data["accounts"] = keep
        return len(keep) != len(entries)

    atomicio.update_json(paths.accounts_file(), change, lock_path=_lock(), timeout=LOCK_WAIT_S)
    _move_usage(name, None)
    notes.append(f"Removed account {name}. Kept {acc.dir} with its login; delete the folder yourself if you no longer need it.")
    return notes
