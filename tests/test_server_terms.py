from __future__ import annotations

import json
import shutil
import sys
import threading
import time
import types
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from hivemind import accounts, launch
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


def _fake_agents(monkeypatch, rows):
    calls: list[list[str]] = []

    def run(cmd, **kw):
        calls.append(cmd)
        out = json.dumps(rows) if cmd[1] == "agents" else ""
        return types.SimpleNamespace(stdout=out, returncode=0)

    monkeypatch.setattr(terms.subprocess, "run", run)
    return calls


SID = "863afc07-0f8c-43a9-8243-73b528c45354"


def test_resume_stops_an_idle_background_copy_first(monkeypatch, ws):
    calls = _fake_agents(monkeypatch, [
        {"id": "aaaa1111", "kind": "background", "sessionId": "other", "status": "idle"},
        {"id": "863afc07", "kind": "background", "sessionId": SID, "status": "idle"},
    ])
    terms.free_background_chat(["claude", "--model", "opus", "--resume", SID], ws)
    assert calls[0][1:4] == ["agents", "--json", "--cwd"]
    assert calls[1] == ["claude", "stop", "863afc07"]


def test_resume_refuses_while_the_background_copy_works(monkeypatch, ws):
    calls = _fake_agents(monkeypatch, [{"id": "863afc07", "kind": "background", "sessionId": SID, "status": "busy"}])
    with pytest.raises(terms.TermError, match="claude attach 863afc07"):
        terms.free_background_chat(["claude", "--resume", SID], ws)
    assert len(calls) == 1


@pytest.mark.parametrize("rows", [
    [],
    [{"id": "863afc07", "kind": "interactive", "sessionId": SID, "status": "idle"}],
    [{"id": "--help", "kind": "background", "sessionId": SID, "status": "idle"}],
    {"not": "a list"},
])
def test_resume_leaves_other_sessions_alone(monkeypatch, ws, rows):
    calls = _fake_agents(monkeypatch, rows)
    terms.free_background_chat(["claude", "--resume", SID], ws)
    assert len(calls) == 1


def test_fresh_chat_and_broken_cli_skip_the_check(monkeypatch, ws):
    calls = _fake_agents(monkeypatch, [])
    terms.free_background_chat(["claude", "--model", "opus"], ws)
    assert calls == []

    def boom(cmd, **kw):
        raise OSError("no claude")

    monkeypatch.setattr(terms.subprocess, "run", boom)
    terms.free_background_chat(["claude", "--resume", SID], ws)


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


@pytest.fixture
def work(tmp_path):
    assert accounts.default_home().is_relative_to(tmp_path)
    acc, _ = accounts.add("work")
    accounts.use("work")
    return acc


@pytest.fixture
def spawned(monkeypatch):
    calls = []

    class FakePty:
        exitstatus = 0

        @classmethod
        def spawn(cls, argv, cwd=None, env=None, dimensions=None):
            calls.append(env)
            return cls()

        def read(self, size):
            raise EOFError

        def isalive(self):
            return False

    module, attr = ("winpty", "PtyProcess") if terms.IS_WINDOWS else ("ptyprocess", "PtyProcessUnicode")
    monkeypatch.setitem(sys.modules, module, types.SimpleNamespace(**{attr: FakePty}))
    return calls


def test_child_env_without_a_config_dir_keeps_the_server_value(tmp_path):
    env = terms.child_env("")
    assert env["CLAUDE_CONFIG_DIR"] == str(tmp_path / "claude-home") and "HIVEMIND_CLAUDE_BASE" not in env
    env = terms.child_env("X")
    assert env["CLAUDE_CONFIG_DIR"] == "X" and env["HIVEMIND_CLAUDE_BASE"] == str(tmp_path / "claude-home")


def test_child_env_records_an_empty_base_when_the_server_has_no_config_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "userhome")
    monkeypatch.delenv("CLAUDE_CONFIG_DIR")
    assert accounts.default_home().is_relative_to(tmp_path)
    env = terms.child_env("X")
    assert env["CLAUDE_CONFIG_DIR"] == "X" and env["HIVEMIND_CLAUDE_BASE"] == ""


@pytest.mark.parametrize("base", ["", "BASEDIR"])
def test_child_env_restores_the_base_for_the_default_account(tmp_path, monkeypatch, base):
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "userhome")
    monkeypatch.setenv("HIVEMIND_CLAUDE_BASE", base)
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "work"))
    env = terms.child_env("")
    assert "HIVEMIND_CLAUDE_BASE" not in env
    assert env.get("CLAUDE_CONFIG_DIR") == (base or None)


def test_manager_without_accounts_is_on_default(fake_claude, ws, spawned):
    mgr = terms.TermManager()
    session = mgr.create("s", ws, "manager")
    assert session.account == "default" and session.config_dir == "" and session.info()["account"] == "default"
    assert "HIVEMIND_CLAUDE_BASE" not in spawned[0]
    mgr.close_all()


def test_manager_on_the_active_account_gets_its_folder_and_base(fake_claude, ws, work, spawned, tmp_path):
    mgr = terms.TermManager()
    session = mgr.create("s", ws, "manager")
    assert session.config_dir == str(work.dir) and session.info()["account"] == "work"
    assert spawned[0]["CLAUDE_CONFIG_DIR"] == str(work.dir)
    assert spawned[0]["HIVEMIND_CLAUDE_BASE"] == str(tmp_path / "claude-home")
    mgr.close_all()


