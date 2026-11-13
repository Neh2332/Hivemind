from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from hivemind import watch
from hivemind.registry import find_entry
from hivemind.server.app import create_app
from hivemind.server.hub import keep, topics_for

TOKEN = "t" * 40


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def hm(ws):
    return ws / ".hivemind"


def test_watch_notes_list(client, ws, slug):
    h = hm(ws)
    assert watch.write_note(h, "w-a-1234", "reuse the fixture", rule="manager", source="manager")
    assert watch.write_note(h, "dev", "read the error", rule="repeat_fail", source="rule")
    url = f"/api/ws/{slug}/watch/notes"
    all_notes = client.get(url).json()
    assert all_notes["enabled"] is True and all_notes["pending"] == 2
    assert [n["text"] for n in all_notes["notes"]] == ["read the error", "reuse the fixture"]
    note = all_notes["notes"][1]
    assert note["status"] == "queued" and note["target"] == "w-a-1234" and note["source"] == "manager"
    assert set(note) == {"id", "ts", "status", "target", "rule", "source", "task", "text"}
    by_agent = client.get(url, params={"agent": "dev"}).json()
    assert [n["text"] for n in by_agent["notes"]] == ["read the error"] and by_agent["pending"] == 1
    assert len(client.get(url, params={"limit": 1}).json()["notes"]) == 1
    watch.set_enabled(h, False)
    assert client.get(url).json()["enabled"] is False
    for params in ({"agent": "a b"}, {"agent": "x" * 81}, {"limit": 0}, {"limit": 501}):
        assert client.get(url, params=params).status_code == 422, params


def test_watch_notes_reads_old_log_entries_with_wave_fields(client, ws, slug):
    h = hm(ws)
    watch.log(h, {"ts": 1.0, "id": "n1", "status": "delivered", "target": "dev", "rule": "manager", "source": "manager",
                  "task": 3, "wave": "0001-a", "unit": "api", "text": "old note"})
    notes = client.get(f"/api/ws/{slug}/watch/notes", params={"limit": 1}).json()["notes"]
    assert notes[0]["text"] == "old note" and notes[0]["task"] == 3 and "wave" not in notes[0]


def test_watch_enabled_switch(client, ws, slug):
    h = hm(ws)
    url = f"/api/ws/{slug}/watch/enabled"
    res = client.post(url, json={"enabled": False})
    assert res.status_code == 200
    assert res.json() == {"ok": True, "enabled": False, "message": "The watcher is off."}
    assert watch.enabled(h) is False
    assert client.get(f"/api/ws/{slug}/watch/notes").json()["enabled"] is False
    res = client.post(url, json={"enabled": True})
    assert res.json() == {"ok": True, "enabled": True, "message": "The watcher is on."}
    assert watch.enabled(h) is True


@pytest.mark.parametrize("body", [{}, {"enabled": "false"}, {"enabled": 0}, {"enabled": None}, {"on": True}])
def test_watch_enabled_needs_a_real_bool(client, ws, slug, body):
    res = client.post(f"/api/ws/{slug}/watch/enabled", json=body)
    assert res.status_code == 422, body
    assert watch.enabled(hm(ws)) is True


def test_watch_enabled_reports_the_env_override(client, ws, slug, monkeypatch):
    monkeypatch.setenv("HIVEMIND_NO_WATCH", "1")
    res = client.post(f"/api/ws/{slug}/watch/enabled", json={"enabled": True})
    assert res.status_code == 200
    body = res.json()
    assert body["enabled"] is False and "HIVEMIND_NO_WATCH" in body["message"]


def test_watch_enabled_unknown_workspace(client):
    assert client.post("/api/ws/no-such-ws/watch/enabled", json={"enabled": False}).status_code == 404


def test_watch_routes_need_the_token(ws, slug):
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        assert c.get(f"/api/ws/{slug}/watch/notes").status_code == 401
        assert c.post(f"/api/ws/{slug}/watch/enabled", json={"enabled": False}).status_code == 401
    assert watch.enabled(hm(ws)) is True


def test_old_wave_files_reach_no_topic():
    assert topics_for({"C:/w/.hivemind/waves/0001-x.json"}) == set()
    assert topics_for({"C:/w/.hivemind/watch/log.jsonl"}) == {"watch"}
    assert topics_for({"C:/w/.hivemind/watch/config.json"}) == {"watch"} and keep("C:/w/.hivemind/watch/config.json")
    assert topics_for({"C:/w/.hivemind/watch/inbox/dev-0a1b2c3d/1762814400123-manager-a1b2c3.json"}) == {"watch"}


def test_keep_ignores_noise():
    for p in ("C:/w/.hivemind/watch/state/a-x.json", "C:\\w\\.hivemind\\watch\\state\\m-y.json",
              "C:/w/.hivemind/watch/inbox/k/.claimed-1-x.json"):
        assert not keep(p), p
    assert keep("C:/w/.hivemind/watch/log.jsonl")
