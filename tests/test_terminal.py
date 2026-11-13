from __future__ import annotations

import sys

import pytest

from hivemind import launch
from hivemind.tui.app import HivemindApp
from hivemind.tui.terminal import ClaudeSession, TerminalView, key_to_sequence

ECHO = "import sys\nprint('ready', flush=True)\nfor line in sys.stdin:\n    print('got ' + line.strip(), flush=True)\n"


def test_key_mapping():
    assert key_to_sequence("enter", "\r") == "\r"
    assert key_to_sequence("ctrl+c", None) == "\x03"
    assert key_to_sequence("escape", None) == "\x1b"
    assert key_to_sequence("shift+tab", None) == "\x1b[Z"
    assert key_to_sequence("ctrl+left", None) == "\x1b[1;5D"
    assert key_to_sequence("up", None) == "\x1b[A"
    assert key_to_sequence("a", "a") == "a"
    assert key_to_sequence("alt+b", "b") == "\x1bb"
    assert key_to_sequence("backspace", None) == "\x7f"


async def wait_for(pilot, cond, tries: int = 100) -> bool:
    for _ in range(tries):
        if cond():
            return True
        await pilot.pause(0.05)
    return cond()


@pytest.fixture
def fake_claude(monkeypatch):
    monkeypatch.setattr(launch, "claude_args", lambda root, resume=True, session_id=None: [sys.executable, "-u", "-c", ECHO])


async def test_embedded_chat_runs_and_takes_keys(ws, fake_claude):
    app = HivemindApp(root=ws, start_chat=True, start_tab="board")
    async with app.run_test(size=(160, 44)) as pilot:
        await pilot.pause(0.3)
        session = app.sessions.get(str(ws))
        assert isinstance(session, ClaudeSession)
        assert await wait_for(pilot, lambda: "ready" in session.text())
        term = app.screen.query_one(TerminalView)
        assert app.focused is term
        await pilot.press(*"hello", "enter")
        assert await wait_for(pilot, lambda: "got hello" in session.text())
        await pilot.press("1")
        assert app.screen.active_tab == "board"
        await pilot.press("f6")
        assert app.focused is not term
        await pilot.press("1")
        assert app.screen.active_tab == "team"
        await pilot.press("f6")
        assert app.focused is term
        await pilot.press("f8")
        assert app.screen.layout_mode == "chat"
        assert not app.screen.query_one("#main").display
        await pilot.press("f8")
        assert app.screen.layout_mode == "dash"
        assert not app.screen.chat_panel.display
        await pilot.press("f8")
        assert app.screen.layout_mode == "split"
    assert not session.alive


async def test_chat_survives_workspace_switch(ws, fake_claude):
    app = HivemindApp(root=ws, start_chat=True)
    async with app.run_test(size=(160, 44)) as pilot:
        session = None
        assert await wait_for(pilot, lambda: app.sessions.get(str(ws)) is not None)
        session = app.sessions[str(ws)]
        assert await wait_for(pilot, lambda: "ready" in session.text())
        app.show_lobby()
        await pilot.pause(0.3)
        assert session.alive
        app.open_workspace(ws)
        await pilot.pause(0.4)
        assert app.sessions[str(ws)] is session
        assert app.screen.query_one(TerminalView).session is session


async def test_quit_confirms_when_chat_running(ws, fake_claude):
    app = HivemindApp(root=ws, start_chat=True)
    async with app.run_test(size=(160, 44)) as pilot:
        assert await wait_for(pilot, lambda: app.sessions.get(str(ws)) is not None and app.sessions[str(ws)].alive)
        assert await wait_for(pilot, lambda: isinstance(app.focused, TerminalView))
        await pilot.press("f6")
        await pilot.press("q")
        await pilot.pause(0.2)
        assert "Quit" in str(app.screen.query_one("#ok").label)
        await pilot.press("escape")
        assert app.sessions[str(ws)].alive


async def test_no_autostart_shows_start_button(ws):
    app = HivemindApp(root=ws)
    async with app.run_test(size=(160, 44)) as pilot:
        await pilot.pause(0.3)
        assert str(ws) not in app.sessions
        assert app.screen.query_one("#chat-start")