def test_manager_status_line_reads_the_account_settings(ws, work, monkeypatch):
    monkeypatch.setattr(launch, "claude_args", lambda root, resume=True, session_id=None: ["claude"])
    work.dir.joinpath("settings.json").write_text(json.dumps({"statusLine": {"type": "command", "command": "x", "padding": 4}}), encoding="utf-8")
    argv = terms.manager_argv(ws, home=work.home)
    assert json.loads(argv[argv.index("--settings") + 1])["statusLine"]["padding"] == 4
    assert "padding" not in json.loads(terms.manager_argv(ws)[-1])["statusLine"]


def test_shell_on_an_account_gets_the_base(work, spawned, monkeypatch, ws, tmp_path):
    monkeypatch.setattr(terms, "default_shell", lambda: [sys.executable])
    session = terms.TermManager().create("s", ws, "shell")
    assert session.account == "work" and session.config_dir == str(work.dir)
    assert spawned[0]["HIVEMIND_CLAUDE_BASE"] == str(tmp_path / "claude-home")


def test_a_missing_account_folder_refuses_a_manager_but_opens_a_shell(fake_claude, ws, work, spawned, monkeypatch):
    shutil.rmtree(work.dir)
    mgr = terms.TermManager()
    with pytest.raises(terms.TermError, match="has no folder"):
        mgr.create("s", ws, "manager")
    monkeypatch.setattr(terms, "default_shell", lambda: [sys.executable])
    shell = mgr.create("s", ws, "shell")
    assert shell.config_dir == "" and shell.account == "work"
    assert "HIVEMIND_CLAUDE_BASE" not in spawned[0]


def test_a_refused_replace_keeps_the_running_manager(fake_claude, ws, work):
    mgr = terms.TermManager()
    old = mgr.create("s", ws, "manager", account=accounts.get("default"))
    assert old.account == "default"
    shutil.rmtree(work.dir)
    with pytest.raises(terms.TermError, match="has no folder"):
        mgr.create("s", ws, "manager", replace=True)
    assert mgr.get(old.id) is old and not old.exited and old.proc.isalive()
    mgr.close_all()


def test_a_command_terminal_uses_the_account_it_is_given(work, spawned, ws):
    mgr = terms.TermManager()
    session = mgr.create("s", ws, "command", argv=[sys.executable], account=accounts.get("default"))
    assert session.account == "default" and session.config_dir == ""
    session = mgr.create("s", ws, "command", argv=[sys.executable])
    assert session.account == "work" and session.config_dir == str(work.dir)


def test_chat_busy_reads_the_chat_state(ws):
    session = types.SimpleNamespace(root=ws, id="a1b2c3d4e5f6")
    chat = ws / ".hivemind" / "chat"
    assert terms.chat_busy(session) is False
    chat.mkdir(parents=True)
    state = chat / "a1b2c3d4e5f6.json"
    for text, want in (('{"busy": true}', True), ('{"busy": false}', False), ('{"busy": "yes"}', False), ("[]", False), ("{", False)):
        state.write_text(text, encoding="utf-8")
        assert terms.chat_busy(session) is want


class Pipe:
    def __init__(self) -> None:
        self.data: list[str] = []

    def write(self, data: str) -> None:
        self.data.append(data)


def live(ws) -> tuple[terms.TermSession, Pipe]:
    session = terms.TermSession("s", ws, "manager", "Claude", ["claude"])
    session.proc = Pipe()
    return session, session.proc


def test_a_new_session_has_no_hivemind_write(ws):
    assert terms.TermSession("s", ws, "manager", "Claude", ["claude"]).last_hm_write == 0.0


def test_submit_sets_the_hivemind_write_marker_only(ws):
    session, pipe = live(ws)
    before = time.monotonic()
    session.submit("hi")
    assert before <= session.last_hm_write <= time.monotonic()
    assert session.last_input == 0.0 and pipe.data == ["\x1b[200~hi\x1b[201~\r"]


def test_write_and_note_input_leave_the_marker_alone(ws):
    session, pipe = live(ws)
    session.write("x")
    session.note_input("y")
    assert session.last_hm_write == 0.0 and session.last_input > 0


def test_submit_on_an_exited_session_sets_the_marker_and_writes_nothing(ws):
    session, pipe = live(ws)
    session.exited = True
    session.submit("hi")
    assert session.last_hm_write > 0 and pipe.data == []


def test_claim_sets_marker(ws):
    session, pipe = live(ws)
    before = time.monotonic()
    assert session.claim(5.0) is True
    assert before <= session.last_hm_write <= time.monotonic() and pipe.data == []
    session.last_hm_write = time.monotonic() - 6
    assert session.claim(5.0) is True and time.monotonic() - session.last_hm_write < 1


def test_claim_refuses_inside_quiet_window(ws):
    session, _ = live(ws)
    mark = session.last_hm_write = time.monotonic() - 1
    assert session.claim(5.0) is False and session.last_hm_write == mark
    session.submit("hi")
    assert session.claim(5.0) is False
    session.last_hm_write = time.monotonic() + 1
    assert session.claim(5.0) is False


def test_claim_is_atomic_across_threads(ws):
    for _ in range(50):
        session, _ = live(ws)
        barrier = threading.Barrier(2)
        got: list[bool] = []

        def go(session=session, barrier=barrier, got=got) -> None:
            barrier.wait()
            got.append(session.claim(5.0))

        threads = [threading.Thread(target=go) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert sorted(got) == [False, True]
