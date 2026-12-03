from __future__ import annotations

import json
import os
import re
from pathlib import Path

from hivemind.paths import global_home

MAIN_SUFFIX = r"(?:\.cli|[\\/.]+__main__(?:\.py)?|[\\/]+cli\.py)"
TRUST_CMD_RE = re.compile(rf"\b(hm|hivemind{MAIN_SUFFIX}?)(\.exe)?\s+trust\b|trusted\.json", re.IGNORECASE)
CONTROL_FILES = ("auto-approve.json", "trusted.json")
CONTROL_PATHS = ("accounts.json",)
GAP = r"[\s+.,()]*"
CONTROL_NAME_RE = re.compile("|".join(GAP.join(re.escape(c) for c in name) for name in CONTROL_FILES))
CONTROL_HOME_RE = re.compile(r"(?:~|\$\{?home\}?|\$env:(?:userprofile|home)|%userprofile%)[/\\]+\.hivemind(?![\w-])|[$%]\{?(?:env:)?hivemind_home")
CD_HOME_RE = re.compile(
    r"\b(?:cd|pushd|chdir|set-location|sl|push-location)\s+(?:-\w+\s+)?(?:~|\$\{?home\}?|\$env:(?:userprofile|home)|%userprofile%)(?!\w)"
    r"[^\n]{0,300}?(?:\.hivemind(?![\w-])|\.h[\w-]{0,8}[*?\[])"
)
WRITE_HINT_RE = re.compile(
    r"[<>]|\b(?:tee|sed|perl|rm|del|mv|move|cp|copy|set-content|add-content|out-file|remove-item|move-item|copy-item|new-item|rename-item|"
    r"truncate|chmod|touch|install|ln|ren|rename|rmdir|rd|mkdir|md|python3?|py|node|ruby|php|pwsh|powershell)\b|-exec|-delete|\[io\.file\]"
)
CLI_PREFIX = (
    rf"(?:\bhm(?:\.exe)?\b|\bhivemind(?:{MAIN_SUFFIX}?(?:\.exe)?\b|[\\/]+\.?(?=\s))|\$\{{?\w+\}}?)(?:\s+-[^\s;&|]*(?:\s+(?!(?:trust|auto-approve|account)\b)[^\s;&|-][^\s;&|]*)?)*"
)
CONTROL_CLI_RE = re.compile(
    CLI_PREFIX + r"\s+(?:(?:trust|auto-approve)\b[^;&|\n]{0,300}(?:\bon\b|[$%(])|account\s+(?:add|use|rename|remove|rm|login|repair)\b)"
)
CONTROL_API_RE = re.compile(
    r"set_auto|set_trusted|hivemind\.approvals|hivemind\.trust|hivemind\.accounts|hivemind\.cli|hivemind\.__main__|\bcli\.main|\bimport\s+hivemind\b|"
    r"approvals\.(?:remember|forget)|hivemind\s+import\s*\(?[^;\n]{0,300}\b(?:approvals|trust|accounts)\b"
)
LOG_ONLY_RE = re.compile(r"""\s*(?:uv\s+run\s+)?(?:hm|hivemind)(?:\.exe)?\s+task\s+log\s+\d+[ \t]+(?:"[^"$`]*"|'[^']*')\s*""", re.IGNORECASE)
CONTROL_ONLY = "Only the user changes mod mode, auto-approve, saved approvals and Claude accounts, in the Hivemind window or their own terminal."
USER_ONLY = "Only the user can turn mod mode on or off, with `hm trust on` or `hm trust off` in their own terminal."


def trusted_file() -> Path:
    return global_home() / "trusted.json"


def _key(root: Path) -> str:
    try:
        resolved = Path(root).resolve()
    except OSError:
        resolved = Path(root)
    text = resolved.as_posix()
    return text.lower() if os.name == "nt" else text


