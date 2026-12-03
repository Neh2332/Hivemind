from __future__ import annotations

import contextlib
import os
import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

STALE_S = 30.0
USER_WAIT_S = 3.0
HOOK_WAIT_S = 0.25
NAMES = ("tasks", "runtime", "state", "security", "reviews", "chat-index")

_guard = threading.Lock()
_held: dict[tuple[str, int], list] = {}


class LockBusy(TimeoutError):
    def __init__(self, path: Path):
        super().__init__(f"{Path(path).name} is held by another Hivemind process")
        self.path = path


@dataclass
class Lease:
    path: Path
    token: bytes
    key: tuple[str, int]


def break_stale(path: Path) -> bool:
    try:
        seen = path.stat()
        if time.time() - seen.st_mtime <= STALE_S:
            return False
        owner = path.read_bytes()
    except OSError:
        return False
    guard = path.with_name(path.name[: -len(".lock")] + ".break.lock")
    try:
        gfd = os.open(guard, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except (FileExistsError, PermissionError):
        try:
            if time.time() - guard.stat().st_mtime > STALE_S:
                guard.unlink()
        except OSError:
            pass
        return False
    os.close(gfd)
    try:
        now = path.stat()
        if now.st_mtime_ns != seen.st_mtime_ns or path.read_bytes() != owner:
            return False
        path.unlink()
        return True
    except OSError:
        return False
    finally:
        try:
            guard.unlink()
        except OSError:
            pass


def _key(path: Path) -> tuple[str, int]:
    return os.path.normcase(os.path.abspath(path)), threading.get_ident()


def acquire(path: Path, timeout: float) -> Lease:
    path = Path(path)
    key = _key(path)
    with _guard:
        held = _held.get(key)
        if held is not None:
            held[1] += 1
            return held[0]
    path.parent.mkdir(parents=True, exist_ok=True)
    token = f"{os.getpid()} {time.time_ns()} {os.urandom(8).hex()}".encode("ascii")
    deadline = time.monotonic() + timeout
    poll = min(0.05, max(0.005, timeout / 20))
    while True:
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except (FileExistsError, PermissionError):
            if break_stale(path):
                continue
            if time.monotonic() >= deadline:
                raise LockBusy(path) from None
            time.sleep(poll)
            continue
        break
    try:
        os.write(fd, token)
    finally:
        os.close(fd)
    lease = Lease(path, token, key)
    with _guard:
        _held[key] = [lease, 1]
    return lease


def release(lease: Lease) -> None:
    with _guard:
        held = _held.get(lease.key)
        if held is not None and held[0] is lease:
            held[1] -= 1
            if held[1] > 0:
                return
            del _held[lease.key]
    try:
        if lease.path.read_bytes() == lease.token:
            lease.path.unlink()
    except OSError:
        pass


@contextlib.contextmanager
def hold(path: Path, timeout: float) -> Iterator[Path]:
    lease = acquire(path, timeout)
    try:
        yield lease.path
    finally:
        release(lease)


def workspace_lock_path(root: Path, name: str) -> Path:
    if name not in NAMES:
        raise ValueError(f"unknown lock name: {name}")
    return Path(root) / ".hivemind" / "locks" / f"{name}.lock"


def workspace_lock(root: Path, name: str, timeout: float = USER_WAIT_S):
    return hold(workspace_lock_path(root, name), timeout)
