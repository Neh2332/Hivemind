from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path

import pytest
from fake_chat import install
from fastapi.testclient import TestClient
from fixtures.fake_sdk import load, prompts

from hivemind import autopilot, launch, resume
from hivemind.agent import session
from hivemind.agent.session import ChatSession
from hivemind.registry import find_entry
from hivemind.server import autopilot_api, chat_api, terms, terms_api
from hivemind.server.app import create_app
from hivemind.server.terms import TermSession

TOKEN = "t" * 40
ECHO = "import sys\nprint('ready', flush=True)\nfor line in sys.stdin:\n    print('got ' + line.strip(), flush=True)\n"


@pytest.fixture
def app(ws):
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app):
        yield app
        app.state.terms.close_all()


def target(app, slug):
    return asyncio.run_coroutine_threadsafe(chat_api.manager_target(app, slug), app.state.loop).result(5)


def test_manager_target_returns_the_same_chat_and_never_a_terminal(app, ws, monkeypatch):
    monkeypatch.setattr(launch, "claude_args", lambda root, resume=True, session_id=None: [sys.executable, "-u", "-c", ECHO])
    slug = find_entry(ws).slug
    pty = app.state.terms.create(slug, ws, "manager")
    assert app.state.terms.manager_for(slug) is pty
    first = target(app, slug)
    second = target(app, slug)
    assert first is second and isinstance(first, ChatSession) and not isinstance(first, TermSession)
    assert first is not pty


def test_manager_ready_is_true_without_a_session_and_false_while_refused(app, ws):
    slug = find_entry(ws).slug
    assert app.state.chats.get(slug) is None
    assert chat_api.manager_ready(app, slug) is True
    assert app.state.chats.get(slug) is None
    chat = target(app, slug)
    assert chat_api.manager_ready(app, slug) is True
    chat.refuse("nope")
    assert chat_api.manager_ready(app, slug) is False
    chat.clear_error()
    assert chat_api.manager_ready(app, slug) is True


SPEND_TEXT = "You've hit your org's monthly spend limit · run /usage-credits to raise it · your 5-hour limit resets 5:10pm (America/Toronto)"
SRC = Path(__file__).resolve().parent.parent / "src" / "hivemind"


@pytest.fixture
def fake_app(ws, fake_sdk, monkeypatch):
    monkeypatch.setattr(terms, "free_background_chat", lambda argv, root, config_dir="": None)
    monkeypatch.setattr(terms_api, "_provision", lambda root: None)
    monkeypatch.setattr(session, "EVENT_WAIT_S", 0)
    monkeypatch.setattr(session, "STOP_WAIT_S", 0.4)
    monkeypatch.setattr(session, "DROP_WAIT_S", 0.4)
    monkeypatch.setattr(session, "_job_assign", lambda pid: None)
    monkeypatch.setattr(session, "pid_alive", lambda pid: False)
    monkeypatch.setattr(session.shells, "kill", lambda procs: [])
    app = create_app(TOKEN, extra_hosts=("testserver",))
    app.state.chats.client_factory = fake_sdk

    async def allow(tool, tin, ctx):
        from claude_agent_sdk import PermissionResultAllow

        return PermissionResultAllow()

    app.state.chats.can_use_tool = allow
    app.state.fake = fake_sdk
    with TestClient(app):
        yield app


def until(pred, seconds=5):
    deadline = time.monotonic() + seconds
    while not pred():
        assert time.monotonic() < deadline
        time.sleep(0.02)


def test_manager_for_is_only_used_by_the_terminal_code():
    users = sorted(p.name for p in SRC.rglob("*.py") if "manager_for" in p.read_text(encoding="utf-8"))
    assert users == ["terms.py", "terms_api.py"]


def test_the_autopilot_driver_submits_into_the_chat_and_sees_its_stop_event(fake_app, ws):
    slug = find_entry(ws).slug
    fake_app.state.fake.use("basic")
    chat = target(fake_app, slug)
    driver = autopilot_api.Driver(fake_app, slug, ws)
    found = asyncio.run_coroutine_threadsafe(driver.terminal(), fake_app.state.loop).result(5)
    assert found is chat
    chat.submit(prompts(load("basic"))[0])
    until(lambda: chat.state == "idle" and any(i.startswith("turn:") for i in chat.order))
    until(lambda: autopilot_api.read_turns(ws)[0] is not None)
    stop, idle = autopilot_api.read_turns(ws)
    assert idle is True and stop["agent"] == "manager" and stop["session"] == chat.session_id[:8]


def run(app, coro):
    return asyncio.run_coroutine_threadsafe(coro, app.state.loop).result(10)


