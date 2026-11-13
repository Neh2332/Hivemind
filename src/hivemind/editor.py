from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

from hivemind.paths import global_home

NAMES = {"zed": "Zed", "code": "VS Code", "cursor": "Cursor"}
AUTO_ORDER = ["zed", "code", "cursor"]
CHOICES = ["auto", "zed", "code", "cursor", "system"]


def preference() -> str:
    env = os.environ.get("HIVEMIND_EDITOR", "").strip()
    if env:
        return env
    from hivemind.store.files import load_yaml

    data = load_yaml(global_home() / "ui.yaml", {})
    value = data.get("editor") if isinstance(data, dict) else None
    return str(value or "auto").strip()


def find(pref: str | None = None) -> tuple[str, str] | None:
    pref = (pref or preference()).strip()
    if pref.lower() == "system":
        return None
    from hivemind.paths import safe_which

    names = AUTO_ORDER if pref.lower() == "auto" else [pref]
    for name in names:
        exe = safe_which(name)
        if exe:
            return name.lower(), exe
    return None


def label(pref: str | None = None) -> str:
    found = find(pref)
    if not found:
        return "default app"
    return NAMES.get(found[0], Path(found[1]).stem)


def _within(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except (ValueError, OSError):
        return False


def command(found: tuple[str, str], target: Path, line: int | None = None, root: Path | None = None) -> list[str]:
    name, exe = found
    spot = f"{target}:{line}" if line else str(target)
    with_root = root is not None and target != root and _within(target, root)
    if name == "zed":
        return [exe, str(root), spot] if with_root else [exe, spot]
    if name in ("code", "cursor"):
        args = [exe, str(root)] if with_root else [exe]
        return args + (["--goto", spot] if line else [str(target)])
    return [exe, spot]


def _spawn(args: list[str]) -> None:
    kwargs: dict = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL, "close_fds": True}
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    else:
        kwargs["start_new_session"] = True
    subprocess.Popen(args, **kwargs)


RISKY_EXTENSIONS = {".exe", ".com", ".bat", ".cmd", ".ps1", ".psm1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".hta",
                    ".lnk", ".url", ".scr", ".pif", ".msi", ".msp", ".reg", ".cpl", ".jar", ".appref-ms", ".application", ".settingcontent-ms",
                    ".py", ".pyw", ".sh", ".library-ms", ".search-ms", ".diagcab", ".xll", ".iso", ".img", ".vhd", ".vhdx",
                    ".msc", ".chm", ".scf", ".inf", ".gadget", ".xbap", ".website", ".ws", ".mht", ".mhtml", ".svg", ".html", ".htm"}


def open_default(target: Path) -> None:
    if target.is_file() and target.suffix.lower() in RISKY_EXTENSIONS:
        target = target.parent
    if os.name == "nt":
        os.startfile(str(target))
    elif sys.platform == "darwin":
        _spawn(["open", str(target)])
    else:
        _spawn(["xdg-open", str(target)])


def open_path(target: Path, line: int | None = None, root: Path | None = None, pref: str | None = None) -> str:
    target = Path(target)
    found = find(pref)
    if found is None:
        open_default(target)
        return "default app"
    _spawn(command(found, target, line, root))
    return NAMES.get(found[0], Path(found[1]).stem)


def split_spot(spec: str) -> tuple[Path, int | None]:
    head, sep, tail = spec.rpartition(":")
    if sep and tail.isdigit() and head and not (len(head) == 1 and head.isalpha()):
        return Path(head), int(tail)
    return Path(spec), None
