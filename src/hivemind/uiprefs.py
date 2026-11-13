from __future__ import annotations

import os
from pathlib import Path

from hivemind.paths import global_home
from hivemind.store.files import load_yaml, save_yaml


def ui_prefs() -> dict:
    data = load_yaml(global_home() / "ui.yaml", {})
    return data if isinstance(data, dict) else {}


def save_ui_prefs(**changes) -> None:
    prefs = ui_prefs()
    prefs.update(changes)
    try:
        save_yaml(global_home() / "ui.yaml", prefs)
    except OSError:
        pass


def _ws_key(root: Path) -> str:
    try:
        return str(Path(root).resolve())
    except OSError:
        return str(root)


def workspace_prefs(root: Path) -> dict:
    data = ui_prefs().get("workspaces") or {}
    entry = data.get(_ws_key(root)) if isinstance(data, dict) else None
    return entry if isinstance(entry, dict) else {}


def save_workspace_prefs(root: Path, **changes) -> None:
    prefs = ui_prefs()
    data = prefs.get("workspaces")
    if not isinstance(data, dict):
        data = {}
    entry = data.get(_ws_key(root))
    if not isinstance(entry, dict):
        entry = {}
    entry.update(changes)
    data[_ws_key(root)] = entry
    prefs["workspaces"] = data
    try:
        save_yaml(global_home() / "ui.yaml", prefs)
    except OSError:
        pass


def autostart_enabled() -> bool:
    if os.environ.get("HIVEMIND_NO_AUTOSTART") == "1":
        return False
    return bool(ui_prefs().get("chat_autostart", True))
