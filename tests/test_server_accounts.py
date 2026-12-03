from __future__ import annotations

import asyncio
import builtins
import io
import json
import os
import pathlib
import shutil
import subprocess
import sys
import types
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from fixtures.fake_sdk import load, prompts

from hivemind import accounts, connect, launch, uiprefs
from hivemind.accounts import Account
from hivemind.agent import session
from hivemind.agent.session import ChatError, ChatManager
from hivemind.init import init_workspace
from hivemind.paths import global_home
from hivemind.registry import find_entry
from hivemind.server import accounts_api, terms, terms_api
from hivemind.server.app import create_app

TOKEN = "t" * 40
ECHO = "import sys\nprint('ready', flush=True)\nfor line in sys.stdin:\n    print('got ' + line.strip(), flush=True)\n"
LOGIN_FILE = ".credentials.json"


@pytest.fixture(autouse=True)
def under_tmp(tmp_path, isolated_home):
    assert accounts.default_home().is_relative_to(tmp_path)


@pytest.fixture(autouse=True)
def fake_claude(monkeypatch):
    monkeypatch.setattr(launch, "claude_args", lambda root, resume=True, session_id=None: [sys.executable, "-u", "-c", ECHO, *(["--resume", session_id] if session_id else [])])


async def allow(tool, tin, ctx):
    from claude_agent_sdk import PermissionResultAllow

    return PermissionResultAllow()


@pytest.fixture
def client(fake_sdk, monkeypatch):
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
    app.state.chats.can_use_tool = allow
    app.state.fake = fake_sdk
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c
        app.state.terms.close_all()


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


@pytest.fixture
def ws2(tmp_path, git_isolated) -> Path:
    root = tmp_path / "app2"
    root.mkdir()
    subprocess.run(["git", "-C", str(root), "init", "-q", "-b", "main"], check=True)
    init_workspace(root, template="software")
    return root


@pytest.fixture
def slug2(ws2) -> str:
    return find_entry(ws2).slug


@pytest.fixture
def work() -> Account:
    acc, _ = accounts.add("work")
    login(acc)
    return acc


@pytest.fixture
def results(monkeypatch):
    calls: list = []

    def fake(remove=False, dry_run=False, config_dir=None):
        calls.append(config_dir)
        return [connect.Result("claude", True, "registered")]

    monkeypatch.setattr(connect, "connect_claude", fake)
    return calls


@pytest.fixture
def spawned(monkeypatch):
    calls = []

    class FakePty:
        exitstatus = 0

        @classmethod
        def spawn(cls, argv, cwd=None, env=None, dimensions=None):
            calls.append({"argv": argv, "env": env})
            return cls()

        def read(self, size):
            raise EOFError

        def isalive(self):
            return False

    module, attr = ("winpty", "PtyProcess") if terms.IS_WINDOWS else ("ptyprocess", "PtyProcessUnicode")
    monkeypatch.setitem(sys.modules, module, types.SimpleNamespace(**{attr: FakePty}))
    return calls


