from __future__ import annotations

import json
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


def _write_auto(data) -> None:
    path = approvals._auto_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(data if isinstance(data, str) else json.dumps(data), encoding="utf-8")


def test_list_rules(client, ws):
    hm = ws / ".hivemind"
    approvals.remember(hm, "Bash", "git status")
    slug = find_entry(ws).slug
    body = client.get(f"/api/ws/{slug}/approvals/always").json()
    assert body == {"rules": [{"id": approvals.rule_id("Bash\ngit status"), "tool": "Bash", "detail": "git status", "length": 10}]}


def test_delete_rule(client, ws):
    hm = ws / ".hivemind"
    approvals.remember(hm, "Bash", "git status")
    slug = find_entry(ws).slug
    rid = approvals.rule_id("Bash\ngit status")
    assert client.delete(f"/api/ws/{slug}/approvals/always/{rid}").json() == {"ok": True}
    assert not approvals.remembered(hm, "Bash", "git status")
    r = client.delete(f"/api/ws/{slug}/approvals/always/{rid}")
    assert r.status_code == 404 and r.json()["detail"] == "That rule is no longer saved."


def test_delete_with_bad_id_is_422(client, ws):
    slug = find_entry(ws).slug
    assert client.delete(f"/api/ws/{slug}/approvals/always/not-a-rule").status_code == 422
    assert client.delete(f"/api/ws/{slug}/approvals/always/{'A' * 16}").status_code == 422


def test_delete_with_busy_lock_is_409(client, ws, monkeypatch):
    hm = ws / ".hivemind"
    monkeypatch.setattr(approvals, "LOCK_WAIT_S", 0.1)
    approvals.remember(hm, "Bash", "git status")
    slug = find_entry(ws).slug
    lock = approvals.queue_dir(hm) / "always.lock"
    lock.write_text("held", encoding="utf-8")
    rid = approvals.rule_id("Bash\ngit status")
    r = client.delete(f"/api/ws/{slug}/approvals/always/{rid}")
    lock.unlink()
    assert r.status_code == 409
    assert r.json()["detail"] == "Another change to the saved approvals is in progress. Try again."
    assert approvals.remembered(hm, "Bash", "git status")


def test_always_answer_with_busy_lock_says_it_was_not_saved(client, ws, monkeypatch):
    hm = ws / ".hivemind"
    monkeypatch.setattr(approvals, "LOCK_WAIT_S", 0.1)
    rid = approvals.request(hm, {"tool": "Bash", "detail": "git push"})
    slug = find_entry(ws).slug
    lock = approvals.queue_dir(hm) / "always.lock"
    lock.write_text("held", encoding="utf-8")
    r = client.post(f"/api/ws/{slug}/approvals/{rid}", json={"decision": "approve", "always": True})
    lock.unlink()
    assert r.status_code == 200
    assert r.json()["message"] == "Approved this time. The Always rule was not saved; choose Always again next time."
    assert (approvals.queue_dir(hm) / "decided" / f"{rid}.json").exists()
    assert not approvals.remembered(hm, "Bash", "git push")


def test_auto_post_validation(client):
    assert client.post("/api/approvals/auto", json={"on": True, "hours": 100}).status_code == 422
    assert client.post("/api/approvals/auto", json={"on": True, "hours": "nan"}).status_code == 422
    assert client.post("/api/approvals/auto", json={"on": True, "hours": 0.1}).status_code == 422
    assert client.post("/api/approvals/auto", json={"on": True, "extra": 1}).status_code == 422
    assert not approvals.auto_on()


def test_auto_post_on_and_off(client):
    r = client.post("/api/approvals/auto", json={"on": True, "hours": 72})
    assert r.status_code == 200
    body = r.json()
    assert body["on"] is True
    assert abs(body["until"] - (time.time() + 72 * 3600)) < 2
    assert client.get("/api/approvals/auto").json() == body
    off = client.post("/api/approvals/auto", json={"on": False})
    assert off.status_code == 200 and off.json() == {"on": False, "until": 0.0}
    assert not approvals.auto_on()


@pytest.mark.parametrize(
    "build",
    [
        lambda now: {"until": 1e300},
        lambda now: {"until": "inf"},
        lambda now: '{"until": Infinity}',
        lambda now: {"until": now + 73 * 3600},
        lambda now: {"until": now + 71 * 3600},
        lambda now: {"until": True},
        lambda now: [],
        lambda now: "garbage",
    ],
)
def test_auto_get_matches_the_reader(client, build):
    _write_auto(build(time.time()))
    r = client.get("/api/approvals/auto")
    assert r.status_code == 200
    assert r.json()["on"] == approvals.auto_on()


def test_all_routes_need_the_token_and_host(client, ws):
    slug = find_entry(ws).slug
    rid = "0" * 16
    calls = [
        ("get", f"/api/ws/{slug}/approvals/always"),
        ("delete", f"/api/ws/{slug}/approvals/always/{rid}"),
        ("get", "/api/approvals/auto"),
        ("post", "/api/approvals/auto"),
    ]
    for method, path in calls:
        kw = {"json": {"on": False}} if method == "post" else {}
        assert client.request(method, path, headers={"Authorization": ""}, **kw).status_code == 401
        assert client.request(method, path, headers={"Host": "evil.example"}, **kw).status_code == 421
