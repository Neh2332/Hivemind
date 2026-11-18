from __future__ import annotations

import json
import os
import re
import threading
import time

import pytest
from fastapi.testclient import TestClient

from hivemind import approvals
from hivemind.registry import find_entry
from hivemind.server.app import create_app

TOKEN = "t" * 40


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


def test_old_pending_entries_are_dropped(ws):
    hm = ws / ".hivemind"
    old = approvals.request(hm, {"tool": "Bash", "detail": "git push"})
    fresh = approvals.request(hm, {"tool": "Bash", "detail": "git fetch"})
    path = approvals.queue_dir(hm) / "pending" / f"{old}.json"
    stamp = time.time() - approvals.WAIT_SECONDS - 120
    os.utime(path, (stamp, stamp))
    assert [p["id"] for p in approvals.pending(hm)] == [fresh]
    assert not path.exists()


def test_decided_entries_are_not_listed(client, ws):
    hm = ws / ".hivemind"
    rid = approvals.request(hm, {"tool": "Bash", "detail": "git push"})
    slug = find_entry(ws).slug
    assert client.post(f"/api/ws/{slug}/approvals/{rid}", json={"decision": "approve"}).status_code == 200
    assert (approvals.queue_dir(hm) / "pending" / f"{rid}.json").exists()
    assert approvals.pending(hm) == []
    assert client.post(f"/api/ws/{slug}/approvals/{rid}", json={"decision": "reject"}).status_code == 404


def _write_auto(data) -> None:
    path = approvals._auto_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(data if isinstance(data, str) else json.dumps(data), encoding="utf-8")


@pytest.mark.parametrize(
    "build",
    [
        lambda now: {"until": 1e300},
        lambda now: {"until": "inf"},
        lambda now: '{"until": Infinity}',
        lambda now: '{"until": NaN}',
        lambda now: {"until": now + 73 * 3600},
        lambda now: {"until": True},
        lambda now: [],
        lambda now: "garbage",
        lambda now: {"until": now + 3600, "set": "x"},
        lambda now: {"until": now + 3600, "set": True},
        lambda now: {"until": now + 3600, "set": now + 3 * 3600},
        lambda now: {"until": now + 72 * 3600, "set": now - 3600},
        lambda now: '{"until": 1' + "0" * 400 + "}",
        lambda now: '{"until": ' + str(now + 3600) + ', "set": 1' + "0" * 400 + "}",
        lambda now: {"until": now + 3600, "pad": "x" * 5000},
    ],
)
def test_auto_reader_rejects_bad_files(build):
    _write_auto(build(time.time()))
    assert approvals.auto_on() is False
    assert approvals.auto_until() == 0.0


def test_auto_reader_accepts_71_hours_and_files_without_set():
    _write_auto({"until": time.time() + 71 * 3600})
    assert approvals.auto_on() is True
    _write_auto({"until": time.time() + 3600})
    assert approvals.auto_on() is True


def test_auto_reader_follows_the_clock(monkeypatch):
    real = time.time()
    monkeypatch.setattr(time, "time", lambda: real)
    until = approvals.set_auto(True, 1)
    assert json.loads(approvals._auto_path().read_text(encoding="utf-8"))["set"] == real
    assert until == real + 3600
    monkeypatch.setattr(time, "time", lambda: real - 2 * 3600)
    assert approvals.auto_on() is False
    monkeypatch.setattr(time, "time", lambda: real + 1800)
    assert approvals.auto_on() is True
    monkeypatch.setattr(time, "time", lambda: real + 3660)
    assert approvals.auto_on() is False
    approvals.set_auto(False)
    assert json.loads(approvals._auto_path().read_text(encoding="utf-8"))["until"] == 0


def _hold_lock(hm):
    path = approvals.queue_dir(hm) / "always.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("held", encoding="utf-8")
    return path