def login(acc: Account, mail: str = "me@example.com") -> None:
    (acc.dir / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": mail}}), encoding="utf-8")


def chat(client, slug: str, root: Path):
    async def make():
        return client.app.state.chats.get_or_create(slug, root)

    return asyncio.run_coroutine_threadsafe(make(), client.app.state.loop).result(5)


def switch(client, name: str):
    return client.post("/api/accounts/switch", json={"name": name})


def row(body: dict, name: str) -> dict:
    return next(a for a in body["accounts"] if a["name"] == name)


def test_get_with_only_the_default_account(client, tmp_path):
    body = client.get("/api/accounts").json()
    home = str(tmp_path / "claude-home")
    assert body == {
        "active": "default", "home": home, "env_override": True, "running": [],
        "accounts": [{"name": "default", "dir": home, "default": True, "exists": True, "email": "", "problems": [], "usage": None}],
    }


def test_get_lists_a_registered_account(client, tmp_path):
    acc, _ = accounts.add("work")
    got = row(client.get("/api/accounts").json(), "work")
    assert got == {"name": "work", "dir": str(acc.dir), "default": False, "exists": True, "email": "", "problems": ["Not logged in yet."], "usage": None}
    login(acc, "boss@example.com")
    got = row(client.get("/api/accounts").json(), "work")
    assert got["email"] == "boss@example.com" and got["problems"] == []


def test_env_override_is_false_without_a_config_dir(client, tmp_path, monkeypatch):
    monkeypatch.delenv("CLAUDE_CONFIG_DIR")
    monkeypatch.setattr(pathlib.Path, "home", lambda: tmp_path / "userhome")
    assert accounts.default_home().is_relative_to(tmp_path)
    body = client.get("/api/accounts").json()
    assert body["env_override"] is False and body["home"] == str(tmp_path / "userhome" / ".claude")


def write_usage(root: Path, term: str, at: float, pct: int) -> None:
    folder = root / ".hivemind" / "usage"
    folder.mkdir(parents=True, exist_ok=True)
    data = {"v": 1, "term": "abcdef012345", "received_at": at, "rate_limits": {"five_hour": {"used_percentage": pct, "resets_at": 1795003600}}}
    (folder / f"{term}.json").write_text(json.dumps(data), encoding="utf-8")


def test_get_stores_the_newest_usage_of_a_chat(client, ws, slug):
    c = chat(client, slug, ws)
    write_usage(ws, c.chat_id, 1000.5, 41)
    body = client.get("/api/accounts").json()
    want = {"received_at": 1000.5, "five_hour": {"used_percentage": 41, "resets_at": 1795003600}}
    assert row(body, "default")["usage"] == want
    assert body["running"] == [{"slug": slug, "workspace": find_entry(ws).name, "term": c.chat_id, "account": "default", "busy": False}]
    stored = json.loads((global_home() / "account-usage.json").read_text(encoding="utf-8"))
    assert stored["usage"]["default"] == want
    write_usage(ws, c.chat_id, 900.0, 99)
    assert row(client.get("/api/accounts").json(), "default")["usage"] == want


def test_add_creates_the_account_and_registers_it(client, results):
    r = client.post("/api/accounts", json={"name": "work"})
    assert r.status_code == 201, r.text
    body = r.json()
    acc = accounts.get("work")
    assert body["account"]["name"] == "work" and body["account"]["dir"] == str(acc.dir)
    assert body["results"] == [{"target": "claude", "ok": True, "detail": "registered"}] and body["notes"]
    assert results == [str(acc.dir)]
    assert all((acc.dir / s).exists() for s in accounts.SHARED)
    dup = client.post("/api/accounts", json={"name": "work"})
    assert dup.status_code == 409 and "already exists" in dup.json()["detail"]
    reserved = client.post("/api/accounts", json={"name": "mem"})
    assert reserved.status_code == 409 and "reserved" in reserved.json()["detail"]


@pytest.mark.parametrize("body", [{"name": "Work"}, {"name": "1a"}, {"name": "a" * 25}, {"name": ""}, {}, {"name": "work", "extra": 1}])
def test_add_rejects_a_bad_body(client, body):
    assert client.post("/api/accounts", json=body).status_code == 422
    assert accounts.get("work") is None


def test_login_opens_a_command_terminal(client, ws, slug, work, spawned, monkeypatch):
    monkeypatch.setattr("hivemind.paths.safe_which", lambda name: sys.executable if name == "claude" else None)
    saved = ws / ".hivemind" / "session.json"
    saved.write_text('{"session_id": "keep-me"}', encoding="utf-8")
    before = saved.read_bytes()
    r = client.post("/api/accounts/work/login", json={"slug": slug})
    assert r.status_code == 200, r.text
    info = r.json()
    assert info["kind"] == "command" and info["title"] == "Log in: work" and info["argv"][1:] == ["auth", "login"]
    assert info["account"] == "work" and client.app.state.terms.get(info["id"]).config_dir == str(work.dir)
    assert spawned[0]["env"]["CLAUDE_CONFIG_DIR"] == str(work.dir)
    assert saved.read_bytes() == before


def test_login_without_a_saved_session_leaves_none(client, ws, slug, work, spawned, monkeypatch):
    monkeypatch.setattr("hivemind.paths.safe_which", lambda name: sys.executable)
    assert client.post("/api/accounts/work/login", json={"slug": slug}).status_code == 200
    assert not (ws / ".hivemind" / "session.json").exists()


def test_login_creates_a_missing_folder(client, slug, work, spawned, monkeypatch):
    monkeypatch.setattr("hivemind.paths.safe_which", lambda name: sys.executable)
    shutil.rmtree(work.dir)
    assert client.post("/api/accounts/work/login", json={"slug": slug}).status_code == 200
    assert work.dir.is_dir() and all((work.dir / s).exists() for s in accounts.SHARED)


def test_login_refusals(client, slug, work, spawned, monkeypatch):
    monkeypatch.setattr("hivemind.paths.safe_which", lambda name: sys.executable)
    assert client.post("/api/accounts/nope/login", json={"slug": slug}).status_code == 404
    assert client.post("/api/accounts/work/login", json={"slug": "missing"}).status_code == 404
    assert client.post("/api/accounts/Bad/login", json={"slug": slug}).status_code == 422
    assert client.post("/api/accounts/work/login", json={"slug": slug, "x": 1}).status_code == 422

    def boom(*a, **k):
        raise terms.TermError("Too many terminals open (16). Close one first.")

    monkeypatch.setattr(terms.TermManager, "create", boom)
    r = client.post("/api/accounts/work/login", json={"slug": slug})
    assert r.status_code == 409 and "Too many terminals" in r.json()["detail"]
    monkeypatch.setattr("hivemind.paths.safe_which", lambda name: None)
    r = client.post("/api/accounts/work/login", json={"slug": slug})
    assert r.status_code == 409 and r.json()["detail"] == "Claude Code (claude) is not on PATH."


def two_chats(client, ws, slug, ws2, slug2):
    return chat(client, slug, ws), chat(client, slug2, ws2)


def test_switch_moves_every_chat_to_the_new_account(client, ws, slug, ws2, slug2, work):
    a, b = two_chats(client, ws, slug, ws2, slug2)
    r = switch(client, "work")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["active"] == "work" and body["failed"] == []
    assert uiprefs.ui_prefs()["claude_account"] == "work"
    assert sorted(body["restarted"], key=lambda t: t["workspace"]) == sorted(
        [{"workspace": slug, "chat_id": a.chat_id}, {"workspace": slug2, "chat_id": b.chat_id}], key=lambda t: t["workspace"])
    for c in (a, b):
        assert client.app.state.chats.get(c.slug) is c
        assert c.account == "work" and c.config_dir == str(work.dir) and c.needs_provision is True
    assert body["snapshot"]["active"] == "work" and {m["account"] for m in body["snapshot"]["running"]} == {"work"}


def test_the_next_message_resumes_the_same_chat_on_the_new_account(client, ws, slug, work):
    fake = client.app.state.fake
    fake.use("basic", "basic")
    first = prompts(load("basic"))[0]
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": first}).status_code == 200
    c = client.app.state.chats.get(slug)
    sid = c.session_id
    assert switch(client, "work").json()["restarted"] == [{"workspace": slug, "chat_id": c.chat_id}]
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": first}).status_code == 200
    assert fake.options[-1].resume == sid and c.session_id == sid
    assert fake.options[-1].env["CLAUDE_CONFIG_DIR"] == str(work.dir)


def statusline_of(client, slug: str, term: str) -> dict:
    return client.get(f"/api/ws/{slug}/statusline?term={term}").json()["usage"]


def test_switch_shows_the_new_accounts_last_usage_and_says_so_in_the_chat(client, ws, slug, work):
    c = chat(client, slug, ws)
    write_usage(ws, c.chat_id, 1000.5, 41)
    accounts.note_usage("work", {"received_at": 2000.0, "five_hour": {"used_percentage": 7, "resets_at": 1795003600}})
    assert switch(client, "work").status_code == 200
    usage = statusline_of(client, slug, c.chat_id)
    assert usage["rate_limits"] == {"five_hour": {"used_percentage": 7, "resets_at": 1795003600}} and usage["received_at"] == 2000.0
    body = client.get("/api/accounts").json()
    assert row(body, "default")["usage"]["five_hour"]["used_percentage"] == 41
    assert row(body, "work")["usage"] == {"received_at": 2000.0, "five_hour": {"used_percentage": 7, "resets_at": 1795003600}}
    notices = [i["text"] for i in c.items.values() if i["kind"] == "notice"]
    assert notices == ["Switched to me@example.com. Your next message continues this chat on that account."]


def test_switch_to_an_account_with_no_usage_seen_drops_the_old_limits(client, ws, slug, work):
    c = chat(client, slug, ws)
    write_usage(ws, c.chat_id, 1000.5, 41)
    assert switch(client, "work").status_code == 200
    usage = statusline_of(client, slug, c.chat_id)
    assert "rate_limits" not in usage and "rate_limits" not in c.norm.usage
    assert row(client.get("/api/accounts").json(), "work")["usage"] is None


def test_switch_passes_the_account_explicitly(client, ws, slug, work, monkeypatch):
    c = chat(client, slug, ws)
    real = accounts.use

    def use_then_forget(name):
        acc = real(name)
        monkeypatch.setattr(accounts, "active", lambda: Account("default"))
        return acc

    monkeypatch.setattr(accounts, "use", use_then_forget)
    body = switch(client, "work").json()
    assert body["active"] == "work" and body["restarted"] == [{"workspace": slug, "chat_id": c.chat_id}]
    assert c.account == "work" and c.config_dir == str(work.dir)


def test_switch_that_cannot_save_moves_nothing(client, ws, slug, ws2, slug2, work, monkeypatch):
    a, b = two_chats(client, ws, slug, ws2, slug2)
    monkeypatch.setattr(uiprefs, "save_ui_prefs", lambda **kw: None)
    r = switch(client, "work")
    assert r.status_code == 409 and r.json()["detail"] == "Hivemind couldn't save the active account. Try again."
    assert uiprefs.ui_prefs().get("claude_account") is None
    assert all(c.account == "default" and c.config_dir == "" for c in (a, b))


def test_switch_leaves_a_shell_alone(client, ws, slug, work, monkeypatch):
    monkeypatch.setattr(terms, "default_shell", lambda: [sys.executable, "-u", "-c", ECHO])
    shell = client.post(f"/api/ws/{slug}/terminals", json={"kind": "shell"}).json()
    c = chat(client, slug, ws)
    before = client.app.state.terms.get(shell["id"])
    body = switch(client, "work").json()
    assert body["restarted"] == [{"workspace": slug, "chat_id": c.chat_id}]
    after = client.app.state.terms.get(shell["id"])
    assert after is before and not after.exited and after.config_dir == "" and after.account == "default"


def test_switch_without_chats_only_sets_the_account(client, work):
    body = switch(client, "work").json()
    assert body["active"] == "work" and body["restarted"] == [] and body["failed"] == []
    assert uiprefs.ui_prefs()["claude_account"] == "work"
    assert switch(client, "default").json()["snapshot"]["active"] == "default"


def test_switch_refusals(client, ws, slug, work):
    c = chat(client, slug, ws)
    assert switch(client, "nope").status_code == 404
    assert client.post("/api/accounts/switch", json={"name": "Bad"}).status_code == 422
    assert client.post("/api/accounts/switch", json={"name": "work", "x": 1}).status_code == 422
    (work.dir / ".claude.json").unlink()
    r = switch(client, "work")
    assert r.status_code == 409 and r.json()["detail"] == "Log in to work first: Settings > Accounts > Log in again."
    login(work)
    shutil.rmtree(work.dir)
    r = switch(client, "work")
    assert r.status_code == 409 and r.json()["detail"] == "The folder for work is missing. Repair it in Settings > Accounts."
    assert uiprefs.ui_prefs().get("claude_account") is None
    assert c.account == "default" and c.config_dir == ""


def test_switch_to_default_needs_no_login(client, work):
    switch(client, "work")
    assert switch(client, "default").status_code == 200


def test_one_failed_move_does_not_stop_the_others(client, ws, slug, ws2, slug2, work, monkeypatch):
    a, b = two_chats(client, ws, slug, ws2, slug2)
    real = ChatManager.switch_account

    async def move(self, s, acc):
        if s == slug2:
            raise ChatError("The Claude account work has no folder.")
        return await real(self, s, acc)

    monkeypatch.setattr(ChatManager, "switch_account", move)
    body = switch(client, "work").json()
    assert body["restarted"] == [{"workspace": slug, "chat_id": a.chat_id}]
    assert body["failed"] == [{"workspace": find_entry(ws2).name, "error": "The Claude account work has no folder."}]
    assert a.account == "work" and b.account == "default"


def test_a_chat_that_does_not_stop_in_time_is_reported_as_failed(client, ws, slug, work, monkeypatch):
    chat(client, slug, ws)

    async def slow(self, s, acc):
        await asyncio.sleep(0.5)
        return True

    monkeypatch.setattr(ChatManager, "switch_account", slow)
    monkeypatch.setattr(accounts_api, "SWITCH_WAIT_S", 0.05)
    body = switch(client, "work").json()
    assert body["active"] == "work" and body["restarted"] == []
    assert body["failed"] == [{"workspace": find_entry(ws).name, "error": "Claude didn't stop in time. Restart Claude in this workspace."}]


def test_a_chat_closed_during_the_switch_is_skipped(client, ws, slug, work, monkeypatch):
    chat(client, slug, ws)
    real = accounts_api._move_chat

    def close_first(request, s, acc):
        client.app.state.chats.sessions.pop(s)
        return real(request, s, acc)

    monkeypatch.setattr(accounts_api, "_move_chat", close_first)
    body = switch(client, "work").json()
    assert body["active"] == "work" and body["restarted"] == [] and body["failed"] == []


def test_switch_leaves_a_chat_already_on_the_target(client, ws, slug, ws2, slug2, work):
    accounts.use("work")
    keep = chat(client, slug, ws)
    accounts.use("default")
    move = chat(client, slug2, ws2)
    keep.needs_provision = False
    body = switch(client, "work").json()
    assert body["restarted"] == [{"workspace": slug2, "chat_id": move.chat_id}] and body["failed"] == []
    assert keep.account == "work" and keep.needs_provision is False
    assert move.account == "work" and move.needs_provision is True


def test_rename_updates_chats_and_usage(client, ws, slug, work):
    accounts.use("work")
    c = chat(client, slug, ws)
    write_usage(ws, c.chat_id, 1000.5, 41)
    assert row(client.get("/api/accounts").json(), "work")["usage"]["five_hour"]["used_percentage"] == 41
    assert client.post("/api/accounts/work/rename", json={"new_name": "job"}).status_code == 200
    body = client.get("/api/accounts").json()
    assert body["running"][0]["account"] == "job" and c.account == "job"
    assert row(body, "job")["usage"]["five_hour"]["used_percentage"] == 41


def test_rename_and_remove(client, ws, slug, work):
    r = client.post("/api/accounts/work/rename", json={"new_name": "job"})
    assert r.status_code == 200 and r.json()["account"]["name"] == "job"
    assert client.post("/api/accounts/default/rename", json={"new_name": "x"}).status_code == 409
    assert client.post("/api/accounts/job/rename", json={"new_name": "Bad"}).status_code == 422
    assert client.delete("/api/accounts/default").status_code == 409
    switch(client, "job")
    assert "Switch to another account" in client.delete("/api/accounts/job").json()["detail"]
    chat(client, slug, ws)
    accounts.use("default")
    r = client.delete("/api/accounts/job")
    assert r.status_code == 409 and "running on job" in r.json()["detail"]
    switch(client, "default")
    r = client.delete("/api/accounts/job")
    assert r.status_code == 200 and r.json()["ok"] is True and r.json()["notes"]
    assert accounts.get("job") is None


def test_repair_relinks_and_registers(client, tmp_path, work, results):
    other = tmp_path / "elsewhere"
    other.mkdir()
    accounts._unlink(work.dir / "projects")
    accounts._link(other, work.dir / "projects")
    assert any("projects points somewhere other" in p for p in row(client.get("/api/accounts").json(), "work")["problems"])
    r = client.post("/api/accounts/work/repair")
    assert r.status_code == 200, r.text
    body = r.json()
    assert any(n.startswith("Re-linked projects") for n in body["notes"]) and body["account"]["problems"] == []
    assert results == [str(work.dir)]
    assert client.post("/api/accounts/nope/repair").status_code == 404


def test_repair_of_the_default_does_not_run_setup(client, results):
    body = client.post("/api/accounts/default/repair").json()
    assert body["notes"] == [] and body["account"]["name"] == "default" and results == [None]


def test_repair_recreates_a_deleted_account_folder(client, work, results):
    shutil.rmtree(work.dir)
    assert row(client.get("/api/accounts").json(), "work")["problems"] == [f"The folder {work.dir} is missing."]
    assert client.post("/api/accounts/work/repair").status_code == 200
    got = row(client.get("/api/accounts").json(), "work")
    assert got["problems"] == ["Not logged in yet."]
    assert all((work.dir / s).exists() for s in accounts.SHARED)


@pytest.mark.parametrize("method,path,body", [("GET", "/api/accounts", None), ("POST", "/api/accounts/switch", {"name": "default"})])
def test_routes_need_the_token_and_a_good_host(client, method, path, body):
    kw = {"json": body} if body else {}
    assert client.request(method, path, headers={"Authorization": ""}, **kw).status_code == 401
    assert client.request(method, path, headers={"Host": "evil.example"}, **kw).status_code == 421


def test_the_login_file_is_never_opened(client, ws, slug, work, monkeypatch):
    for home in (accounts.default_home(), work.dir):
        home.mkdir(parents=True, exist_ok=True)
        (home / LOGIN_FILE).write_text("SENTINEL", encoding="utf-8")
    chat(client, slug, ws)
    seen: list[str] = []
    real_open, real_text, real_bytes = builtins.open, pathlib.Path.read_text, pathlib.Path.read_bytes

    def rec_open(file, *a, **k):
        seen.append(str(file))
        return real_open(file, *a, **k)

    def rec_text(self, *a, **k):
        seen.append(str(self))
        return real_text(self, *a, **k)

    def rec_bytes(self, *a, **k):
        seen.append(str(self))
        return real_bytes(self, *a, **k)

    monkeypatch.setattr(builtins, "open", rec_open)
    monkeypatch.setattr(io, "open", rec_open)
    monkeypatch.setattr(pathlib.Path, "read_text", rec_text)
    monkeypatch.setattr(pathlib.Path, "read_bytes", rec_bytes)
    assert client.get("/api/accounts").status_code == 200
    assert switch(client, "work").status_code == 200
    assert seen and not [s for s in seen if os.path.basename(s) == LOGIN_FILE]


def test_claude_status_follows_the_active_account(client, work, monkeypatch):
    (work.dir / ".claude.json").write_text(json.dumps({"mcpServers": {"hivemind": {"command": "hm-work", "args": ["mcp"]}}}), encoding="utf-8")

    def claude_target() -> dict:
        return client.get("/api/claude/status").json()["targets"][0]

    assert claude_target()["ok"] is False
    accounts.use("work")
    assert claude_target() == {"target": "claude", "ok": True, "detail": "Claude Code: registered: hm-work"}
    seen: list = []
    monkeypatch.setattr(connect, "connect", lambda targets, remove=False, dry_run=False, config_dir=None: seen.append(config_dir) or [])
    assert client.post("/api/claude/connect", json={}).status_code == 200
    accounts.use("default")
    client.post("/api/claude/connect", json={})
    assert seen == [str(work.dir), None]
