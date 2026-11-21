from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path

from hivemind.paths import global_home

SERVER_NAME = "hivemind"
TASK_PREFIX = "Hivemind: "
TARGETS = ["claude", "desktop", "zed"]


class JsoncError(ValueError):
    pass


def _mask(text: str) -> str:
    out = list(text)
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c == '"':
            i += 1
            while i < n and text[i] != '"':
                i += 2 if text[i] == "\\" else 1
            i += 1
        elif text.startswith("//", i):
            while i < n and text[i] != "\n":
                out[i] = " "
                i += 1
        elif text.startswith("/*", i):
            end = text.find("*/", i + 2)
            end = n if end < 0 else end + 2
            for j in range(i, end):
                if text[j] != "\n":
                    out[j] = " "
            i = end
        else:
            i += 1
    return "".join(out)


def loads_jsonc(text: str):
    masked = _mask(text)
    masked = re.sub(r",(\s*[}\]])", r" \1", masked)
    masked = masked.lstrip("\ufeff")
    if not masked.strip():
        return None
    try:
        return json.loads(masked)
    except json.JSONDecodeError as e:
        raise JsoncError(str(e)) from e


def _skip_ws(m: str, i: int) -> int:
    while i < len(m) and m[i] in " \t\r\n\ufeff":
        i += 1
    return i


def _string_end(m: str, i: int) -> int:
    i += 1
    while i < len(m) and m[i] != '"':
        i += 2 if m[i] == "\\" else 1
    return i + 1


def _value_end(m: str, i: int) -> int:
    if i >= len(m):
        raise JsoncError("unexpected end of file")
    c = m[i]
    if c == '"':
        return _string_end(m, i)
    if c in "{[":
        depth = 0
        while i < len(m):
            ch = m[i]
            if ch == '"':
                i = _string_end(m, i)
                continue
            if ch in "{[":
                depth += 1
            elif ch in "}]":
                depth -= 1
                if depth == 0:
                    return i + 1
            i += 1
        raise JsoncError("unbalanced brackets")
    j = i
    while j < len(m) and m[j] not in ",}] \t\r\n":
        j += 1
    return j


@dataclass
class Item:
    key: str | None
    start: int
    value_start: int
    value_end: int


def _items(m: str, open_idx: int) -> tuple[list[Item], int]:
    is_object = m[open_idx] == "{"
    close = "}" if is_object else "]"
    items: list[Item] = []
    i = _skip_ws(m, open_idx + 1)
    while i < len(m):
        if m[i] == close:
            return items, i
        if m[i] == ",":
            i = _skip_ws(m, i + 1)
            continue
        start = i
        key = None
        if is_object:
            if m[i] != '"':
                raise JsoncError(f"expected a key at offset {i}")
            kend = _string_end(m, i)
            key = json.loads(m[i:kend])
            i = _skip_ws(m, kend)
            if i >= len(m) or m[i] != ":":
                raise JsoncError(f"expected ':' at offset {i}")
            i = _skip_ws(m, i + 1)
        vstart = i
        vend = _value_end(m, i)
        items.append(Item(key, start, vstart, vend))
        i = _skip_ws(m, vend)
    raise JsoncError("unterminated object or array")


def _root(m: str, kind: str) -> int:
    i = _skip_ws(m, 0)
    if i >= len(m):
        raise JsoncError("empty file")
    if m[i] != kind:
        raise JsoncError(f"the file must contain a JSON {'object' if kind == '{' else 'array'}")
    return i


def _line_indent(text: str, idx: int) -> str:
    line_start = text.rfind("\n", 0, idx) + 1
    return re.match(r"[ \t]*", text[line_start:]).group(0)


def _unit(text: str) -> str:
    m = re.search(r"\n([ \t]+)\S", text)
    return m.group(1) if m else "  "


