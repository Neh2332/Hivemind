from __future__ import annotations

import sys
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from hivemind import launch
from hivemind.registry import find_entry
from hivemind.server import terms
from hivemind.server.app import create_app

TOKEN = "t" * 40
ECHO = "import sys\nprint('ready', flush=True)\nfor line in sys.stdin:\n    print('got ' + line.strip(), flush=True)\n"


@pytest.fixture
def fake_claude(monkeypatch):
    monkeypatch.setattr(launch, "claude_args", lambda root, resume=True, session_id=None: [sys.executable, "-u", "-c", ECHO])


@pytest.fixture
def client():
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c
        app.state.terms.close_all()


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def read_until(s, needle: str, limit: int = 400) -> str:
    seen = ""
    for _ in range(limit):
        msg = s.receive_json()
        if msg["t"] in ("o", "replay"):
            seen += msg["d"]
        if needle in seen:
            return seen
        if msg["t"] == "x":
            break
    return seen


def test_child_env_never_carries_the_token(monkeypatch):
    monkeypatch.setenv("HIVEMIND_SERVER_TOKEN", "secret")
    monkeypatch.setenv("CLAUDECODE", "1")
    env = terms.child_env()
    assert "HIVEMIND_SERVER_TOKEN" not in env and "CLAUDECODE" not in env
    assert env["TERM"] == "xterm-256color" and env["HIVEMIND_DESKTOP"] == "1"


def test_manager_argv_adds_remote_control(fake_claude, ws):
    assert terms.manager_argv(ws)[-1] != "--remote-control"
    assert terms.manager_argv(ws, remote_control="Align")[-2:] == ["--remote-control", "Align"]
    assert terms.manager_argv(ws, remote_control="")[-1] == "--remote-control"


def test_manager_terminal_round_trip(fake_claude, client, slug):
    r = client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager", "rows": 24, "cols": 80})
    assert r.status_code == 201, r.text
    info = r.json()
    assert info["alive"] and info["kind"] == "manager" and info["title"] == "Claude"
    again = client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager"}).json()
    assert again["id"] == info["id"]
    with client.websocket_connect(f"/api/terminals/{info['id']}/io?token={TOKEN}") as s:
        assert "ready" in read_until(s, "ready")
        s.send_json({"t": "r", "rows": 30, "cols": 120})
        s.send_json({"t": "i", "d": "hello\r"})
        assert "got hello" in read_until(s, "got hello")
    with client.websocket_connect(f"/api/terminals/{info['id']}/io?token={TOKEN}") as s:
        first = s.receive_json()
        assert first["t"] == "replay" and "got hello" in first["d"]
    assert client.post(f"/api/terminals/{info['id']}/input", json={"data": "from ui", "submit": True}).json()["ok"]
    listed = client.get(f"/api/ws/{slug}/terminals").json()
    assert [t["id"] for t in listed] == [info["id"]]
    assert listed[0]["cols"] == 120
    replaced = client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager", "replace": True}).json()
    assert replaced["id"] != info["id"]
    assert client.delete(f"/api/terminals/{replaced['id']}").json()["ok"]
    assert client.delete(f"/api/terminals/{replaced['id']}").status_code == 404


def test_shell_terminals_are_numbered(client, slug, monkeypatch):
    monkeypatch.setattr(terms, "default_shell", lambda: [sys.executable, "-u", "-c", ECHO])
    a = client.post(f"/api/ws/{slug}/terminals", json={"kind": "shell"}).json()
    b = client.post(f"/api/ws/{slug}/terminals", json={"kind": "shell"}).json()
    assert (a["title"], b["title"]) == ("Shell 1", "Shell 2") and a["id"] != b["id"]


def test_closing_a_manager_removes_its_chat_state(fake_claude, client, slug, ws):
    info = client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager"}).json()
    chat = ws / ".hivemind" / "chat"
    chat.mkdir(parents=True, exist_ok=True)
    mine = chat / f"{info['id']}.json"
    other = chat / "a1b2c3d4e5f6.json"
    mine.write_text("{}", encoding="utf-8")
    other.write_text("{}", encoding="utf-8")
    assert client.app.state.terms.close(info["id"])
    assert not mine.exists() and other.exists()
    assert not client.app.state.terms.close(info["id"])


def test_missing_program_reports_an_error(client, slug, monkeypatch):
    monkeypatch.setattr(launch, "claude_args", lambda root, resume=True, session_id=None: ["definitely-not-a-real-program-xyz"])
    info = client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager"}).json()
    assert not info["alive"] and "not on PATH" in info["error"]
    with client.websocket_connect(f"/api/terminals/{info['id']}/io?token={TOKEN}") as s:
        first = s.receive_json()
        assert "not on PATH" in first["d"]
        assert s.receive_json()["t"] == "x"


def test_terminal_socket_needs_token(fake_claude, client, slug):
    info = client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager"}).json()
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(f"/api/terminals/{info['id']}/io?token=nope") as s:
            s.receive_json()
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(f"/api/terminals/unknown/io?token={TOKEN}") as s:
            s.receive_json()


def test_parallel_manager_creates_start_one_session(client, slug, monkeypatch):
    from hivemind.server import terms_api

    def slow_argv(root, **kw):
        time.sleep(0.3)
        return [sys.executable, "-c", "pass"]

    monkeypatch.setattr(terms, "manager_argv", slow_argv)
    monkeypatch.setattr(terms.TermSession, "start", lambda self: None)
    monkeypatch.setattr(terms_api, "_provision", lambda root: None)
    results: list = []

    def post() -> None:
        results.append(client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager"}))

    threads = [threading.Thread(target=post) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert [r.status_code for r in results] == [201, 201]
    assert results[0].json()["id"] == results[1].json()["id"]
    live = [s for s in client.app.state.terms.list(slug) if s.kind == "manager" and not s.exited]
    assert len(live) == 1


def test_prune_uses_exit_time():
    mgr = terms.TermManager()
    now = time.time()
    recent = terms.TermSession("x", Path("."), "shell", "a", ["x"], created=now - 7200)
    recent.exited, recent.exited_at = True, now - 60
    old = terms.TermSession("x", Path("."), "shell", "b", ["x"], created=now - 7200)
    old.exited, old.exited_at = True, now - 3700
    mgr.sessions = {recent.id: recent, old.id: old}
    mgr._prune()
    assert list(mgr.sessions) == [recent.id]


def test_pruning_a_manager_removes_its_chat_state(ws):
    mgr = terms.TermManager()
    old = terms.TermSession("x", ws, "manager", "Claude", ["x"])
    old.exited, old.exited_at = True, time.time() - 3700
    mgr.sessions = {old.id: old}
    chat = ws / ".hivemind" / "chat"
    chat.mkdir(parents=True, exist_ok=True)
    mine = chat / f"{old.id}.json"
    other = chat / "a1b2c3d4e5f6.json"
    mine.write_text("{}", encoding="utf-8")
    other.write_text("{}", encoding="utf-8")
    mgr._prune()
    assert mgr.sessions == {} and not mine.exists() and other.exists()


def test_exit_is_reported(client, slug, monkeypatch):
    monkeypatch.setattr(launch, "claude_args", lambda root, resume=True, session_id=None: [sys.executable, "-c", "print('bye')"])
    info = client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager"}).json()
    session = client.app.state.terms.get(info["id"])
    for _ in range(100):
        if session.exited:
            break
        time.sleep(0.05)
    assert session.exited and session.exited_at >= session.created
    assert client.get(f"/api/ws/{slug}/terminals").json()[0]["alive"] is False
