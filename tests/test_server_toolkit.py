from __future__ import annotations

import json
import sys
import time

import pytest
from fastapi.testclient import TestClient

from hivemind import launch, paths, provision, toolkit
from hivemind.registry import find_entry
from hivemind.server import terms, toolkit_api
from hivemind.server.app import create_app

TOKEN = "t" * 40
ECHO = "import sys\nprint('ready', flush=True)\nfor line in sys.stdin:\n    print('got ' + line.strip(), flush=True)\n"


@pytest.fixture
def client():
    toolkit_api._account.update(at=0.0, value=None)
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c
        app.state.terms.close_all()


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


@pytest.fixture
def tools(monkeypatch):
    real = paths.safe_which
    found = {"uvx": sys.executable, "npx": sys.executable, "uv": None, "node": None, "winget": None, "brew": None, "claude": None}
    monkeypatch.setattr(paths, "safe_which", lambda n: found[n] if n in found else real(n))
    return found


@pytest.fixture
def fake_claude(monkeypatch):
    monkeypatch.setattr(launch, "claude_args", lambda root, resume=True, session_id=None: [sys.executable, "-u", "-c", ECHO])


def ambient(root) -> dict:
    return json.loads((root / ".hivemind" / "ambient.json").read_text(encoding="utf-8"))


def test_routes_need_the_token(client, slug):
    for method, url in (("get", "toolkit"), ("post", "toolkit/ensure"), ("get", "beads"), ("post", "context")):
        r = getattr(client, method)(f"/api/ws/{slug}/{url}", headers={"Authorization": "Bearer nope"})
        assert r.status_code == 401, url


def test_get_toolkit_rows_and_summary(client, slug, tools):
    data = client.get(f"/api/ws/{slug}/toolkit").json()
    assert [t["id"] for t in data["tools"]] == ["git", "claude", "uv", "node", "gh", "serena", "context7", "playwright", "ponytail", "beads", "bmad", "gelato"]
    assert data["restart_needed"] is False
    assert set(data["summary"]) == {"ready", "missing"}
    rows = {t["id"]: t for t in data["tools"]}
    assert rows["gh"]["state"] == "ready" and rows["serena"]["state"] == "ready" and rows["claude"]["state"] == "missing"
    assert all(t["state"] in ("ready", "missing", "needs sign-in", "off") for t in data["tools"])


def test_gh_signed_out_shows_needs_sign_in(client, slug, tools, monkeypatch):
    monkeypatch.setattr(toolkit_api.ghclient, "account", lambda: {"available": True, "logged_in": False})
    monkeypatch.setattr(paths, "safe_which", lambda n: sys.executable if n == "gh" else None)
    rows = {t["id"]: t for t in client.get(f"/api/ws/{slug}/toolkit").json()["tools"]}
    assert rows["gh"]["state"] == "needs sign-in"


def test_account_is_cached(client, slug, tools, monkeypatch):
    seen = []
    monkeypatch.setattr(toolkit_api.ghclient, "account", lambda: seen.append(1) or {"available": True, "logged_in": True})
    client.get(f"/api/ws/{slug}/toolkit")
    client.get(f"/api/ws/{slug}/toolkit")
    assert len(seen) == 1


def test_switch_and_ensure(client, ws, slug, tools):
    r = client.patch(f"/api/ws/{slug}/toolkit", json={"tool": "playwright", "enabled": False})
    assert r.status_code == 200
    rows = {t["id"]: t for t in r.json()["tools"]}
    assert rows["playwright"]["state"] == "off" and rows["playwright"]["enabled"] is False
    assert set(json.loads((ws / ".hivemind" / "mcp.json").read_text(encoding="utf-8"))["mcpServers"]) == {"serena", "context7"}
    assert client.patch(f"/api/ws/{slug}/toolkit", json={"tool": "git", "enabled": False}).status_code == 422
    again = client.post(f"/api/ws/{slug}/toolkit/ensure").json()
    assert again["changes"] == [] and again["warnings"] == [] and "tools" in again


