from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path

import pytest
from conftest import git
from fastapi.testclient import TestClient
from test_server_autopilot import FakeSession

from hivemind import accounts, approvals, autopilot, resume, uiprefs
from hivemind.registry import find_entry
from hivemind.server import resume_api, terms, terms_api
from hivemind.server.app import create_app

TOKEN = "t" * 40
SID = "3c6d66d1-531d-4b1e-8117-a9001c12c568"
LIMIT_TEXT = "You've hit your session limit · resets 3pm (Europe/London)"
GAP = 3720


class Clock:
    def __init__(self) -> None:
        self.now = time.time()
        self.mono = time.monotonic()
        self.stop_ts: str | None = None


@pytest.fixture(autouse=True)
def quick_gap(monkeypatch):
    monkeypatch.setattr(resume, "ESC_GAP_S", 0.01)


@pytest.fixture
def clock(monkeypatch) -> Clock:
    c = Clock()
    monkeypatch.setattr(resume_api, "_now", lambda: c.now)
    monkeypatch.setattr(resume_api, "_mono", lambda: c.mono)
    return c


def quiet(session: FakeSession) -> FakeSession:
    session.last_output = time.monotonic() - 100
    return session


@pytest.fixture
def app():
    return create_app(TOKEN, extra_hosts=("testserver",))


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c
        app.state.terms.close_all()


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


@pytest.fixture
def term(app, ws, slug) -> FakeSession:
    session = quiet(FakeSession(slug, ws))
    app.state.terms.sessions[session.id] = session
    return session


def iso(epoch: float) -> str:
    return resume_api._iso(epoch)


def stop(clock: Clock) -> str:
    if clock.stop_ts is None:
        clock.stop_ts = iso(clock.now - 5)
    return clock.stop_ts


def chat_state(ws: Path, session, clock: Clock, text: str | None = LIMIT_TEXT, **fields) -> None:
    rec = {"term": session.id, "session_id": SID, "busy": False, "attention": None, "ts": iso(clock.now)}
    if text is not None:
        rec["limit"] = {"ts": stop(clock), "error": "rate_limit", "text": text}
    rec.update(fields)
    path = ws / ".hivemind" / "chat" / f"{session.id}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(rec), encoding="utf-8")


def usage(ws: Path, term, clock: Clock, five: float | None = 3600, pct: float = 100) -> None:
    rate = {"five_hour": {"used_percentage": pct, "resets_at": clock.now + five}} if five is not None else {}
    path = ws / ".hivemind" / "usage" / f"{term.id}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"v": 1, "term": term.id, "received_at": clock.now, "rate_limits": rate}), encoding="utf-8")


def event(ws: Path, kind: str, ts: str, agent: str = "manager") -> None:
    with open(ws / ".hivemind" / "events.jsonl", "a", encoding="utf-8") as fh:
        fh.write(json.dumps({"ts": ts, "type": kind, "agent": agent}) + "\n")


def settle(client: TestClient, app) -> None:
    async def go() -> None:
        await asyncio.sleep(0)
        found = app.state.resumer
        while found.tasks:
            await asyncio.gather(*list(found.tasks), return_exceptions=True)

    client.portal.call(go)


def fire(client: TestClient, app, slug: str, *topics: str) -> None:
    async def go() -> None:
        app.state.hub.broadcast(slug, set(topics) or {"chat"})

    client.portal.call(go)
    settle(client, app)


def armed(client, app, ws, slug, term, clock, **kw) -> dict:
    chat_state(ws, term, clock, **kw)
    usage(ws, term, clock)
    fire(client, app, slug, "chat")
    state = resume.load(ws)
    assert state["state"] == "armed", state
    return state


def due(clock: Clock, state: dict) -> None:
    clock.now = state["due"] + 1


def paste(text: str) -> str:
    return "\x1b[200~" + text + "\x1b[201~\r"


