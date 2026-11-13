from __future__ import annotations

import json
import os
import stat
import tempfile
import time
from collections.abc import Callable
from pathlib import Path

from hivemind import filelock


def write_text(path: Path, text: str, *, retry_s: float = 3.0) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        if os.name != "nt":
            try:
                os.chmod(tmp, stat.S_IMODE(os.stat(path).st_mode))
            except OSError:
                pass
        deadline = time.monotonic() + retry_s
        attempt = 0
        while True:
            try:
                os.replace(tmp, path)
                return
            except PermissionError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(min(0.25, 0.02 * (attempt + 1)))
                attempt += 1
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def write_json(path: Path, data, *, indent: int | None = 2, ensure_ascii: bool = False, retry_s: float = 3.0) -> None:
    write_text(path, json.dumps(data, indent=indent, ensure_ascii=ensure_ascii) + "\n", retry_s=retry_s)


def _read_dict(path: Path) -> dict:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _apply(path: Path, change: Callable[[dict], bool], indent: int | None) -> None:
    data = _read_dict(path)
    if change(data):
        write_json(path, data, indent=indent)


def update_json(path: Path, change: Callable[[dict], bool], *, lock_path: Path, timeout: float,
                on_busy: str = "raise", indent: int | None = 2) -> bool:
    path = Path(path)
    try:
        lease = filelock.acquire(lock_path, timeout)
    except (filelock.LockBusy, OSError) as exc:
        if on_busy == "unlocked":
            _apply(path, change, indent)
            return False
        if on_busy == "skip":
            return False
        if isinstance(exc, filelock.LockBusy):
            raise
        raise filelock.LockBusy(Path(lock_path)) from exc
    try:
        _apply(path, change, indent)
    finally:
        filelock.release(lease)
    return True
