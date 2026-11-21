from __future__ import annotations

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

from hivemind import accounts, connect, launch, uiprefs
from hivemind.accounts import Account
from hivemind.init import init_workspace
from hivemind.paths import global_home
from hivemind.registry import find_entry
from hivemind.server import terms, terms_api
from hivemind.server.app import create_app

TOKEN = "t" * 40
ECHO = "import sys\nprint('ready', flush=True)\nfor line in sys.stdin:\n    print('got ' + line.strip(), flush=True)\n"
LOGIN_FILE = ".credentials.json"
SID_A = "aaaaaaaa-1111-2222-3333-444444444444"
SID_B = "bbbbbbbb-1111-2222-3333-444444444444"


@pytest.fixture(autouse=True)
def under_tmp(tmp_path, isolated_home):
    assert accounts.default_home().is_relative_to(tmp_path)


@pytest.fixture(autouse=True)
def fake_claude(monkeypatch):
    monkeypatch.setattr(launch, "claude_args", lambda root, resume=True, session_id=None: [sys.executable, "-u", "-c", ECHO, *(["--resume", session_id] if session_id else [])])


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


def start(client, slug: str, **body) -> dict:
    r = client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager", **body})
    assert r.status_code == 201, r.text
    return r.json()


def chat_state(root: Path, term: str, text: str) -> None:
    folder = root / ".hivemind" / "chat"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{term}.json").write_text(text, encoding="utf-8")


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


def test_get_stores_the_newest_usage_of_a_running_manager(client, ws, slug):
    info = start(client, slug)
    write_usage(ws, info["id"], 1000.5, 41)
    body = client.get("/api/accounts").json()
    want = {"received_at": 1000.5, "five_hour": {"used_percentage": 41, "resets_at": 1795003600}}
    assert row(body, "default")["usage"] == want
    assert body["running"] == [{"slug": slug, "workspace": find_entry(ws).name, "term": info["id"], "account": "default", "busy": False}]
    stored = json.loads((global_home() / "account-usage.json").read_text(encoding="utf-8"))
    assert stored["usage"]["default"] == want
    write_usage(ws, info["id"], 900.0, 99)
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


def two_managers(client, ws, slug, ws2, slug2):
    a, b = start(client, slug), start(client, slug2)
    chat_state(ws, a["id"], json.dumps({"session_id": SID_A, "busy": False}))
    chat_state(ws2, b["id"], json.dumps({"session_id": SID_B, "busy": False}))
    return a, b


def test_switch_restarts_every_live_manager_with_its_session(client, ws, slug, ws2, slug2, work):
    a, b = two_managers(client, ws, slug, ws2, slug2)
    live = client.app.state.terms
    r = switch(client, "work")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["active"] == "work" and body["failed"] == []
    assert uiprefs.ui_prefs()["claude_account"] == "work"
    by_slug = {t["workspace"]: t for t in body["restarted"]}
    assert set(by_slug) == {slug, slug2}
    for term, old, sid in ((by_slug[slug], a, SID_A), (by_slug[slug2], b, SID_B)):
        assert term["id"] != old["id"] and live.get(old["id"]) is None
        assert term["argv"][term["argv"].index("--resume") + 1] == sid and term["account"] == "work"
        assert live.get(term["id"]).config_dir == str(work.dir)
    assert body["snapshot"]["active"] == "work" and {m["account"] for m in body["snapshot"]["running"]} == {"work"}


def test_switch_passes_the_account_explicitly(client, ws, slug, work, monkeypatch):
    start(client, slug)
    real = accounts.use

    def use_then_forget(name):
        acc = real(name)
        monkeypatch.setattr(accounts, "active", lambda: Account("default"))
        return acc

    monkeypatch.setattr(accounts, "use", use_then_forget)
    body = switch(client, "work").json()
    assert body["active"] == "work" and [t["account"] for t in body["restarted"]] == ["work"]
    assert client.app.state.terms.get(body["restarted"][0]["id"]).config_dir == str(work.dir)


def test_switch_that_cannot_save_restarts_nothing(client, ws, slug, ws2, slug2, work, monkeypatch):
    a, b = two_managers(client, ws, slug, ws2, slug2)
    live = client.app.state.terms
    before = [live.get(a["id"]), live.get(b["id"])]
    monkeypatch.setattr(uiprefs, "save_ui_prefs", lambda **kw: None)
    r = switch(client, "work")
    assert r.status_code == 409 and r.json()["detail"] == "Hivemind couldn't save the active account. Try again."
    assert uiprefs.ui_prefs().get("claude_account") is None
    assert [live.get(a["id"]), live.get(b["id"])] == before
    assert all(s is not None and not s.exited and s.account == "default" for s in before)


def test_switch_leaves_a_shell_alone(client, slug, work, monkeypatch):
    monkeypatch.setattr(terms, "default_shell", lambda: [sys.executable, "-u", "-c", ECHO])
    shell = client.post(f"/api/ws/{slug}/terminals", json={"kind": "shell"}).json()
    start(client, slug)
    before = client.app.state.terms.get(shell["id"])
    body = switch(client, "work").json()
    assert [t["kind"] for t in body["restarted"]] == ["manager"]
    after = client.app.state.terms.get(shell["id"])
    assert after is before and not after.exited and after.config_dir == "" and after.account == "default"


def test_switch_keeps_remote_control(client, slug, work):
    start(client, slug, remote_control=True)
    term = switch(client, "work").json()["restarted"][0]
    assert term["remote_control"] is True and "--remote-control" in term["argv"]
    assert client.app.state.terms.get(term["id"]).remote_control is True


