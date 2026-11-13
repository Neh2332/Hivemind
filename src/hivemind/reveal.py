from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from hivemind.paths import safe_which


def command(path: Path, platform: str | None = None) -> list[str]:
    platform = platform or sys.platform
    folder = path.is_dir()
    if platform.startswith("win"):
        program = safe_which("explorer") or "explorer"
        return [program, str(path)] if folder else [program, "/select,", str(path)]
    if platform == "darwin":
        program = safe_which("open") or "open"
        return [program, str(path)] if folder else [program, "-R", str(path)]
    program = safe_which("xdg-open") or "xdg-open"
    return [program, str(path if folder else path.parent)]


def launch(path: Path) -> None:
    subprocess.Popen(command(path), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
