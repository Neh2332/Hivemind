from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from hivemind import ambient, approvals, autopilot, beads, resume
from hivemind.agent.session import ChatError, ChatRefused
from hivemind.registry import find_entry
from hivemind.server import autopilot_api
from hivemind.server.app import create_app

TOKEN = "t" * 40


class Bd:
    def __init__(self) -> None:
        self.ready = [{"id": "bd-1", "title": "First", "priority": 1, "status": "open"}]
        self.closed = 0

    def issues(self) -> list[dict]:
        return self.ready + [{"id": f"bd-c{i}", "title": "c", "priority": 2, "status": "closed"} for i in range(self.closed)]


@pytest.fixture
def bd(ws, monkeypatch) -> Bd:
    fake = Bd()
    (ws / ".beads").mkdir(exist_ok=True)
    monkeypatch.setattr(beads, "bd_exe", lambda: "bd")
    monkeypatch.setattr(beads, "ready", lambda root, limit=50: beads.Result(True, list(fake.ready)))
    monkeypatch.setattr(beads, "issues", lambda root, include_closed=True, limit=500: beads.Result(True, fake.issues()))
    return fake


@pytest.fixture
def app():
    return create_app(TOKEN, extra_hosts=("testserver",))


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


@pytest.fixture
def term(app, ws, slug):
    chat = app.state.chats.get_or_create(slug, ws)
    chat.sent = []

    def submit(text: str) -> None:
        if chat.refused:
            raise ChatRefused(chat.refused)
        chat.last_hm_write = time.monotonic()
        chat.sent.append(text)

    async def send(text: str, attachments=(), mode: str = "start", item_id=None) -> None:
        submit(text)

    async def send_or_queue(text: str) -> None:
        await chat.send(text, mode="start")

    chat.send = send
    chat.send_or_queue = send_or_queue
    return chat


def event(ws: Path, etype: str, n: int, tail: str = "", agent: str = "manager") -> None:
    ev = {"ts": f"2026-11-12T15:00:{n:02d}Z", "type": etype, "agent": agent, "detail": tail[:160], "tail": tail}
    with open(ws / ".hivemind" / "events.jsonl", "a", encoding="utf-8") as fh:
        fh.write(json.dumps(ev) + "\n")


def fire(client: TestClient, app, slug: str, *topics: str) -> None:
    async def go() -> None:
        app.state.hub.broadcast(slug, set(topics) or {"events"})
        await asyncio.sleep(0)
        found = autopilot_api.drivers(app).get(slug)
        while found is not None and found.tasks:
            await asyncio.gather(*list(found.tasks), return_exceptions=True)

    client.portal.call(go)


def turn(client, app, ws, slug, n: int, tail: str) -> None:
    found = app.state.chats.get(slug)
    if found is not None:
        found.last_hm_write = 0.0
    event(ws, "prompt", n)
    event(ws, "stop", n + 1, tail)
    fire(client, app, slug)


def test_start_refuses_while_the_chat_is_refused_and_needs_beads(client, slug, ws, app, term, monkeypatch):
    term.refuse("Claude Code reported a key source.")
    r = client.post(f"/api/ws/{slug}/autopilot/start")
    assert r.status_code == 409 and r.json()["detail"] == "Claude Code reported a key source."
    assert client.get(f"/api/ws/{slug}/autopilot").json()["terminal"] is False
    term.clear_error()
    monkeypatch.setattr(beads, "bd_exe", lambda: None)
    r = client.post(f"/api/ws/{slug}/autopilot/start")
    assert r.status_code == 409 and r.json()["detail"] == "Beads is not set up in this workspace."
    assert client.post(f"/api/ws/{slug}/autopilot/start", json={"max_loops": 0}).status_code == 422
    assert client.post(f"/api/ws/{slug}/autopilot/start", json={"max_per_hour": 121}).status_code == 422


def test_a_refused_send_is_not_marked_as_sent(client, app, slug, ws, term, bd):
    body = client.post(f"/api/ws/{slug}/autopilot/start").json()
    assert body["sent_this_hour"] == 1 and len(term.sent) == 1
    bd.closed = 1
    term.refuse("Claude Code reported a key source.")
    turn(client, app, ws, slug, 10, "AUTOPILOT: continue")
    state = autopilot.load(ws)
    assert len(term.sent) == 1 and autopilot.sent_this_hour(state, autopilot_api._now()) == 1
    assert state["state"] == "waiting" and state["last_reason"] == "Claude Code reported a key source."


def test_a_send_that_fails_after_hand_off_is_not_marked_as_sent(client, app, slug, ws, term, bd):
    body = client.post(f"/api/ws/{slug}/autopilot/start").json()
    assert body["sent_this_hour"] == 1 and len(term.sent) == 1
    bd.closed = 1

    async def fail(text: str, **kw) -> None:
        raise ChatError("Too many terminals open (8). Close one first.")

    term.send = fail
    turn(client, app, ws, slug, 10, "AUTOPILOT: continue")
    state = autopilot.load(ws)
    assert len(term.sent) == 1 and autopilot.sent_this_hour(state, autopilot_api._now()) == 1
    assert state["state"] == "waiting" and state["last_reason"] == "Too many terminals open (8). Close one first."