def test_a_send_that_fails_after_hand_off_leaves_autopilot_not_running(fake_app, ws, monkeypatch):
    slug = find_entry(ws).slug
    chat = target(fake_app, slug)

    async def fail(text, attachments=(), mode="start", item_id=None):
        raise session.ChatError("Too many terminals open (8). Close one first.")

    monkeypatch.setattr(chat, "send", fail)
    autopilot.save(ws, autopilot.start(autopilot.load(ws), autopilot_api._now()))
    driver = autopilot_api.Driver(fake_app, slug, ws)
    run(fake_app, driver.wake())
    state = autopilot.load(ws)
    assert state["state"] == "waiting" and state["last_reason"] == "Too many terminals open (8). Close one first."
    assert autopilot.sent_this_hour(state, autopilot_api._now()) == 0


def test_an_init_frame_refusal_after_an_autopilot_send_writes_a_stop_event_and_ends_the_turn(fake_app, ws, monkeypatch):
    slug = find_entry(ws).slug
    rows = load("basic")
    for r in rows:
        if r["dir"] == "out" and r["raw"].get("subtype") == "init":
            r["raw"]["apiKeySource"] = "apiKeyHelper"
    fake_app.state.fake.scripts = [rows]
    fake_app.state.fake.flags = {"strict": False}
    monkeypatch.setattr(autopilot_api, "observe", lambda root: {"baseline": {}, "ready_count": 1, "ready_ok": True})
    chat = target(fake_app, slug)
    autopilot.save(ws, autopilot.start(autopilot.load(ws), autopilot_api._now()))
    driver = autopilot_api.Driver(fake_app, slug, ws)
    run(fake_app, driver.wake())
    assert autopilot.load(ws)["state"] == "running"
    until(lambda: chat.refused and chat.state == "error" and not chat.connected)
    until(lambda: autopilot_api.read_turns(ws)[0] is not None)
    stop, idle = autopilot_api.read_turns(ws)
    assert idle is True and stop["agent"] == "manager"
    chat.last_hm_write = 0.0
    run(fake_app, driver.wake())
    state = autopilot.load(ws)
    assert state["state"] == "waiting" and "apiKeyHelper" in state["last_reason"]


def test_a_submit_while_a_turn_runs_is_queued(fake_app, ws):
    slug = find_entry(ws).slug
    fake_app.state.fake.use("interrupt")
    chat = target(fake_app, slug)
    chat.submit(prompts(load("interrupt"))[0])
    until(lambda: any((i.get("tool") or {}).get("status") == "running" for i in list(chat.items.values())))
    chat.submit("next")
    until(lambda: [q["text"] for q in chat.queue] == ["next"])


def test_submit_raises_while_refused(fake_app, ws):
    slug = find_entry(ws).slug
    chat = target(fake_app, slug)
    chat.refuse("Remove the key and press Retry.")
    with pytest.raises(session.ChatRefused):
        chat.submit("hi")
    assert fake_app.state.fake.clients == []


def test_write_escape_stops_a_running_turn_and_does_nothing_when_idle(fake_app, ws):
    slug = find_entry(ws).slug
    chat = target(fake_app, slug)
    stops = []

    async def stop(force=False):
        stops.append(force)

    chat.stop = stop
    chat.write("")
    chat.write("x")
    time.sleep(0.2)
    assert stops == []
    chat.state = "running"
    chat.write("x")
    chat.write("")
    until(lambda: stops == [False])


def test_a_spend_limit_arms_nothing_and_sends_nothing_while_a_usage_limit_arms(fake_app, ws):
    slug = find_entry(ws).slug
    chat = install(fake_app, slug, ws, quiet_for=100)
    record = {"term": chat.chat_id, "session_id": "3c6d66d1-531d-4b1e-8117-a9001c12c568", "busy": False, "attention": None}
    path = ws / ".hivemind" / "chat" / f"{chat.chat_id}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({**record, "limit": {"ts": "2026-11-12T15:00:00Z", "error": "rate_limit", "text": SPEND_TEXT}}), encoding="utf-8")
    assert resume.classify({"text": SPEND_TEXT, "error": "rate_limit"}) is None

    async def wake():
        await fake_app.state.resumer.wake(slug)

    asyncio.run_coroutine_threadsafe(wake(), fake_app.state.loop).result(5)
    assert resume.load(ws)["state"] != "armed" and chat.sent == [] and chat.raw == []
    assert slug not in fake_app.state.resumer.timers


def test_poke_all_visits_the_slugs_of_chat_sessions(fake_app, ws):
    slug = find_entry(ws).slug
    target(fake_app, slug)
    seen = []
    fake_app.state.resumer.poke = seen.append

    async def go():
        fake_app.state.resumer.poke_all()

    asyncio.run_coroutine_threadsafe(go(), fake_app.state.loop).result(5)
    assert seen == [slug]


def test_the_manager_terminal_branch_carries_the_shortcut_comment():
    text = (SRC / "server" / "terms_api.py").read_text(encoding="utf-8")
    assert "shortcut: Desktop no longer starts a manager terminal (task 25)" in text