def _load() -> list[str]:
    try:
        data = json.loads(trusted_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    items = data.get("workspaces") if isinstance(data, dict) else None
    return [str(x) for x in items] if isinstance(items, list) else []


def is_trusted(root: Path) -> bool:
    return _key(root) in _load()


def set_trusted(root: Path, on: bool) -> bool:
    key = _key(root)
    items = [x for x in _load() if x != key]
    if on:
        items.append(key)
    path = trusted_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps({"workspaces": sorted(items)}, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)
    return on


def touches_trust(tool: str, tin: dict) -> bool:
    if tool in ("Bash", "PowerShell"):
        return bool(TRUST_CMD_RE.search(str(tin.get("command", ""))))
    if tool in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
        return Path(str(tin.get("file_path") or tin.get("notebook_path") or "")).name.lower() == "trusted.json"
    if tool.startswith("mcp__"):
        from hivemind.policy import mcp_write_paths

        return any(Path(p).name.lower() == "trusted.json" for p in mcp_write_paths(tool, tin))
    return False


def _long(path: str) -> str:
    if os.name != "nt" or "~" not in path:
        return path
    import ctypes

    head, tail = path, []
    while head and not os.path.exists(head):
        up, name = os.path.split(head)
        if up == head or not name:
            break
        tail.append(name)
        head = up
    buf = ctypes.create_unicode_buffer(32768)
    if ctypes.windll.kernel32.GetLongPathNameW(head, buf, 32768):
        head = buf.value
    return os.path.join(head, *reversed(tail))


def canon_path(path: str, cwd: str = "") -> str:
    p = re.sub(r"^[\\/]{2}\?[\\/]", "", str(path).strip())
    p = os.path.expandvars(os.path.expanduser(re.sub(r"\$env:", "$", p, flags=re.I)))
    if not os.path.isabs(p):
        p = os.path.join(cwd or os.getcwd(), p)
    parts = re.split(r"[\\/]", p)
    out = []
    for i, seg in enumerate(parts):
        if not (i == 0 and re.fullmatch(r"[A-Za-z]:", seg)):
            seg = seg.split(":", 1)[0]
        if seg not in (".", ".."):
            seg = seg.rstrip(". ")
        out.append(seg)
    joined = "/".join(out) if parts and parts[0] == "" else os.sep.join(out)
    return os.path.normcase(_long(os.path.normpath(joined)))


def _variants(path: str, cwd: str = "") -> set[str]:
    base = canon_path(path, cwd)
    out = {base}
    try:
        out.add(os.path.normcase(os.path.realpath(base)))
    except (OSError, ValueError):
        pass
    return out


def control_file(path: str, cwd: str = "") -> bool:
    raw = str(path).strip()
    if not raw:
        return False
    if re.match(r"[\\/]{2}(?!\?[\\/])", raw):
        segs = [x.split(":", 1)[0].rstrip(". ").lower() for x in re.split(r"[\\/]", raw) if x]
        return bool(segs) and (segs[-1] in CONTROL_FILES or "approvals" in segs or segs[-2:] == [".hivemind", "accounts.json"])
    homes = _variants(str(global_home()))
    for target in _variants(path, cwd):
        flat = target.replace("\\", "/")
        if flat.endswith("/.hivemind/accounts.json") or any(flat.endswith("/.hivemind/" + name) for name in CONTROL_FILES):
            return True
        for home in homes:
            approvals = os.path.join(home, "approvals")
            if target in [os.path.join(home, name) for name in CONTROL_FILES + CONTROL_PATHS] or target == approvals or target.startswith(approvals + os.sep):
                return True
    return False


def _short(path: str) -> str:
    if os.name != "nt" or not os.path.exists(path):
        return path
    import ctypes

    buf = ctypes.create_unicode_buffer(32768)
    return buf.value if ctypes.windll.kernel32.GetShortPathNameW(path, buf, 32768) else path


def home_texts() -> list[str]:
    home = str(global_home())
    forms = {os.path.normpath(home), os.path.realpath(home), _short(os.path.normpath(home))}
    out = {h.replace("\\", "/").casefold() for h in forms}
    if os.name == "nt":
        for h in list(out):
            m = re.match(r"([a-z]):/(.*)", h)
            if m:
                out.update(f"{prefix}/{m[1]}/{m[2]}" for prefix in ("", "/cygdrive", "/mnt"))
    return sorted(out)


def control_command(cmd: str) -> bool:
    from hivemind.policy import path_text

    if LOG_ONLY_RE.fullmatch(cmd):
        return False
    low = re.sub(r"[\"'`]", "", cmd.lower())
    as_path = low.replace("\\", "/")
    flat = low.replace("\\", "")
    homes = home_texts()
    names_home = CONTROL_HOME_RE.search(as_path) is not None or CD_HOME_RE.search(as_path) is not None or any(h in as_path for h in homes)
    return (
        any(CONTROL_NAME_RE.search(t) for t in (as_path, flat))
        or (names_home and WRITE_HINT_RE.search(as_path) is not None)
        or any(h + "/approvals" in as_path for h in homes)
        or ".hivemind/approvals" in as_path
        or (".hivemind/accounts.json" in path_text(as_path) and WRITE_HINT_RE.search(as_path) is not None)
        or any(CONTROL_CLI_RE.search(t) for t in (flat, as_path))
        or CONTROL_API_RE.search(flat) is not None
    )


def touches_control(tool: str, tin: dict, cwd: str = "") -> bool:
    if tool in ("Bash", "PowerShell"):
        return control_command(str(tin.get("command", "")))
    if tool in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
        target = str(tin.get("file_path") or tin.get("notebook_path") or "")
        return control_file(target, cwd or str(tin.get("cwd") or ""))
    if tool.startswith("mcp__"):
        from hivemind.policy import mcp_write_paths

        return any(control_file(p, cwd or str(tin.get("cwd") or "")) for p in mcp_write_paths(tool, tin))
    return False