def test_gelato_switch_is_on_by_default_and_round_trips(client, ws, slug, tools):
    rows = {t["id"]: t for t in client.get(f"/api/ws/{slug}/toolkit").json()["tools"]}
    assert rows["gelato"]["toggle"] is True and rows["gelato"]["enabled"] is True and rows["gelato"]["state"] in ("ready", "missing")
    off = client.patch(f"/api/ws/{slug}/toolkit", json={"tool": "gelato", "enabled": False})
    assert off.status_code == 200
    assert {t["id"]: t for t in off.json()["tools"]}["gelato"]["state"] == "off"
    saved = json.loads((ws / ".hivemind" / "toolkit.json").read_text(encoding="utf-8"))
    assert saved["enabled"]["gelato"] is False and saved["toggles_version"] == 2
    r = client.patch(f"/api/ws/{slug}/toolkit", json={"tool": "gelato", "enabled": True})
    row = {t["id"]: t for t in r.json()["tools"]}["gelato"]
    assert row["enabled"] is True and row["state"] in ("ready", "missing")
    assert json.loads((ws / ".hivemind" / "toolkit.json").read_text(encoding="utf-8"))["enabled"]["gelato"] is True
    assert client.post(f"/api/ws/{slug}/toolkit/install/gelato").status_code == 409


def test_toolkit_summary_ignores_missing_gelato(client, slug, tools):
    data = client.get(f"/api/ws/{slug}/toolkit").json()
    rows = {t["id"]: t for t in data["tools"]}
    assert rows["gelato"]["state"] == "missing" and rows["gelato"]["optional"] is True
    assert rows["gelato"]["detail"] == toolkit.GELATO_HINT
    others = sum(1 for t in data["tools"] if t["id"] != "gelato" and t["state"] in ("missing", "needs sign-in"))
    assert data["summary"]["missing"] == others
    off = client.patch(f"/api/ws/{slug}/toolkit", json={"tool": "gelato", "enabled": False}).json()
    assert off["summary"]["missing"] == data["summary"]["missing"]


def test_install_starts_a_command_terminal(client, slug, tools, monkeypatch):
    started = []
    monkeypatch.setattr(terms.TermSession, "start", lambda self: started.append(self.argv))
    r = client.post(f"/api/ws/{slug}/toolkit/install/beads")
    assert r.status_code == 201, r.text
    info = r.json()
    assert info["kind"] == "command" and info["title"] == "Install Beads"
    assert info["argv"] == toolkit.install_argv("beads") and started == [info["argv"]]


def test_install_refuses_tools_without_installer(client, slug, tools, monkeypatch):
    monkeypatch.setattr(terms.TermSession, "start", lambda self: pytest.fail("must not start"))
    r = client.post(f"/api/ws/{slug}/toolkit/install/serena")
    assert r.status_code == 409 and "no installer" in r.json()["detail"]
    assert client.post(f"/api/ws/{slug}/toolkit/install/nope").status_code == 404


def test_provision_runs_once_per_manager_start(client, slug, fake_claude, monkeypatch):
    count = []
    monkeypatch.setattr(provision, "ensure", lambda root: count.append(root) or provision.ProvisionReport())
    first = client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager"}).json()
    client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager"})
    assert len(count) == 1
    client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager", "replace": True})
    assert len(count) == 2
    client.post(f"/api/ws/{slug}/terminals", json={"kind": "shell"})
    assert len(count) == 2
    assert first["alive"]


def test_provision_failure_never_blocks_the_start(client, slug, fake_claude, monkeypatch):
    def boom(root):
        raise RuntimeError("boom")

    monkeypatch.setattr(provision, "ensure", boom)
    r = client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager"})
    assert r.status_code == 201 and r.json()["alive"]


def test_manager_start_provisions_and_passes_mcp_config(client, ws, slug, tools, monkeypatch):
    seen = []
    real_args = launch.claude_args
    monkeypatch.setattr(launch, "claude_args", lambda root, resume=True, session_id=None: seen.append(real_args(root, resume, session_id))
                        or [sys.executable, "-u", "-c", ECHO])
    client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager"})
    assert (ws / ".hivemind" / "mcp.json").exists() and (ws / ".beads").is_dir()
    assert seen[0][3:5] == ["--mcp-config", str(ws / ".hivemind" / "mcp.json")]


def test_restart_needed_after_mcp_change(client, ws, slug, tools):
    chat = client.app.state.chats.get_or_create(slug, ws)
    assert client.get(f"/api/ws/{slug}/toolkit").json()["restart_needed"] is False
    chat.connected, chat.created = True, time.time() - 5
    assert client.get(f"/api/ws/{slug}/toolkit").json()["restart_needed"] is False
    flipped = client.patch(f"/api/ws/{slug}/toolkit", json={"tool": "serena", "enabled": False}).json()
    assert flipped["restart_needed"] is True
    chat.created = time.time() + 5
    assert client.get(f"/api/ws/{slug}/toolkit").json()["restart_needed"] is False
    chat.connected = False
    chat.created = time.time() - 60
    assert client.get(f"/api/ws/{slug}/toolkit").json()["restart_needed"] is False


