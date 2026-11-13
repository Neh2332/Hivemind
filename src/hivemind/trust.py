from __future__ import annotations

import json
import os
import re
from pathlib import Path

from hivemind.paths import global_home

TRUST_CMD_RE = re.compile(r"\b(hm|hivemind)(\.exe)?\s+trust\b|trusted\.json", re.IGNORECASE)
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
    return False
