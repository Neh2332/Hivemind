from __future__ import annotations

import asyncio
import sys

import pytest
from fastapi.testclient import TestClient

from hivemind import launch
from hivemind.agent.session import ChatSession
from hivemind.registry import find_entry
from hivemind.server import chat_api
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
