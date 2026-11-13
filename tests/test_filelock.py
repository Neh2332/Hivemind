from __future__ import annotations

import os
import subprocess
import sys
import threading
import time

import pytest

from hivemind import filelock


def test_acquire_and_release_removes_the_file(tmp_path):
    p = tmp_path / "x.lock"
    with filelock.hold(p, 1.0):
        assert p.exists()
    assert not p.exists()


def test_second_holder_times_out_with_lockbusy(tmp_path):
    p = tmp_path / "x.lock"
    p.write_bytes(b"someone else")
    start = time.monotonic()
    with pytest.raises(filelock.LockBusy) as exc:
        filelock.acquire(p, 0.1)
    assert time.monotonic() - start < 0.5
    assert exc.value.path == p
    assert "x.lock" in str(exc.value)
    assert p.read_bytes() == b"someone else"


def test_reentrant_in_one_thread(tmp_path):
    p = tmp_path / "x.lock"
    with filelock.hold(p, 1.0):
        with filelock.hold(p, 0.1):
            assert p.exists()
        assert p.exists()
    assert not p.exists()


def test_other_thread_waits_for_the_holder(tmp_path):
    p = tmp_path / "x.lock"
    held = threading.Event()
    waited: list[float] = []

    def holder():
        with filelock.hold(p, 1.0):
            held.set()
            time.sleep(0.3)

    def waiter():
        held.wait(2)
        start = time.monotonic()
        with filelock.hold(p, 2.0):
            waited.append(time.monotonic() - start)

    a = threading.Thread(target=holder)
    b = threading.Thread(target=waiter)
    a.start()
    b.start()
    a.join(5)
    b.join(5)
    assert len(waited) == 1
    assert waited[0] >= 0.25
    assert not p.exists()


def test_stale_lock_is_broken(tmp_path):
    p = tmp_path / "x.lock"
    p.write_bytes(b"old owner")
    old = time.time() - 120
    os.utime(p, (old, old))
    with filelock.hold(p, 1.0):
        assert p.read_bytes() != b"old owner"
    assert not p.exists()


def test_release_does_not_remove_a_lock_someone_else_took(tmp_path):
    p = tmp_path / "x.lock"
    lease = filelock.acquire(p, 1.0)
    p.write_bytes(b"someone else")
    filelock.release(lease)
    assert p.read_bytes() == b"someone else"


def test_workspace_lock_path_rejects_unknown_names(tmp_path):
    with pytest.raises(ValueError):
        filelock.workspace_lock_path(tmp_path, "x")
    got = filelock.workspace_lock_path(tmp_path, "tasks")
    assert got.parts[-3:] == (".hivemind", "locks", "tasks.lock")


def test_workspace_lock_creates_the_folder_and_cleans_up(tmp_path):
    with filelock.workspace_lock(tmp_path, "runtime", 1.0) as p:
        assert p.exists()
    assert not p.exists()


CHILD = """
import sys
from pathlib import Path
from hivemind import filelock

root = Path(sys.argv[1])
counter = root / "counter.txt"
for _ in range(50):
    with filelock.workspace_lock(root, "tasks", 5):
        n = int(counter.read_text(encoding="utf-8"))
        counter.write_text(str(n + 1), encoding="utf-8")
"""


def test_processes_exclude_each_other(tmp_path):
    (tmp_path / "counter.txt").write_text("0", encoding="utf-8")
    env = {**os.environ, "NO_COLOR": "1"}
    procs = [subprocess.Popen([sys.executable, "-c", CHILD, str(tmp_path)], env=env, stderr=subprocess.PIPE) for _ in range(2)]
    for proc in procs:
        _out, err = proc.communicate(timeout=120)
        assert proc.returncode == 0, err.decode("utf-8", "replace")
    assert int((tmp_path / "counter.txt").read_text(encoding="utf-8")) == 100
