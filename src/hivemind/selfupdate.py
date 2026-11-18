from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

from hivemind.paths import global_home, safe_which
from hivemind.store.files import load_json

MODE_FLAGS = {"full": [], "build": ["--build-only"], "install": ["--no-build"], "restart": ["--restart-only"]}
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


def command(mode: str = "full") -> list[str]:
    return [sys.executable, "-m", "hivemind.devcheck", "desktop-update", *MODE_FLAGS[mode]]


def read_state() -> dict:
    data = load_json(global_home() / "update.json", {})
    return data if isinstance(data, dict) else {}


def build_info() -> dict:
    data = load_json(global_home() / "desktop-build.json", {})
    return data if isinstance(data, dict) else {}


def lock_info() -> int | None:
    from hivemind.devcheck import lock_holder

    return lock_holder()


def python_stale(since: float) -> bool:
    root = source_root()
    if root is None:
        return False
    try:
        return any(p.stat().st_mtime > since for p in (root / "src" / "hivemind").rglob("*.py"))
    except OSError:
        return False


def start(mode: str = "full") -> subprocess.Popen:
    root = source_root()
    if root is None:
        raise RuntimeError(availability()[1])
    cmd = command(mode)
    log = log_path()
    log.parent.mkdir(parents=True, exist_ok=True)
    env = {k: v for k, v in os.environ.items() if k not in STRIPPED_ENV}
    env["PYTHONUTF8"] = "1"
    env["PYTHONUNBUFFERED"] = "1"
    fh = open(log, "w", encoding="utf-8")
    fh.write(f"Hivemind update started {time.strftime('%Y-%m-%d %H:%M:%S')}\n$ {' '.join(cmd)}\n")
    fh.flush()
    kwargs: dict = {"cwd": str(root), "env": env, "stdin": subprocess.DEVNULL, "stdout": fh, "stderr": subprocess.STDOUT, "close_fds": True}
    try:
        if sys.platform == "win32":
            base = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
            try:
                return subprocess.Popen(cmd, creationflags=base | subprocess.CREATE_BREAKAWAY_FROM_JOB, **kwargs)
            except OSError:
                return subprocess.Popen(cmd, creationflags=base, **kwargs)
        return subprocess.Popen(cmd, start_new_session=True, **kwargs)
    finally:
        fh.close()


def log_tail(lines: int = 40) -> str:
    try:
        text = log_path().read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    return "\n".join(text.splitlines()[-lines:])