def test_beads_routes(client, ws, slug):
    off = client.get(f"/api/ws/{slug}/beads").json()
    assert off["available"] and not off["initialized"] and off["issues"] == []
    (ws / ".beads").mkdir()
    a = client.post(f"/api/ws/{slug}/beads", json={"title": "First", "priority": 1})
    assert a.status_code == 200 and a.json()["issue"]["id"] == "bd-1"
    b = client.post(f"/api/ws/{slug}/beads", json={"title": "Second", "type": "story", "blocked_by": ["bd-1"]}).json()
    assert b["issue"]["type"] == "story"
    data = client.get(f"/api/ws/{slug}/beads").json()
    assert [i["id"] for i in data["ready"]] == ["bd-1"] and data["counts"]["total"] == 2 and data["error"] is None
    assert ambient(ws)["top_task"]["id"] == "bd-1" and ambient(ws)["top_task"]["priority"] == 1
    assert client.post(f"/api/ws/{slug}/beads/bd-1/status", json={"action": "claim"}).json()["message"] == "Claimed bd-1."
    assert client.post(f"/api/ws/{slug}/beads/bd-1/status", json={"action": "close", "reason": "done"}).json()["ok"]
    data = client.get(f"/api/ws/{slug}/beads").json()
    assert data["counts"]["closed"] == 1 and [i["id"] for i in data["ready"]] == ["bd-2"]
    assert ambient(ws)["top_task"]["id"] == "bd-2"
    client.post(f"/api/ws/{slug}/beads/bd-2/status", json={"action": "close"})
    client.get(f"/api/ws/{slug}/beads")
    assert "top_task" not in ambient(ws)


def test_beads_ready_issue_without_priority(client, ws, slug, monkeypatch):
    from hivemind import beads

    (ws / ".beads").mkdir()
    monkeypatch.setattr(beads, "ready", lambda root, limit=50: beads.Result(True, [{"id": "bd-7", "title": "No priority"}]))
    r = client.get(f"/api/ws/{slug}/beads")
    assert r.status_code == 200, r.text
    assert ambient(ws)["top_task"]["id"] == "bd-7" and ambient(ws)["top_task"]["priority"] is None


def test_beads_route_errors(client, ws, slug, monkeypatch):
    (ws / ".beads").mkdir()
    assert client.post(f"/api/ws/{slug}/beads/bd-9/status", json={"action": "close"}).status_code == 409
    assert client.post(f"/api/ws/{slug}/beads/-x/status", json={"action": "close"}).status_code == 422
    assert client.post(f"/api/ws/{slug}/beads/bd-1/status", json={"action": "delete"}).status_code == 422
    assert client.post(f"/api/ws/{slug}/beads", json={"title": "x", "priority": 9}).status_code == 422
    assert client.post(f"/api/ws/{slug}/beads", json={"title": "x", "blocked_by": ["a b"]}).status_code == 422
    toolkit.set_enabled(ws, "beads", False)
    assert client.get(f"/api/ws/{slug}/beads").json()["available"] is False
    assert client.post(f"/api/ws/{slug}/beads", json={"title": "x"}).status_code == 409


def test_context_records_selection(client, ws, slug):
    assert client.post(f"/api/ws/{slug}/context", json={"kind": "pr", "label": "PR #41  Login\nform"}).json() == {"ok": True}
    assert ambient(ws)["selection"]["label"] == "PR #41 Login form" and ambient(ws)["selection"]["kind"] == "pr"
    client.post(f"/api/ws/{slug}/context", json={"kind": "none"})
    assert "selection" not in ambient(ws)
    assert client.post(f"/api/ws/{slug}/context", json={"kind": "secret", "label": "x"}).status_code == 422
    assert client.post(f"/api/ws/{slug}/context", json={"kind": "file", "label": "x" * 121}).status_code == 422


def test_unknown_workspace(client):
    assert client.get("/api/ws/nope/toolkit").status_code == 404
    assert client.get("/api/ws/nope/beads").status_code == 404
