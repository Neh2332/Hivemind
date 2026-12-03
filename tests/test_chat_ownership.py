from __future__ import annotations

import json
import os
import threading
import time

import pytest
from fastapi.testclient import TestClient
from fixtures.fake_sdk import load, prompts

from hivemind import accounts
from hivemind.agent import session
from hivemind.registry import find_entry
from hivemind.server import terms, terms_api
from hivemind.server.app import create_app

TOKEN = "t" * 40
ROUNDS = 20
ROUND_WAIT_S = 10


async def allow(tool, tin, ctx):
    from claude_agent_sdk import PermissionResultAllow

    return PermissionResultAllow()


@pytest.fixture
def client(ws, fake_sdk, monkeypatch):
    monkeypatch.setattr(terms, "free_background_chat", lambda argv, root, config_dir="": None)
    monkeypatch.setattr(terms_api, "_provision", lambda root: None)
    monkeypatch.setattr(session, "EVENT_WAIT_S", 0)
    monkeypatch.setattr(session, "STOP_WAIT_S", 0.05)
    monkeypatch.setattr(session, "DROP_WAIT_S", 0.05)
    monkeypatch.setattr(session, "_job_assign", lambda pid: None)
    monkeypatch.setattr(session, "pid_alive", lambda pid: False)
    monkeypatch.setattr(session.shells, "kill", lambda procs: [])
    app = create_app(TOKEN, extra_hosts=("testserver",))
    app.state.chats.client_factory = fake_sdk.use("basic")
    app.state.chats.can_use_tool = allow
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def work():
    acc, _ = accounts.add("work")
    (acc.dir / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": "me@example.com"}}), encoding="utf-8")
    return acc


def settle(chat) -> None:
    end = time.monotonic() + ROUND_WAIT_S
    while chat.state in chat.BUSY:
        assert time.monotonic() < end, f"chat stuck in {chat.state}"
        time.sleep(0.02)


def config_dir_of(options) -> str:
    return (options.env or {}).get("CLAUDE_CONFIG_DIR", os.environ.get("CLAUDE_CONFIG_DIR", ""))


def test_a_switch_and_a_send_at_the_same_time_never_deadlock(client, ws, work):
    slug = find_entry(ws).slug
    text = prompts(load("basic"))[0]
    fake = client.app.state.chats.client_factory
    homes = {"work": str(work.dir), "default": str(accounts.default_home())}
    for n in range(ROUNDS):
        target = "work" if n % 2 == 0 else "default"
        answers: dict = {}
        mover = threading.Thread(target=lambda a=answers, t=target: a.setdefault("switch", client.post("/api/accounts/switch", json={"name": t})))
        mover.start()
        sent = client.post(f"/api/ws/{slug}/chat/send", json={"text": text, "mode": "queue"})
        mover.join(ROUND_WAIT_S)
        assert not mover.is_alive(), f"round {n}: the switch did not return"
        assert sent.status_code == 200, sent.text
        assert answers["switch"].status_code == 200 and answers["switch"].json()["failed"] == []
        chat = client.app.state.chats.get(slug)
        settle(chat)
        assert sum(1 for c in fake.clients if c.connected and not c.disconnected) <= 1
        assert chat.account == target
        if chat.connected:
            assert config_dir_of(fake.options[-1]) == homes[target]


def test_a_full_chat_turn_never_starts_a_manager_terminal(client, ws):
    slug = find_entry(ws).slug
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": prompts(load("basic"))[0]}).status_code == 200
    settle(client.app.state.chats.get(slug))
    assert client.app.state.terms.manager_for(slug) is None