def test_needs_token(app, slug):
    with TestClient(app) as c:
        assert c.get(f"/api/ws/{slug}/autopilot").status_code == 401


def test_get_default(client, slug):
    body = client.get(f"/api/ws/{slug}/autopilot").json()
    assert body["state"] == "off" and body["breaker"] == "closed" and body["terminal"] is True


def test_first_prompt_sent_when_idle(client, slug, ws, term, bd):
    body = client.post(f"/api/ws/{slug}/autopilot/start", json={"max_loops": 10}).json()
    assert term.sent == [autopilot.prompt()]
    assert body["state"] == "running" and body["on"] and body["terminal"] is True and body["max_loops"] == 10
    assert body["sent_this_hour"] == 1
    assert ambient.load(ws)["top_task"]["id"] == "bd-1"


def test_waits_for_a_busy_claude(client, app, slug, ws, term, bd):
    event(ws, "prompt", 1)
    body = client.post(f"/api/ws/{slug}/autopilot/start").json()
    assert term.sent == [] and body["state"] == "waiting"
    event(ws, "stop", 2, "user turn without status")
    fire(client, app, slug)
    state = autopilot.load(ws)
    assert term.sent == [autopilot.prompt()] and state["loops"] == 0 and state["missing_status"] == 0


def test_continue_with_progress_sends_again(client, app, slug, ws, term, bd):
    client.post(f"/api/ws/{slug}/autopilot/start")
    (ws / "new.txt").write_text("x", encoding="utf-8")
    turn(client, app, ws, slug, 10, "did it\nAUTOPILOT: continue")
    state = autopilot.load(ws)
    assert len(term.sent) == 2 and state["loops"] == 1 and state["no_progress"] == 0 and state["state"] == "running"
    assert state["last_status"] == "AUTOPILOT: continue"
    fire(client, app, slug)
    assert len(term.sent) == 2


def test_done_with_empty_ready_list(client, app, slug, ws, term, bd):
    client.post(f"/api/ws/{slug}/autopilot/start")
    bd.ready = []
    bd.closed = 1
    turn(client, app, ws, slug, 10, "AUTOPILOT: done")
    body = client.get(f"/api/ws/{slug}/autopilot").json()
    assert body["state"] == "done" and not body["on"] and len(term.sent) == 1
    assert slug not in autopilot_api.drivers(app)
    assert "top_task" not in ambient.load(ws)


def test_three_turns_without_progress_open_the_breaker(client, app, slug, ws, term, bd):
    client.post(f"/api/ws/{slug}/autopilot/start")
    for i in range(3):
        turn(client, app, ws, slug, 10 + 2 * i, "AUTOPILOT: continue")
    state = autopilot.load(ws)
    assert state["breaker"] == "open" and state["state"] == "open" and len(term.sent) == 3
    turn(client, app, ws, slug, 20, "AUTOPILOT: continue")
    assert len(term.sent) == 3
    r = client.post(f"/api/ws/{slug}/autopilot/start")
    assert r.status_code == 409
    body = client.post(f"/api/ws/{slug}/autopilot/reset").json()
    assert body["breaker"] == "closed" and body["state"] == "off" and body["loops"] == 0


def test_pending_approval_waits_then_sends(client, app, slug, ws, term, bd, monkeypatch):
    client.post(f"/api/ws/{slug}/autopilot/start")
    pending = [{"id": "x"}]
    monkeypatch.setattr(approvals, "pending", lambda hm: list(pending))
    bd.closed = 1
    turn(client, app, ws, slug, 10, "AUTOPILOT: continue")
    state = autopilot.load(ws)
    assert state["state"] == "waiting" and "approval" in state["last_reason"] and len(term.sent) == 1
    pending.clear()
    term.last_hm_write = 0.0
    fire(client, app, slug, "approvals")
    assert len(term.sent) == 2 and autopilot.load(ws)["state"] == "running"


def test_a_fresh_hivemind_write_makes_autopilot_wait(client, app, slug, ws, term, bd):
    client.post(f"/api/ws/{slug}/autopilot/start")
    assert len(term.sent) == 1
    bd.closed = 1
    event(ws, "prompt", 10)
    event(ws, "stop", 11, "AUTOPILOT: continue")
    term.last_hm_write = time.monotonic() - 1
    fire(client, app, slug)
    state = autopilot.load(ws)
    assert len(term.sent) == 1 and state["state"] == "waiting"
    assert state["last_reason"] == "Waiting: text was just sent to Claude."
    timer = autopilot_api.drivers(app)[slug].timer
    assert timer is not None and not timer.cancelled()

    async def remaining() -> float:
        return timer.when() - asyncio.get_running_loop().time()

    assert resume.QUIET_S - 1 < client.portal.call(remaining) <= resume.QUIET_S