@pytest.mark.parametrize("text", ["{", "[]", json.dumps({"session_id": "../x"}), json.dumps({"session_id": 5}), json.dumps({"session_id": "short"})])
def test_switch_ignores_an_unusable_chat_state(client, ws, slug, work, text):
    info = start(client, slug)
    chat_state(ws, info["id"], text)
    term = switch(client, "work").json()["restarted"][0]
    assert "--resume" not in term["argv"]


def test_switch_without_managers_only_sets_the_account(client, work):
    body = switch(client, "work").json()
    assert body["active"] == "work" and body["restarted"] == [] and body["failed"] == []
    assert uiprefs.ui_prefs()["claude_account"] == "work"
    assert switch(client, "default").json()["snapshot"]["active"] == "default"


def test_switch_refusals(client, ws, slug, work):
    info = start(client, slug)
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
    assert client.app.state.terms.get(info["id"]) is not None


def test_switch_to_default_needs_no_login(client, work):
    switch(client, "work")
    assert switch(client, "default").status_code == 200


def test_one_failed_restart_does_not_stop_the_others(client, ws, slug, ws2, slug2, work, monkeypatch):
    a, b = two_managers(client, ws, slug, ws2, slug2)
    real = terms.TermManager.create

    def create(self, s, *args, **kw):
        if s == slug2:
            raise terms.TermError("Too many terminals open (16). Close one first.")
        return real(self, s, *args, **kw)

    monkeypatch.setattr(terms.TermManager, "create", create)
    body = switch(client, "work").json()
    assert [t["workspace"] for t in body["restarted"]] == [slug]
    assert body["failed"] == [{"workspace": find_entry(ws2).name, "error": "Too many terminals open (16). Close one first."}]
    assert client.app.state.terms.get(b["id"]) is not None


def test_switch_leaves_a_manager_already_on_the_target(client, ws, slug, ws2, slug2, work):
    accounts.use("work")
    keep = start(client, slug)
    accounts.use("default")
    move = start(client, slug2)
    live = client.app.state.terms
    before = live.get(keep["id"])
    body = switch(client, "work").json()
    assert [t["workspace"] for t in body["restarted"]] == [slug2] and body["failed"] == []
    assert live.get(keep["id"]) is before and not before.exited
    assert live.get(move["id"]) is None


def test_failed_spawn_is_reported_as_failed(client, ws, slug, work, monkeypatch):
    start(client, slug)
    monkeypatch.setattr(terms.TermSession, "start", lambda self: self._fail("claude is not on PATH."))
    body = switch(client, "work").json()
    assert body["restarted"] == [] and body["active"] == "work"
    assert body["failed"] == [{"workspace": find_entry(ws).name, "error": "claude is not on PATH."}]


def test_rename_updates_running_sessions_and_usage(client, ws, slug, work):
    info = start(client, slug)
    accounts.use("work")
    session = client.app.state.terms.get(info["id"])
    session.account = "work"
    write_usage(ws, info["id"], 1000.5, 41)
    assert row(client.get("/api/accounts").json(), "work")["usage"]["five_hour"]["used_percentage"] == 41
    assert client.post("/api/accounts/work/rename", json={"new_name": "job"}).status_code == 200
    body = client.get("/api/accounts").json()
    assert body["running"][0]["account"] == "job" and session.account == "job"
    assert row(body, "job")["usage"]["five_hour"]["used_percentage"] == 41


def test_switch_survives_a_manager_closed_before_the_lock(client, ws, slug, work, monkeypatch):
    info = start(client, slug)
    live = client.app.state.terms
    real = terms_api._slug_lock

    def lock(s):
        live.close(info["id"])
        return real(s)

    monkeypatch.setattr(terms_api, "_slug_lock", lock)
    body = switch(client, "work").json()
    assert body["active"] == "work" and body["restarted"] == [] and body["failed"] == []
    assert live.list(slug) == []


def test_switch_uses_the_manager_that_replaced_the_snapshot_one(client, ws, slug, work, monkeypatch):
    old = start(client, slug)
    live = client.app.state.terms
    real = terms_api._slug_lock
    fresh = {}

    def lock(s):
        if not fresh:
            session = live.create(slug, ws, "manager", replace=True, account=accounts.get("default"))
            fresh["id"] = session.id
            chat_state(ws, session.id, json.dumps({"session_id": SID_B, "busy": False}))
        return real(s)

    monkeypatch.setattr(terms_api, "_slug_lock", lock)
    body = switch(client, "work").json()
    (term,) = body["restarted"]
    assert term["id"] not in (old["id"], fresh["id"]) and live.get(fresh["id"]) is None
    assert term["argv"][term["argv"].index("--resume") + 1] == SID_B


def test_rename_and_remove(client, slug, work):
    r = client.post("/api/accounts/work/rename", json={"new_name": "job"})
    assert r.status_code == 200 and r.json()["account"]["name"] == "job"
    assert client.post("/api/accounts/default/rename", json={"new_name": "x"}).status_code == 409
    assert client.post("/api/accounts/job/rename", json={"new_name": "Bad"}).status_code == 422
    assert client.delete("/api/accounts/default").status_code == 409
    switch(client, "job")
    assert "Switch to another account" in client.delete("/api/accounts/job").json()["detail"]
    start(client, slug)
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
    start(client, slug)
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