def test_decide_with_busy_lock_answers_but_saves_nothing(ws, monkeypatch):
    hm = ws / ".hivemind"
    monkeypatch.setattr(approvals, "LOCK_WAIT_S", 0.1)
    rid = approvals.request(hm, {"tool": "Bash", "detail": "git push"})
    entry = approvals.pending(hm)[0]
    lock = _hold_lock(hm)
    assert approvals.decide(hm, rid, "approve", always=True, entry=entry) is False
    assert (approvals.queue_dir(hm) / "decided" / f"{rid}.json").exists()
    assert not approvals.remembered(hm, "Bash", "git push")
    lock.unlink()
    rid2 = approvals.request(hm, {"tool": "Bash", "detail": "git push"})
    assert approvals.decide(hm, rid2, "approve", always=True) is True
    assert approvals.remembered(hm, "Bash", "git push")


def test_remember_from_two_threads_keeps_every_key(ws, monkeypatch):
    hm = ws / ".hivemind"
    monkeypatch.setattr(approvals, "LOCK_WAIT_S", 60.0)
    errors: list[BaseException] = []

    def work(prefix):
        try:
            for i in range(200):
                approvals.remember(hm, "Bash", f"{prefix}-{i}")
        except BaseException as exc:
            errors.append(exc)

    threads = [threading.Thread(target=work, args=(p,)) for p in ("a", "b")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    assert len(approvals.always_rules(hm)) == 400


def test_decide_answers_even_when_saving_the_rule_fails_with_an_os_error(ws, monkeypatch):
    hm = ws / ".hivemind"
    rid = approvals.request(hm, {"tool": "Bash", "detail": "git push"})

    def denied(*_a):
        raise PermissionError("locked by another program")

    monkeypatch.setattr(approvals, "remember", denied)
    assert approvals.decide(hm, rid, "approve", always=True) is False
    assert (approvals.queue_dir(hm) / "decided" / f"{rid}.json").exists()


def test_forget_and_remember_do_not_lose_each_other(ws):
    hm = ws / ".hivemind"
    approvals.remember(hm, "Bash", "A")
    errors = []

    def forgetting():
        try:
            approvals.forget(hm, approvals.rule_id("Bash\nA"))
        except Exception as e:
            errors.append(e)

    def remembering():
        try:
            approvals.remember(hm, "Bash", "B")
        except Exception as e:
            errors.append(e)

    threads = [threading.Thread(target=forgetting), threading.Thread(target=remembering)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors
    assert not approvals.remembered(hm, "Bash", "A")
    assert approvals.remembered(hm, "Bash", "B")


def test_forget_removes_duplicate_keys(ws):
    hm = ws / ".hivemind"
    path = approvals.queue_dir(hm) / "always.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"allow": ["Bash\nls", "Bash\nls", "Bash\npwd"]}), encoding="utf-8")
    assert approvals.forget(hm, approvals.rule_id("Bash\nls")) is True
    assert not approvals.remembered(hm, "Bash", "ls")
    assert approvals.remembered(hm, "Bash", "pwd")
    assert approvals.forget(hm, approvals.rule_id("Bash\nls")) is False


def test_long_and_hand_written_rules_list_and_delete(ws):
    hm = ws / ".hivemind"
    short, long_ = "x" * 6000, "y" * 20000
    approvals.remember(hm, "Bash", short)
    approvals.remember(hm, "Bash", long_)
    path = approvals.queue_dir(hm) / "always.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["allow"].append("bare-key")
    path.write_text(json.dumps(data), encoding="utf-8")
    rules = {r["length"]: r for r in approvals.always_rules(hm)}
    assert rules[6000]["detail"] == "x" * 300 and rules[20000]["detail"] == "y" * 300
    assert rules[0]["tool"] == "bare-key" and rules[0]["detail"] == ""
    for r in rules.values():
        assert re.fullmatch(r"[0-9a-f]{16}", r["id"])
        assert approvals.forget(hm, r["id"]) is True
    assert approvals.always_rules(hm) == []
    assert not approvals.remembered(hm, "Bash", short)
    assert not approvals.remembered(hm, "Bash", long_)