def test_an_old_hivemind_write_does_not_stop_autopilot(client, app, slug, ws, term, bd):
    client.post(f"/api/ws/{slug}/autopilot/start")
    bd.closed = 1
    term.last_hm_write = time.monotonic() - resume.QUIET_S - 1
    event(ws, "prompt", 10)
    event(ws, "stop", 11, "AUTOPILOT: continue")
    fire(client, app, slug)
    assert len(term.sent) == 2 and autopilot.load(ws)["state"] == "running"


def test_autopilot_uses_claim(client, app, slug, ws, term, bd):
    calls: list[float] = []

    def refuse(quiet_s: float) -> bool:
        calls.append(quiet_s)
        return False

    term.claim = refuse
    body = client.post(f"/api/ws/{slug}/autopilot/start").json()
    assert calls == [resume.QUIET_S] and term.sent == []
    assert body["state"] == "waiting" and body["last_reason"] == "Waiting: text was just sent to Claude."
    del term.claim
    fire(client, app, slug)
    assert term.sent == [autopilot.prompt()] and time.monotonic() - term.last_hm_write < resume.QUIET_S


def test_paused_workspace_waits(client, app, slug, ws, term, bd):
    (ws / ".hivemind" / "state.json").write_text('{"paused": true}', encoding="utf-8")
    body = client.post(f"/api/ws/{slug}/autopilot/start").json()
    assert body["state"] == "waiting" and "paused" in body["last_reason"] and term.sent == []


def test_hourly_limit_waits(client, app, slug, ws, term, bd):
    client.post(f"/api/ws/{slug}/autopilot/start", json={"max_per_hour": 1})
    bd.closed = 1
    turn(client, app, ws, slug, 10, "AUTOPILOT: continue")
    state = autopilot.load(ws)
    assert state["state"] == "waiting" and "this hour" in state["last_reason"] and len(term.sent) == 1
    assert autopilot_api.drivers(app)[slug].timer is not None


def test_a_closed_chat_stops(client, app, slug, ws, term, bd):
    client.post(f"/api/ws/{slug}/autopilot/start")
    term.closed = True
    fire(client, app, slug)
    state = autopilot.load(ws)
    assert state["state"] == "stopped" and not state["on"]


def test_stop_route(client, app, slug, ws, term, bd):
    client.post(f"/api/ws/{slug}/autopilot/start")
    body = client.post(f"/api/ws/{slug}/autopilot/stop").json()
    assert body["state"] == "stopped" and not body["on"] and body["last_reason"] == "Stopped by you."
    assert slug not in autopilot_api.drivers(app)
    turn(client, app, ws, slug, 10, "AUTOPILOT: continue")
    assert len(term.sent) == 1


def test_get_after_restart_stops_a_stale_run(client, slug, ws):
    state = autopilot.start(autopilot.default_state(), autopilot_api._now())
    autopilot.save(ws, state)
    body = client.get(f"/api/ws/{slug}/autopilot").json()
    assert body["state"] == "stopped" and not body["on"]


def test_read_turns_and_error_line(ws):
    assert autopilot_api.read_turns(ws) == (None, True)
    event(ws, "stop", 1, "a")
    event(ws, "prompt", 2, agent="intern")
    last, idle = autopilot_api.read_turns(ws)
    assert last["ts"].endswith("01Z") and idle
    event(ws, "prompt", 3)
    assert autopilot_api.read_turns(ws)[1] is False
    assert autopilot_api.error_line("ok\nError: one\nerror: two\nfine") == "error: two"
    assert autopilot_api.error_line("no errors here") == ""


def test_read_turns_past_a_long_turn(ws):
    event(ws, "prompt", 1)
    filler = json.dumps({"ts": "2026-11-12T15:00:02Z", "type": "tool", "agent": "manager", "detail": "x" * 900})
    with open(ws / ".hivemind" / "events.jsonl", "a", encoding="utf-8") as fh:
        fh.write((filler + "\n") * 100)
    assert autopilot_api.read_turns(ws) == (None, False)
    assert autopilot_api.read_turns(ws, 1024)[1] is False
    with open(ws / ".hivemind" / "events.jsonl", "a", encoding="utf-8") as fh:
        fh.write((filler + "\n") * 1200)
    assert autopilot_api.read_turns(ws) == (None, False)


def test_second_start_does_not_send_twice(client, slug, ws, term, bd):
    client.post(f"/api/ws/{slug}/autopilot/start")
    body = client.post(f"/api/ws/{slug}/autopilot/start").json()
    assert term.sent == [autopilot.prompt()]
    assert body["state"] == "running" and body["sent_this_hour"] == 1
