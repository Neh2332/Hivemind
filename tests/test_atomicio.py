from __future__ import annotations

import json
import os
import threading
import time

import pytest

from hivemind import atomicio, filelock


def test_write_json_round_trip_and_trailing_newline(tmp_path):
    p = tmp_path / "sub" / "a.json"
    atomicio.write_json(p, {"a": 1, "b": "é"})
    text = p.read_text(encoding="utf-8")
    assert text.endswith("\n")
    assert json.loads(text) == {"a": 1, "b": "é"}
    assert "é" in text


def test_write_text_uses_lf_newlines(tmp_path):
    p = tmp_path / "a.txt"
    atomicio.write_text(p, "one\ntwo\n")
    assert p.read_bytes() == b"one\ntwo\n"


def test_temp_names_are_unique_per_call(tmp_path, monkeypatch):
    seen: list[str] = []
    real = os.replace

    def spy(src, dst):
        seen.append(str(src))
        return real(src, dst)

    monkeypatch.setattr(atomicio.os, "replace", spy)
    atomicio.write_json(tmp_path / "a.json", {"n": 1})
    atomicio.write_json(tmp_path / "a.json", {"n": 2})
    assert len(seen) == 2 and seen[0] != seen[1]
    assert json.loads((tmp_path / "a.json").read_text(encoding="utf-8")) == {"n": 2}
    assert [f.name for f in tmp_path.iterdir()] == ["a.json"]


def test_permission_error_retries_then_succeeds(tmp_path, monkeypatch):
    real = os.replace
    calls = {"n": 0}

    def flaky(src, dst):
        calls["n"] += 1
        if calls["n"] <= 2:
            raise PermissionError("busy")
        return real(src, dst)

    monkeypatch.setattr(atomicio.os, "replace", flaky)
    atomicio.write_json(tmp_path / "a.json", {"ok": True})
    assert calls["n"] == 3
    assert json.loads((tmp_path / "a.json").read_text(encoding="utf-8")) == {"ok": True}


def test_failure_removes_the_temp_file_and_raises(tmp_path, monkeypatch):
    def broken(src, dst):
        raise PermissionError("always")

    monkeypatch.setattr(atomicio.os, "replace", broken)
    with pytest.raises(OSError):
        atomicio.write_json(tmp_path / "a.json", {"x": 1}, retry_s=0.05)
    assert list(tmp_path.glob("*.tmp")) == []
    assert not (tmp_path / "a.json").exists()


def test_update_json_treats_a_list_as_empty(tmp_path):
    p = tmp_path / "a.json"
    p.write_text("[1]", encoding="utf-8")

    def change(d):
        d["a"] = 1
        return True

    assert atomicio.update_json(p, change, lock_path=tmp_path / "a.lock", timeout=1) is True
    assert json.loads(p.read_text(encoding="utf-8")) == {"a": 1}


def test_update_json_creates_a_missing_file(tmp_path):
    p = tmp_path / "new.json"
    atomicio.update_json(p, lambda d: d.update(k=2) or True, lock_path=tmp_path / "a.lock", timeout=1)
    assert json.loads(p.read_text(encoding="utf-8")) == {"k": 2}


def test_update_json_skips_the_write_when_change_returns_false(tmp_path):
    p = tmp_path / "a.json"
    p.write_text('{"a": 1}', encoding="utf-8")
    old = time.time() - 100
    os.utime(p, (old, old))
    before = p.stat().st_mtime_ns
    assert atomicio.update_json(p, lambda d: False, lock_path=tmp_path / "a.lock", timeout=1) is True
    assert p.stat().st_mtime_ns == before
    assert not (tmp_path / "a.lock").exists()


def test_update_json_busy_modes(tmp_path):
    p = tmp_path / "a.json"
    p.write_text('{"a": 1}', encoding="utf-8")
    lock = tmp_path / "a.lock"
    lock.write_bytes(b"someone else")

    def change(d):
        d["b"] = 2
        return True

    with pytest.raises(filelock.LockBusy):
        atomicio.update_json(p, change, lock_path=lock, timeout=0.1)
    assert json.loads(p.read_text(encoding="utf-8")) == {"a": 1}

    assert atomicio.update_json(p, change, lock_path=lock, timeout=0.1, on_busy="skip") is False
    assert json.loads(p.read_text(encoding="utf-8")) == {"a": 1}

    assert atomicio.update_json(p, change, lock_path=lock, timeout=0.1, on_busy="unlocked") is False
    assert json.loads(p.read_text(encoding="utf-8")) == {"a": 1, "b": 2}
    assert lock.read_bytes() == b"someone else"


def test_update_json_turns_an_unusable_lock_folder_into_lockbusy(tmp_path):
    blocker = tmp_path / "blocker"
    blocker.write_text("file", encoding="utf-8")
    with pytest.raises(filelock.LockBusy):
        atomicio.update_json(tmp_path / "a.json", lambda d: True, lock_path=blocker / "x.lock", timeout=0.1)


def test_update_json_releases_the_lock_when_change_raises(tmp_path):
    lock = tmp_path / "a.lock"

    def boom(d):
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        atomicio.update_json(tmp_path / "a.json", boom, lock_path=lock, timeout=1)
    assert not lock.exists()


def test_concurrent_threads_never_lose_updates(tmp_path):
    p = tmp_path / "count.json"
    lock = tmp_path / "count.lock"
    errors: list[BaseException] = []

    def bump(d):
        d["n"] = d.get("n", 0) + 1
        return True

    def worker():
        try:
            for _ in range(25):
                atomicio.update_json(p, bump, lock_path=lock, timeout=5)
        except BaseException as exc:
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(120)
    assert not errors
    assert json.loads(p.read_text(encoding="utf-8"))["n"] == 200