def test_a_chat_limit_arms_the_schedule(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    assert state["window"] == "five_hour" and state["due"] == state["resets_at"] + 120 and state["stop_ts"] == stop(clock)
    assert state["term"] == term.id and state["session_id"] == SID and state["text"] == LIMIT_TEXT
    body = client.get(f"/api/ws/{slug}/resume").json()
    assert body["state"] == "armed" and body["due"] == state["due"] and body["on"] is True and body["terminal"] is True
    assert term.raw == [] and slug in app.state.resumer.timers


def test_due_and_quiet_sends_the_message_once(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)
    fire(client, app, slug, "events")
    assert term.raw == ["\x1b", paste(resume.MESSAGE)] and term.sent == [resume.MESSAGE]
    after = resume.load(ws)
    assert after["state"] == "sent" and after["sent_for"] == state["resets_at"] and after["sent_at"] == clock.now
    fire(client, app, slug, "chat")
    fire(client, app, slug, "events")
    assert len(term.raw) == 2


def test_a_relaunched_terminal_gets_the_message_without_escape(client, app, slug, ws, term, clock):
    state = {**resume.default_state(), "state": "armed", "stop_ts": stop(clock), "session_id": SID, "term": "aaaaaaaaaaaa",
             "window": "five_hour", "resets_at": clock.now - 200, "due": clock.now - 80}
    resume.save(ws, state)
    chat_state(ws, term, clock, text=None, source="resume")
    fire(client, app, slug, "chat")
    assert term.raw == [paste(resume.MESSAGE)]
    assert resume.load(ws)["state"] == "sent"


def test_not_due_sends_nothing_and_keeps_a_timer(client, app, slug, ws, term, clock):
    armed(client, app, ws, slug, term, clock)
    clock.now += 60
    fire(client, app, slug, "events")
    assert term.raw == [] and slug in app.state.resumer.timers
    assert resume.load(ws)["state"] == "armed"


def pending_approval(monkeypatch, term, clock, ws):
    rows = [{"id": "x"}]
    monkeypatch.setattr(approvals, "pending", lambda hm: list(rows))
    return rows.clear


def pause(monkeypatch, term, clock, ws):
    path = ws / ".hivemind" / "state.json"
    path.write_text('{"paused": true}', encoding="utf-8")
    return lambda: path.write_text('{"paused": false}', encoding="utf-8")


def recent_output(monkeypatch, term, clock, ws):
    term.last_output = clock.mono

    def clear() -> None:
        clock.mono += 10

    return clear


def recent_input(monkeypatch, term, clock, ws):
    term.last_input = clock.mono

    def clear() -> None:
        clock.mono += 10

    return clear


def busy(monkeypatch, term, clock, ws):
    chat_state(ws, term, clock, busy=True)
    return lambda: chat_state(ws, term, clock, busy=False)


def not_started(monkeypatch, term, clock, ws):
    chat_state(ws, term, clock, term="bbbbbbbbbbbb")
    return lambda: chat_state(ws, term, clock)


@pytest.mark.parametrize("hold, reason", [
    (pending_approval, resume.APPROVAL_REASON),
    (pause, resume.PAUSED_REASON),
    (recent_output, resume.QUIET_REASON),
    (recent_input, resume.QUIET_REASON),
    (busy, resume.NOT_READY_REASON),
    (not_started, resume.NOT_READY_REASON),
])
def test_a_closed_gate_waits_with_its_reason_then_sends(client, app, slug, ws, term, clock, monkeypatch, hold, reason):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)
    release = hold(monkeypatch, term, clock, ws)
    fire(client, app, slug, "events")
    waiting = resume.load(ws)
    assert term.raw == [] and waiting["state"] == "armed" and waiting["reason"] == reason
    assert slug in app.state.resumer.timers
    assert client.get(f"/api/ws/{slug}/resume").json()["reason"] == reason
    release()
    fire(client, app, slug, "events")
    after = resume.load(ws)
    assert term.raw == ["\x1b", paste(resume.MESSAGE)] and after["state"] == "sent" and after["reason"] == ""


def test_no_terminal_waits_for_the_claude_tab(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)
    app.state.terms.sessions.pop(term.id)
    client.portal.call(app.state.resumer.wake, slug)
    waiting = resume.load(ws)
    assert waiting["state"] == "armed" and waiting["reason"] == resume.NO_TERMINAL_REASON and term.raw == []
    assert client.get(f"/api/ws/{slug}/resume").json()["terminal"] is False