def _render(value, indent: str, unit: str) -> str:
    raw = json.dumps(value, indent=len(unit) if unit.strip(" ") == "" else 2, ensure_ascii=False)
    if "\t" in unit:
        raw = re.sub(r"(?m)^( {2})+", lambda mm: "\t" * (len(mm.group(0)) // 2), raw)
    return raw.replace("\n", "\n" + indent)


def _insert(text: str, m: str, open_idx: int, items: list[Item], close_idx: int, chunk_for) -> str:
    base = _line_indent(text, open_idx)
    unit = _unit(text)
    inner = base + unit
    chunk = chunk_for(inner, unit)
    if items:
        return text[: open_idx + 1] + "\n" + inner + chunk + "," + text[open_idx + 1:]
    return text[: open_idx + 1] + "\n" + inner + chunk + "\n" + base + text[close_idx:]


def set_member(text: str, keys: list[str], value) -> str:
    if not text.strip():
        text = "{\n}\n"
    m = _mask(text)
    open_idx = _root(m, "{")
    for depth, key in enumerate(keys):
        items, close_idx = _items(m, open_idx)
        found = next((it for it in items if it.key == key), None)
        last = depth == len(keys) - 1
        if found is None:
            nested = value
            for k in reversed(keys[depth + 1:]):
                nested = {k: nested}

            def chunk(inner: str, unit: str, key: str = key, nested=nested) -> str:
                return json.dumps(key) + ": " + _render(nested, inner, unit)

            return _insert(text, m, open_idx, items, close_idx, chunk)
        if last:
            indent = _line_indent(text, found.start)
            return text[: found.value_start] + _render(value, indent, _unit(text)) + text[found.value_end:]
        if m[found.value_start] != "{":
            raise JsoncError(f"'{key}' is not an object")
        open_idx = found.value_start
    return text


def _remove_span(text: str, m: str, item: Item) -> str:
    after = _skip_ws(m, item.value_end)
    if after < len(m) and m[after] == ",":
        nxt = _skip_ws(m, after + 1)
        if nxt < len(m) and m[nxt] in "}]":
            back = item.start
            while back > 0 and m[back - 1] in " \t":
                back -= 1
            if back > 0 and m[back - 1] == "\n":
                back -= 1
            return text[:back] + text[after + 1:]
        return text[: item.start] + text[nxt:]
    back = item.start
    j = back - 1
    while j >= 0 and m[j] in " \t\r\n":
        j -= 1
    if j >= 0 and m[j] == ",":
        return text[:j] + text[item.value_end:]
    return text[: item.start] + text[after:]


def remove_member(text: str, keys: list[str]) -> str:
    if not text.strip():
        return text
    m = _mask(text)
    open_idx = _root(m, "{")
    for depth, key in enumerate(keys):
        items, _ = _items(m, open_idx)
        found = next((it for it in items if it.key == key), None)
        if found is None:
            return text
        if depth == len(keys) - 1:
            return _remove_span(text, m, found)
        if m[found.value_start] != "{":
            return text
        open_idx = found.value_start
    return text


def upsert_array_items(text: str, values: list[dict], key: str = "label") -> str:
    if not text.strip():
        text = "[\n]\n"
    for value in reversed(values):
        m = _mask(text)
        open_idx = _root(m, "[")
        items, close_idx = _items(m, open_idx)
        existing = None
        for it in items:
            if m[it.value_start] != "{":
                continue
            try:
                obj = loads_jsonc(text[it.value_start: it.value_end])
            except JsoncError:
                continue
            if isinstance(obj, dict) and obj.get(key) == value.get(key):
                existing = it
                break
        if existing is not None:
            indent = _line_indent(text, existing.start)
            text = text[: existing.value_start] + _render(value, indent, _unit(text)) + text[existing.value_end:]
        else:
            text = _insert(text, m, open_idx, items, close_idx, lambda inner, unit, v=value: _render(v, inner, unit))
    return text


def remove_array_items(text: str, match, key: str = "label") -> str:
    if not text.strip():
        return text
    while True:
        m = _mask(text)
        open_idx = _root(m, "[")
        items, _ = _items(m, open_idx)
        target = None
        for it in items:
            if m[it.value_start] != "{":
                continue
            try:
                obj = loads_jsonc(text[it.value_start: it.value_end])
            except JsoncError:
                continue
            if isinstance(obj, dict) and match(str(obj.get(key, ""))):
                target = it
                break
        if target is None:
            return text
        text = _remove_span(text, m, target)


def hm_command() -> list[str]:
    from hivemind.paths import safe_which

    exe = safe_which("hm") or safe_which("hivemind")
    if exe:
        return [str(Path(exe).resolve()), "mcp"]
    return [sys.executable, "-m", "hivemind", "mcp"]


def server_entry() -> dict:
    cmd = hm_command()
    return {"command": cmd[0], "args": cmd[1:]}


def zed_dir() -> Path:
    override = os.environ.get("HIVEMIND_ZED_DIR")
    if override:
        return Path(override).expanduser()
    if os.name == "nt":
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "Zed"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "zed"


def desktop_config() -> Path:
    override = os.environ.get("HIVEMIND_CLAUDE_DESKTOP_DIR")
    if override:
        return Path(override).expanduser() / "claude_desktop_config.json"
    if os.name == "nt":
        base = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "Claude"
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support" / "Claude"
    else:
        base = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "Claude"
    return base / "claude_desktop_config.json"


def claude_json(config_dir: str | None = None) -> Path:
    override = config_dir or os.environ.get("CLAUDE_CONFIG_DIR")
    if override:
        return Path(override).expanduser() / ".claude.json"
    return Path.home() / ".claude.json"


def zed_tasks() -> list[dict]:
    def task(label: str, args: list[str], **extra) -> dict:
        data = {"label": TASK_PREFIX + label, "command": "hm", "args": args, "cwd": "$ZED_WORKTREE_ROOT",
                "use_new_terminal": False, "allow_concurrent_runs": False, "reveal": "always", "hide": "never"}
        data.update(extra)
        return data

    return [
        task("dashboard and manager chat", ["up"]),
        task("dashboard without chat", ["dash"]),
        task("lobby", ["lobby"]),
        task("status", ["status"]),
        task("task list", ["task", "list"]),
        task("open this file's workspace in Hivemind", ["dash"], cwd="$ZED_DIRNAME"),
        task("make this folder a workspace", ["init"]),
        task("doctor", ["doctor"]),
    ]


def backup(path: Path) -> Path | None:
    if not path.exists():
        return None
    folder = global_home() / "backups"
    folder.mkdir(parents=True, exist_ok=True)
    dest = folder / f"{path.parent.name}-{path.name}.{time.strftime('%Y%m%d-%H%M%S')}.bak"
    shutil.copy2(path, dest)
    return dest


def _write_checked(path: Path, old: str, new: str, dry_run: bool, kind: str) -> str:
    if new == old:
        return "already up to date"
    parsed = loads_jsonc(new)
    if kind == "object" and not isinstance(parsed, dict):
        raise JsoncError("result is not an object")
    if kind == "array" and not isinstance(parsed, list):
        raise JsoncError("result is not an array")
    if dry_run:
        return "would update"
    path.parent.mkdir(parents=True, exist_ok=True)
    saved = backup(path)
    tmp = path.with_name(f".{path.name}.hivemind.tmp")
    tmp.write_text(new, encoding="utf-8", newline="")
    os.replace(tmp, path)
    return f"updated (backup: {saved})" if saved else "created"


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return ""


@dataclass
class Result:
    target: str
    ok: bool
    detail: str


def connect_zed(remove: bool = False, dry_run: bool = False) -> list[Result]:
    out = []
    folder = zed_dir()
    if not folder.exists() and not remove:
        return [Result("zed", False, f"Zed's config folder {folder} does not exist. Open Zed once, then run this again.")]
    settings = folder / "settings.json"
    old = _read(settings)
    try:
        if remove:
            new = remove_member(old, ["context_servers", SERVER_NAME])
        else:
            new = set_member(old, ["context_servers", SERVER_NAME], {**server_entry(), "env": {}})
        out.append(Result("zed", True, f"{settings}: MCP server '{SERVER_NAME}' {_write_checked(settings, old, new, dry_run, 'object')}"))
    except (JsoncError, OSError) as e:
        out.append(Result("zed", False, f"{settings}: not changed ({e}). Add it by hand under \"context_servers\"."))
    tasks = folder / "tasks.json"
    old = _read(tasks)
    try:
        if remove:
            new = remove_array_items(old, lambda label: label.startswith(TASK_PREFIX))
        else:
            new = upsert_array_items(old, zed_tasks())
        out.append(Result("zed", True, f"{tasks}: Hivemind tasks {_write_checked(tasks, old, new, dry_run, 'array')}"))
    except (JsoncError, OSError) as e:
        out.append(Result("zed", False, f"{tasks}: not changed ({e})."))
    return out


def connect_desktop(remove: bool = False, dry_run: bool = False) -> list[Result]:
    path = desktop_config()
    if not path.parent.exists():
        return [Result("desktop", False, "Claude Desktop is not installed (no config folder). Skipped.")]
    old = _read(path)
    try:
        data = json.loads(old) if old.strip() else {}
    except json.JSONDecodeError as e:
        return [Result("desktop", False, f"{path}: not valid JSON ({e}). Not changed.")]
    if not isinstance(data, dict):
        return [Result("desktop", False, f"{path}: not a JSON object. Not changed.")]
    servers = data.get("mcpServers")
    if not isinstance(servers, dict):
        servers = {}
    if remove:
        if SERVER_NAME not in servers:
            return [Result("desktop", True, f"{path}: nothing to remove")]
        servers.pop(SERVER_NAME)
    else:
        servers[SERVER_NAME] = server_entry()
    data["mcpServers"] = servers
    new = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    try:
        done = _write_checked(path, old, new, dry_run, "object")
    except (JsoncError, OSError) as e:
        return [Result("desktop", False, f"{path}: not changed ({e})")]
    note = " Restart Claude Desktop to load it." if done.startswith(("updated", "created")) else ""
    return [Result("desktop", True, f"{path}: MCP server '{SERVER_NAME}' {done}.{note}")]


def claude_registered(config_dir: str | None = None) -> dict | None:
    try:
        data = json.loads(claude_json(config_dir).read_text(encoding="utf-8"))
    except Exception:
        return None
    servers = data.get("mcpServers") if isinstance(data, dict) else None
    entry = servers.get(SERVER_NAME) if isinstance(servers, dict) else None
    return entry if isinstance(entry, dict) else None


def claude_args(remove: bool = False) -> list[str]:
    if remove:
        return ["mcp", "remove", "--scope", "user", SERVER_NAME]
    entry = {"type": "stdio", **server_entry(), "env": {}}
    return ["mcp", "add-json", "--scope", "user", SERVER_NAME, json.dumps(entry)]


def _run_claude(args: list[str], config_dir: str | None = None) -> subprocess.CompletedProcess:
    from hivemind.paths import safe_which

    exe = safe_which("claude")
    if not exe:
        raise FileNotFoundError("claude")
    env = {k: v for k, v in os.environ.items() if k not in ("CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT")}
    if config_dir:
        env["CLAUDE_CONFIG_DIR"] = config_dir
    return subprocess.run([exe, *args], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60, env=env)


def connect_claude(remove: bool = False, dry_run: bool = False, config_dir: str | None = None) -> list[Result]:
    from hivemind.paths import safe_which

    if not safe_which("claude"):
        return [Result("claude", False, "Claude Code (claude) is not on PATH.")]
    current = claude_registered(config_dir)
    label = f"Claude Code ({config_dir})" if config_dir else "Claude Code"
    wanted = server_entry()
    if remove and current is None:
        return [Result("claude", True, f"{label}: nothing to remove")]
    if not remove and current and current.get("command") == wanted["command"] and list(current.get("args") or []) == wanted["args"]:
        return [Result("claude", True, f"{label}: MCP server '{SERVER_NAME}' already registered (user scope)")]
    if dry_run:
        return [Result("claude", True, f"{label}: would run claude " + " ".join(claude_args(remove)))]
    try:
        if current and not remove:
            _run_claude(claude_args(remove=True), config_dir)
        proc = _run_claude(claude_args(remove), config_dir)
    except (OSError, subprocess.SubprocessError) as e:
        return [Result("claude", False, f"{label}: could not run claude ({e})")]
    if proc.returncode != 0:
        msg = (proc.stderr or proc.stdout).strip().splitlines()
        return [Result("claude", False, f"{label}: " + (msg[-1] if msg else f"claude exited {proc.returncode}"))]
    verb = "removed" if remove else "registered for every Claude Code session (user scope)"
    return [Result("claude", True, f"{label}: MCP server '{SERVER_NAME}' {verb}. Running sessions pick it up after /mcp or a restart.")]


def connect(targets: list[str] | None = None, remove: bool = False, dry_run: bool = False, config_dir: str | None = None) -> list[Result]:
    chosen = targets or TARGETS
    out: list[Result] = []
    for t in chosen:
        if t == "claude":
            out += connect_claude(remove, dry_run, config_dir)
        elif t == "desktop":
            out += connect_desktop(remove, dry_run)
        elif t == "zed":
            out += connect_zed(remove, dry_run)
    return out


def status(config_dir: str | None = None) -> list[Result]:
    out = []
    reg = claude_registered(config_dir)
    out.append(Result("claude", bool(reg), f"Claude Code: {'registered: ' + str(reg.get('command')) if reg else 'not registered'}"))
    path = desktop_config()
    if path.parent.exists():
        try:
            data = json.loads(_read(path) or "{}")
            has = SERVER_NAME in (data.get("mcpServers") or {})
        except Exception:
            has = False
        out.append(Result("desktop", has, f"Claude Desktop: {'registered' if has else 'not registered'}"))
    folder = zed_dir()
    if folder.exists():
        try:
            settings = loads_jsonc(_read(folder / "settings.json")) or {}
            has = SERVER_NAME in (settings.get("context_servers") or {})
        except JsoncError:
            has = False
        try:
            tasks = loads_jsonc(_read(folder / "tasks.json")) or []
            n = sum(1 for t in tasks if isinstance(t, dict) and str(t.get("label", "")).startswith(TASK_PREFIX))
        except JsoncError:
            n = 0
        out.append(Result("zed", has, f"Zed: MCP server {'registered' if has else 'not registered'}, {n} Hivemind task(s)"))
    return out
