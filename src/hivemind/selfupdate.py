from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

from hivemind.paths import global_home, safe_which

STRIPPED_ENV = ("HIVEMIND_SERVER_TOKEN", "HIVEMIND_TOKEN", "NO_COLOR", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT")


def source_root() -> Path | None:
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / "pyproject.toml").is_file() and (parent / "desktop" / "package.json").is_file():
            return parent
    return None


def log_path() -> Path:
    return global_home() / "update.log"


def availability() -> tuple[bool, str]:
    root = source_root()
    if root is None:
        return False, "Hivemind isn't installed from a source folder, so it can't rebuild the desktop app here."
    if not safe_which("pnpm"):
        return False, "pnpm is not on PATH. Install Node.js and pnpm to rebuild the desktop app."
    return True, ""


def command() -> list[str]:
    return [sys.executable, "-m", "hivemind.devcheck", "desktop-update"]


def start() -> subprocess.Popen:
    root = source_root()
    if root is None:
        raise RuntimeError(availability()[1])
    log = log_path()
    log.parent.mkdir(parents=True, exist_ok=True)
    env = {k: v for k, v in os.environ.items() if k not in STRIPPED_ENV}
    env["PYTHONUTF8"] = "1"
    env["PYTHONUNBUFFERED"] = "1"
    fh = open(log, "w", encoding="utf-8")
    fh.write(f"Hivemind update started {time.strftime('%Y-%m-%d %H:%M:%S')}\n$ {' '.join(command())}\n")
    fh.flush()
    kwargs: dict = {"cwd": str(root), "env": env, "stdin": subprocess.DEVNULL, "stdout": fh, "stderr": subprocess.STDOUT, "close_fds": True}
    try:
        if sys.platform == "win32":
            base = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
            try:
                return subprocess.Popen(command(), creationflags=base | subprocess.CREATE_BREAKAWAY_FROM_JOB, **kwargs)
            except OSError:
                return subprocess.Popen(command(), creationflags=base, **kwargs)
        return subprocess.Popen(command(), start_new_session=True, **kwargs)
    finally:
        fh.close()


def log_tail(lines: int = 40) -> str:
    try:
        text = log_path().read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    return "\n".join(text.splitlines()[-lines:])