def test_typing_after_the_stop_skips(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    assert client.post(f"/api/terminals/{term.id}/input", json={"data": "hello"}).json()["ok"]
    assert term.last_typed > 0
    due(clock, state)
    fire(client, app, slug, "events")
    skipped = resume.load(ws)
    assert skipped["state"] == "skipped" and skipped["reason"] == resume.TYPED_REASON
    assert term.raw == ["hello"]


def test_a_lone_escape_does_not_skip(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    assert client.post(f"/api/terminals/{term.id}/input", json={"data": "\x1b"}).json()["ok"]
    assert term.last_typed == 0.0 and term.last_input > 0
    due(clock, state)
    fire(client, app, slug, "events")
    assert resume.load(ws)["state"] == "armed" and resume.load(ws)["reason"] == resume.QUIET_REASON
    clock.mono += 10
    fire(client, app, slug, "events")
    assert resume.load(ws)["state"] == "sent"
    assert term.raw == ["\x1b", "\x1b", paste(resume.MESSAGE)]


def test_submitting_through_the_input_route_counts_as_typing(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    assert client.post(f"/api/terminals/{term.id}/input", json={"data": "", "submit": True}).json()["ok"]
    due(clock, state)
    fire(client, app, slug, "events")
    assert resume.load(ws)["state"] == "skipped"


def test_the_terminal_socket_counts_typing_too(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    with client.websocket_connect(f"/api/terminals/{term.id}/io?token={TOKEN}") as s:
        s.receive_json()
        s.send_json({"t": "i", "d": "\x1b[<64;10;5M"})
        s.send_json({"t": "i", "d": "go"})
        for _ in range(100):
            if term.last_typed:
                break
            time.sleep(0.02)
    assert term.last_typed > 0
    due(clock, state)
    fire(client, app, slug, "events")
    assert resume.load(ws)["state"] == "skipped"


def test_a_manager_prompt_after_the_stop_skips(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    event(ws, "prompt", iso(clock.now + 1))
    due(clock, state)
    fire(client, app, slug, "events")
    skipped = resume.load(ws)
    assert skipped["state"] == "skipped" and skipped["reason"] == resume.MOVED_REASON and term.raw == []
    assert slug not in app.state.resumer.timers


def test_a_subagent_event_does_not_skip(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    event(ws, "stop", iso(clock.now + 1), agent="dev")
    due(clock, state)
    fire(client, app, slug, "events")
    assert resume.load(ws)["state"] == "sent"


def test_the_switch_off_arms_nothing_and_on_arms_and_sends(client, app, slug, ws, term, clock):
    assert client.get("/api/resume/settings").json() == {"on": True}
    assert client.post("/api/resume/settings", json={"on": False}).json() == {"on": False}
    assert uiprefs.ui_prefs()["auto_continue"] is False
    chat_state(ws, term, clock)
    usage(ws, term, clock)
    fire(client, app, slug, "chat")
    assert resume.load(ws)["state"] == "idle" and term.raw == []
    assert client.post("/api/resume/settings", json={"on": True}).json() == {"on": True}
    settle(client, app)
    state = resume.load(ws)
    assert state["state"] == "armed" and uiprefs.ui_prefs()["auto_continue"] is True
    due(clock, state)
    fire(client, app, slug, "events")
    assert term.raw == ["\x1b", paste(resume.MESSAGE)]


def test_switching_off_keeps_the_schedule_and_sends_nothing(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    client.post("/api/resume/settings", json={"on": False})
    due(clock, state)
    fire(client, app, slug, "events")
    assert term.raw == [] and resume.load(ws)["state"] == "armed"
    assert client.get(f"/api/ws/{slug}/resume").json()["on"] is False


@pytest.mark.parametrize("body", [{"on": "yes"}, {"on": 1}, {"on": None}, {}, {"on": True, "extra": 1}])
def test_settings_body_is_strict(client, body):
    assert client.post("/api/resume/settings", json=body).status_code == 422


def test_cancel_turns_an_armed_schedule_into_skipped(client, app, slug, ws, term, clock):
    armed(client, app, ws, slug, term, clock)
    body = client.post(f"/api/ws/{slug}/resume/cancel").json()
    assert body["state"] == "skipped" and body["reason"] == "Cancelled by you." and body["on"] is True
    assert slug not in app.state.resumer.timers
    assert resume.load(ws)["state"] == "skipped"
    fire(client, app, slug, "chat")
    assert resume.load(ws)["state"] == "skipped"


def test_cancel_leaves_other_states_alone(client, slug, ws):
    body = client.post(f"/api/ws/{slug}/resume/cancel").json()
    assert body["state"] == "idle" and body["reason"] == ""
    assert not (ws / ".hivemind" / "resume.json").exists()


@pytest.fixture
def stub_terminal(monkeypatch):
    monkeypatch.setattr(terms, "manager_argv", lambda root, **kw: [sys.executable, "-c", "pass"])
    monkeypatch.setattr(terms.TermSession, "start", lambda self: None)
    monkeypatch.setattr(terms_api, "_provision", lambda root: None)


def stored(ws, clock) -> None:
    resume.save(ws, {**resume.default_state(), "state": "armed", "stop_ts": stop(clock), "session_id": SID, "term": "aaaaaaaaaaaa",
                     "window": "five_hour", "resets_at": clock.now + 100, "due": clock.now + 220})


def test_a_fresh_chat_cancels_the_schedule(client, slug, ws, clock, stub_terminal):
    stored(ws, clock)
    assert client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager", "fresh": True}).status_code == 201
    state = resume.load(ws)
    assert state["state"] == "skipped" and state["reason"] == resume.OTHER_CHAT


def test_another_past_chat_cancels_the_schedule(client, slug, ws, clock, stub_terminal):
    stored(ws, clock)
    other = "11111111-2222-3333-4444-555555555555"
    assert client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager", "session_id": other}).status_code == 201
    assert resume.load(ws)["state"] == "skipped"


def test_the_same_chat_keeps_the_schedule(client, slug, ws, clock, stub_terminal):
    stored(ws, clock)
    assert client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager", "session_id": SID}).status_code == 201
    assert resume.load(ws)["state"] == "armed"


def test_a_plain_resume_keeps_the_schedule(client, slug, ws, clock, stub_terminal):
    stored(ws, clock)
    assert client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager"}).status_code == 201
    assert resume.load(ws)["state"] == "armed"


def test_a_fresh_request_on_a_running_manager_keeps_the_schedule(client, slug, ws, term, clock, stub_terminal):
    stored(ws, clock)
    assert client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager", "fresh": True}).status_code == 201
    assert resume.load(ws)["state"] == "armed"


def test_an_account_switch_makes_the_schedule_due_at_once(client, app, slug, ws, term, clock):
    term.account = "work"
    state = armed(client, app, ws, slug, term, clock)
    assert state["account"] == "work" and state["due"] > clock.now
    fresh = quiet(FakeSession(slug, ws))
    fresh.account = "personal"
    app.state.terms.sessions.pop(term.id)
    app.state.terms.sessions[fresh.id] = fresh
    chat_state(ws, fresh, clock, text=None)
    fire(client, app, slug, "chat")
    assert fresh.raw == [paste(resume.MESSAGE)]
    assert resume.load(ws)["state"] == "sent"


def test_autopilot_adds_its_suffix(client, app, slug, ws, term, clock):
    resume_state = armed(client, app, ws, slug, term, clock)
    autopilot.save(ws, {**autopilot.default_state(), "on": True, "state": "running"})
    due(clock, resume_state)
    fire(client, app, slug, "events")
    assert term.sent == [resume.MESSAGE + "\n\n" + autopilot.AUTOPILOT_SUFFIX]
    assert term.raw[-1].endswith(autopilot.AUTOPILOT_SUFFIX + "\x1b[201~\r")


def test_a_missing_prompt_after_sending_fails_after_a_minute(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)
    fire(client, app, slug, "events")
    assert resume.load(ws)["state"] == "sent" and slug in app.state.resumer.timers
    clock.now += 30
    fire(client, app, slug, "events")
    assert resume.load(ws)["state"] == "sent"
    clock.now += 31
    fire(client, app, slug, "events")
    failed = resume.load(ws)
    assert failed["state"] == "failed" and failed["reason"] == resume.FAIL_REASON
    assert slug not in app.state.resumer.timers
    assert client.get(f"/api/ws/{slug}/resume").json()["state"] == "failed"


def test_a_prompt_after_sending_keeps_the_sent_state(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)
    fire(client, app, slug, "events")
    event(ws, "prompt", iso(clock.now))
    clock.now += 70
    fire(client, app, slug, "events")
    assert resume.load(ws)["state"] == "sent"
    assert slug not in app.state.resumer.timers


def test_a_busy_claude_after_sending_keeps_the_sent_state(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)
    fire(client, app, slug, "events")
    chat_state(ws, term, clock, text=None, busy=True)
    clock.now += 70
    fire(client, app, slug, "chat")
    assert resume.load(ws)["state"] == "sent"


def test_another_chat_in_the_terminal_skips_and_types_nothing(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    chat_state(ws, term, clock, session_id="99999999-aaaa-bbbb-cccc-dddddddddddd")
    due(clock, state)
    fire(client, app, slug, "chat")
    skipped = resume.load(ws)
    assert skipped["state"] == "skipped" and skipped["reason"] == resume.OTHER_CHAT
    assert term.raw == [] and slug not in app.state.resumer.timers


def test_a_chat_without_a_session_id_yet_does_not_skip(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    chat_state(ws, term, clock, session_id="", term="bbbbbbbbbbbb")
    due(clock, state)
    fire(client, app, slug, "chat")
    waiting = resume.load(ws)
    assert waiting["state"] == "armed" and waiting["reason"] == resume.NOT_READY_REASON and term.raw == []


def test_a_failed_save_types_nothing(client, app, slug, ws, term, clock, monkeypatch):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)

    def boom(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(resume, "save", boom)
    fire(client, app, slug, "events")
    assert term.raw == [] and term.sent == []
    monkeypatch.undo()
    assert resume.load(ws)["state"] == "armed"


def escape_interrupted(term, clock, how: str) -> None:
    original = term.write

    def write(data: str) -> None:
        original(data)
        if data == "\x1b":
            if how == "input":
                term.last_input = clock.mono + 1
            else:
                term.exited = True

    term.write = write


def test_input_during_the_escape_gap_cancels_the_paste_and_rearms(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)
    escape_interrupted(term, clock, "input")
    fire(client, app, slug, "events")
    assert term.raw == ["\x1b"] and term.sent == []
    after = resume.load(ws)
    assert after["state"] == "armed" and after["reason"] == resume.QUIET_REASON
    assert after["sent_for"] == 0 and after["sent_at"] == 0 and after["due"] == state["due"]
    assert slug in app.state.resumer.timers
    del term.write
    clock.mono += 10
    term.last_hm_write -= 10
    fire(client, app, slug, "events")
    assert term.raw == ["\x1b", "\x1b", paste(resume.MESSAGE)] and resume.load(ws)["state"] == "sent"


def test_an_exit_during_the_escape_gap_cancels_the_paste_and_rearms(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)
    escape_interrupted(term, clock, "exit")
    fire(client, app, slug, "events")
    assert term.raw == ["\x1b"] and term.sent == []
    assert resume.load(ws)["state"] == "armed"


def test_a_new_terminal_counts_as_quiet_only_since_it_started(ws):
    before = time.monotonic()
    fresh = terms.TermSession("slug", ws, "manager", "Claude", ["claude"])
    assert before <= fresh.last_output <= time.monotonic()
    assert fresh.last_input == 0.0


def test_a_terminal_that_just_started_waits_for_quiet(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)
    term.last_output = clock.mono - 1
    fire(client, app, slug, "events")
    assert term.raw == [] and resume.load(ws)["reason"] == resume.QUIET_REASON


def second_workspace(tmp_path, git_isolated) -> Path:
    from hivemind.init import init_workspace

    other = tmp_path / "other"
    other.mkdir()
    git(other, "init", "-q", "-b", "main")
    git(other, "config", "user.email", "test@example.com")
    git(other, "config", "user.name", "Test")
    (other / "README.md").write_text("x\n", encoding="utf-8")
    git(other, "add", ".")
    git(other, "commit", "-q", "-m", "init")
    init_workspace(other, template="software")
    return other


def test_a_chat_broadcast_arms_every_live_manager(client, app, slug, ws, term, clock, tmp_path, git_isolated):
    other = second_workspace(tmp_path, git_isolated)
    other_slug = find_entry(other).slug
    twin = quiet(FakeSession(other_slug, other))
    app.state.terms.sessions[twin.id] = twin
    chat_state(ws, term, clock)
    usage(ws, term, clock)
    chat_state(other, twin, clock)
    usage(other, twin, clock)
    fire(client, app, slug, "chat")
    assert resume.load(ws)["state"] == "armed" and resume.load(other)["state"] == "armed"
    assert other_slug in app.state.resumer.timers
    due(clock, resume.load(other))
    fire(client, app, other_slug, "events")
    assert twin.raw == ["\x1b", paste(resume.MESSAGE)] and term.raw == []


@pytest.mark.parametrize("text, state, reason", [
    ("You've hit your Opus limit · resets 3pm", "unknown", resume.UNKNOWN_REASON),
    ("Request rejected (429) · this may be a temporary capacity issue.", "idle", ""),
    ("You've hit your monthly spend limit · /usage-credits to raise it", "idle", ""),
])
def test_limits_hivemind_cannot_time_never_send(client, app, slug, ws, term, clock, text, state, reason):
    chat_state(ws, term, clock, text=text)
    usage(ws, term, clock)
    fire(client, app, slug, "chat")
    found = resume.load(ws)
    assert found["state"] == state and found["reason"] == reason
    clock.now += 100000
    fire(client, app, slug, "chat")
    assert term.raw == []
    assert slug not in app.state.resumer.timers


def test_no_usage_data_gives_unknown(client, app, slug, ws, term, clock):
    chat_state(ws, term, clock)
    fire(client, app, slug, "chat")
    assert resume.load(ws)["state"] == "unknown"


def test_the_account_usage_map_fills_a_missing_window(client, app, slug, ws, term, clock):
    term.account = "work"
    accounts.note_usage("work", {"received_at": clock.now, "five_hour": {"used_percentage": 100, "resets_at": clock.now + 1800}})
    chat_state(ws, term, clock)
    fire(client, app, slug, "chat")
    state = resume.load(ws)
    assert state["state"] == "armed" and state["resets_at"] == clock.now + 1800


def test_the_manager_usage_file_beats_the_account_map(client, app, slug, ws, term, clock):
    term.account = "work"
    accounts.note_usage("work", {"received_at": clock.now, "five_hour": {"used_percentage": 100, "resets_at": clock.now + 1800}})
    usage(ws, term, clock, five=900)
    chat_state(ws, term, clock)
    fire(client, app, slug, "chat")
    assert resume.load(ws)["resets_at"] == clock.now + 900


def test_a_weekly_limit_uses_the_weekly_window(client, app, slug, ws, term, clock):
    path = ws / ".hivemind" / "usage" / f"{term.id}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    rate = {"five_hour": {"used_percentage": 100, "resets_at": clock.now + 600}, "seven_day": {"used_percentage": 100, "resets_at": clock.now + 90000}}
    path.write_text(json.dumps({"v": 1, "term": term.id, "received_at": clock.now, "rate_limits": rate}), encoding="utf-8")
    chat_state(ws, term, clock, text="You've hit your weekly limit · resets Mon 9am")
    fire(client, app, slug, "chat")
    state = resume.load(ws)
    assert state["window"] == "seven_day" and state["resets_at"] == clock.now + 90000


def test_the_same_stop_is_handled_once(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    resume.save(ws, {**state, "state": "skipped", "reason": "Cancelled by you."})
    fire(client, app, slug, "chat")
    assert resume.load(ws)["state"] == "skipped"


def test_a_new_stop_after_sending_arms_the_next_window(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)
    fire(client, app, slug, "events")
    chat_state(ws, term, clock, text=None)
    clock.now += 10
    clock.stop_ts = None
    chat_state(ws, term, clock, text=LIMIT_TEXT)
    usage(ws, term, clock, five=18000)
    fire(client, app, slug, "chat")
    again = resume.load(ws)
    assert again["state"] == "armed" and again["resets_at"] == clock.now + 18000 and again["sent_for"] == state["resets_at"]


def test_a_planted_schedule_cannot_type_anything_else(client, app, slug, ws, term, clock):
    (ws / ".hivemind" / "resume.json").write_text(json.dumps({
        "state": "armed", "term": "../x", "text": "rm -rf /", "reason": "x" * 5000, "due": "now", "message": "evil",
        "stop_ts": stop(clock), "resets_at": clock.now - 500,
    }), encoding="utf-8")
    chat_state(ws, term, clock, text=None)
    fire(client, app, slug, "chat")
    assert term.sent in ([], [resume.MESSAGE])
    assert all("rm -rf" not in item and "evil" not in item for item in term.raw)


@pytest.mark.parametrize("method, path", [
    ("get", "/api/ws/{slug}/resume"),
    ("post", "/api/ws/{slug}/resume/cancel"),
    ("get", "/api/resume/settings"),
    ("post", "/api/resume/settings"),
])
def test_every_route_needs_the_token(app, slug, method, path):
    with TestClient(app) as c:
        assert getattr(c, method)(path.format(slug=slug)).status_code == 401


@pytest.mark.parametrize("method, path", [("get", "/api/ws/nope/resume"), ("post", "/api/ws/nope/resume/cancel")])
def test_an_unknown_workspace_is_404(client, method, path):
    assert getattr(client, method)(path).status_code == 404


def test_get_without_a_terminal_reports_it(client, slug):
    body = client.get(f"/api/ws/{slug}/resume").json()
    assert body["state"] == "idle" and body["terminal"] is False and body["on"] is True and body["v"] == 1


def test_a_fresh_hivemind_write_makes_resume_wait(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)
    term.last_hm_write = clock.mono - 1
    fire(client, app, slug, "events")
    assert term.raw == [] and resume.load(ws)["reason"] == resume.QUIET_REASON
    assert slug in app.state.resumer.timers
    term.last_hm_write = clock.mono - 6
    fire(client, app, slug, "events")
    assert term.raw == ["\x1b", paste(resume.MESSAGE)] and resume.load(ws)["state"] == "sent"


def test_the_escape_path_sets_the_hivemind_write_marker_first(client, app, slug, ws, term, clock):
    state = armed(client, app, ws, slug, term, clock)
    due(clock, state)
    seen: list[float] = []
    original = term.write

    def write(data: str) -> None:
        if data == "\x1b":
            seen.append(term.last_hm_write)
        original(data)

    term.write = write
    start = time.monotonic()
    fire(client, app, slug, "events")
    assert len(seen) == 1 and start <= seen[0] <= time.monotonic()


@pytest.mark.parametrize("relaunched", [False, True])
def test_resume_uses_claim(client, app, slug, ws, term, clock, monkeypatch, relaunched):
    if relaunched:
        state = {**resume.default_state(), "state": "armed", "stop_ts": stop(clock), "session_id": SID, "term": "aaaaaaaaaaaa",
                 "window": "five_hour", "resets_at": clock.now - 200, "due": clock.now - 80}
        resume.save(ws, state)
        chat_state(ws, term, clock, text=None, source="resume")
    else:
        state = armed(client, app, ws, slug, term, clock)
        due(clock, state)
    calls: list[float] = []

    def refuse(quiet_s: float) -> bool:
        calls.append(quiet_s)
        return False

    term.claim = refuse
    fire(client, app, slug, "chat" if relaunched else "events")
    assert calls == [resume.QUIET_S] and term.raw == [] and term.sent == []
    after = resume.load(ws)
    assert after["state"] == "armed" and after["reason"] == resume.QUIET_REASON and slug in app.state.resumer.timers
    del term.claim
    term.last_hm_write = 0.0
    fire(client, app, slug, "events")
    assert term.sent == [resume.MESSAGE] and time.monotonic() - term.last_hm_write < resume.QUIET_S


@pytest.mark.parametrize("relaunched", [False, True])
def test_resume_skips_when_station_typed_after_decide(client, app, slug, ws, term, clock, monkeypatch, relaunched):
    if relaunched:
        state = {**resume.default_state(), "state": "armed", "stop_ts": stop(clock), "session_id": SID, "term": "aaaaaaaaaaaa",
                 "window": "five_hour", "resets_at": clock.now - 200, "due": clock.now - 80}
        resume.save(ws, state)
        chat_state(ws, term, clock, text=None, source="resume")
    else:
        state = armed(client, app, ws, slug, term, clock)
        due(clock, state)
    real = autopilot.load

    def load(root):
        term.last_hm_write = time.monotonic() + 1
        return real(root)

    monkeypatch.setattr(autopilot, "load", load)
    fire(client, app, slug, "chat" if relaunched else "events")
    assert term.raw == [] and term.sent == []
    after = resume.load(ws)
    assert after["state"] == "armed" and after["reason"] == resume.QUIET_REASON and after["sent_for"] == 0
    assert slug in app.state.resumer.timers
