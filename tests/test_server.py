from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from hivemind import approvals
from hivemind.paths import WorkspacePaths
from hivemind.registry import find_entry
from hivemind.server import security
from hivemind.server.app import create_app
from hivemind.server.hub import topics_for
from hivemind.store.files import load_json, load_task, write_event

TOKEN = "t" * 40


@pytest.fixture
def client():
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def test_requires_token_and_loopback_host():
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app) as c:
        assert c.get("/api/health").status_code == 401
        assert c.get("/api/health", headers={"Authorization": "Bearer wrong"}).status_code == 401
        assert c.get("/api/health", headers={"Authorization": f"Bearer {TOKEN}"}).json()["ok"] is True
    app = create_app(TOKEN)
    with TestClient(app) as c:
        r = c.get("/api/health", headers={"Authorization": f"Bearer {TOKEN}"})
        assert r.status_code == 421


def test_host_and_origin_rules():
    assert security.host_ok("127.0.0.1:5000", 5000)
    assert security.host_ok("localhost:5000", 5000)
    assert not security.host_ok("evil.example:5000", 5000)
    assert not security.host_ok("127.0.0.1:5001", 5000)
    assert not security.host_ok(None, 5000)
    assert security.origin_ok("tauri://localhost", dev=False)
    assert security.origin_ok("http://tauri.localhost", dev=False)
    assert not security.origin_ok("http://localhost:1420", dev=False)
    assert security.origin_ok("http://localhost:1420", dev=True)
    assert not security.origin_ok("https://evil.example", dev=True)


def test_docs_only_in_dev():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        assert c.get("/openapi.json").status_code == 401
    with TestClient(create_app(TOKEN, dev=True, extra_hosts=("testserver",))) as c:
        assert c.get("/openapi.json").status_code == 200


def test_workspaces_and_overview(client, ws, slug):
    rows = client.get("/api/workspaces").json()
    mine = next(r for r in rows if r["slug"] == slug)
    assert mine["ready"] and mine["tasks"] == 0
    ov = client.get(f"/api/ws/{slug}/overview").json()
    assert ov["root"] == str(ws)
    assert ov["branch"] == "main"
    assert any(a["id"] == "manager" for a in ov["agents"])
    assert client.get("/api/ws/nope/overview").status_code == 404


def test_create_and_patch_workspace(client, tmp_path):
    r = client.post("/api/workspaces", json={"name": "Desk Test", "folder": str(tmp_path / "desk")})
    assert r.status_code == 201, r.text
    new = r.json()
    assert (tmp_path / "desk" / ".hivemind" / "team.yaml").exists()
    assert client.post("/api/workspaces", json={"name": "bad/name"}).status_code == 422
    patched = client.patch(f"/api/workspaces/{new['slug']}", json={"archived": True}).json()
    assert patched["archived"] is True
    assert all(r["slug"] != new["slug"] for r in client.get("/api/workspaces").json())
    assert any(r["slug"] == new["slug"] for r in client.get("/api/workspaces?archived=true").json())


def test_task_lifecycle(client, ws, slug):
    created = client.post(f"/api/ws/{slug}/tasks", json={"title": "Add a button", "kind": "quick"})
    assert created.status_code == 201, created.text
    tid = created.json()["id"]
    listed = client.get(f"/api/ws/{slug}/tasks").json()
    assert [t["id"] for t in listed["tasks"]] == [tid]
    assert [c["title"] for c in listed["columns"]][0] == "Backlog"
    detail = client.get(f"/api/ws/{slug}/tasks/{tid}").json()
    assert detail["title"] == "Add a button" and "markdown" in detail and detail["plan"] is None
    assert client.post(f"/api/ws/{slug}/tasks/{tid}/move", json={"status": "in_review"}).json()["ok"]
    assert client.post(f"/api/ws/{slug}/tasks/{tid}/move", json={"status": "flying"}).status_code == 409
    r = client.post(f"/api/ws/{slug}/tasks/{tid}/approve", json={})
    assert r.status_code == 409 and "PASS" in r.json()["detail"]
    r = client.post(f"/api/ws/{slug}/tasks/{tid}/request-changes", json={"text": "Make it blue", "what": "code"})
    assert r.json()["ok"]
    t = load_task(WorkspacePaths(ws), tid)
    assert t.status == "changes_requested" and "Make it blue" in t.sections["User notes"]
    assert client.post(f"/api/ws/{slug}/tasks/{tid}/approve", json={"override": True}).json()["ok"]
    assert load_task(WorkspacePaths(ws), tid).status == "done"
    events = client.get(f"/api/ws/{slug}/events", params={"task": tid}).json()
    assert {"task_created", "changes_requested", "approved"} <= {e["type"] for e in events}
    assert client.get(f"/api/ws/{slug}/tasks/999").status_code == 404


def test_plan_approval_and_needs_you(client, ws, slug):
    tid = client.post(f"/api/ws/{slug}/tasks", json={"title": "Plan me"}).json()["id"]
    assert client.post(f"/api/ws/{slug}/tasks/{tid}/approve-plan").json()["ok"]
    assert load_task(WorkspacePaths(ws), tid).plan_approved
    from hivemind.store.files import append_task_log, save_task

    t = load_task(WorkspacePaths(ws), tid)
    append_task_log(t, "manager: ! needs you: pick a color")
    save_task(t)
    assert any("pick a color" in i for i in client.get(f"/api/ws/{slug}/needs").json()["items"])
    assert client.post(f"/api/ws/{slug}/tasks/{tid}/resolve").json()["ok"]
    assert not load_task(WorkspacePaths(ws), tid).needs_you


def test_approvals_round_trip(client, ws, slug):
    hm = ws / ".hivemind"
    rid = approvals.request(hm, {"agent": "dev", "tool": "Bash", "detail": "git push", "reason": "push needs approval"})
    pending = client.get(f"/api/ws/{slug}/approvals").json()
    assert [p["id"] for p in pending] == [rid]
    r = client.post(f"/api/ws/{slug}/approvals/{rid}", json={"decision": "approve", "always": True})
    assert r.json()["ok"]
    decided = load_json(approvals.queue_dir(hm) / "decided" / f"{rid}.json", {})
    assert decided["decision"] == "approve"
    assert approvals.remembered(hm, "Bash", "git push")
    assert client.post(f"/api/ws/{slug}/approvals/20990101T000000-abcdef", json={"decision": "reject"}).status_code == 404
    assert client.post(f"/api/ws/{slug}/approvals/{rid}", json={"decision": "maybe"}).status_code == 422


def test_run_control(client, ws, slug):
    assert client.post(f"/api/ws/{slug}/control/stop-run").json()["ok"]
    assert load_json(WorkspacePaths(ws).state, {})["stopped"] is True
    assert client.post(f"/api/ws/{slug}/control/pause", json={"paused": True}).json()["ok"]
    assert client.get(f"/api/ws/{slug}/overview").json()["paused"] is True
    assert client.post(f"/api/ws/{slug}/agents/nobody/pause", json={"paused": True}).status_code == 409
    assert client.post(f"/api/ws/{slug}/agents/sub:abcd1/stop").status_code == 409
    write_event(WorkspacePaths(ws), {"type": "subagent_start", "agent": "Explore", "agent_id": "abcd1", "title": "Explorer"})
    agents = client.get(f"/api/ws/{slug}/agents").json()
    assert any(a["id"] == "sub:abcd1" and a["kind"] == "subagent" for a in agents)
    assert client.post(f"/api/ws/{slug}/agents/sub:abcd1/stop").json()["ok"]
    assert "abcd1" in load_json(WorkspacePaths(ws).state, {})["stopped_agents"]


def test_security_resolve_refuses_outside_files(client, ws, slug):
    import json

    log = WorkspacePaths(ws).security_log
    log.parent.mkdir(parents=True, exist_ok=True)
    log.write_text(json.dumps({"kind": "injection", "source": "../outside.md", "detail": "x", "status": "open"}) + "\n", encoding="utf-8")
    items = client.get(f"/api/ws/{slug}/security").json()
    assert items[0]["index"] == 0
    r = client.post(f"/api/ws/{slug}/security/0", json={"status": "quarantined"})
    assert r.status_code == 409
    assert client.post(f"/api/ws/{slug}/security/0", json={"status": "dismissed"}).json()["ok"]


def test_stream_requires_token_and_subscribes(client, ws, slug):
    from starlette.websockets import WebSocketDisconnect

    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/stream?token=wrong") as s:
            s.receive_json()
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(f"/api/stream?token={TOKEN}", headers={"origin": "https://evil.example"}) as s:
            s.receive_json()
    with client.websocket_connect(f"/api/stream?token={TOKEN}") as s:
        assert s.receive_json()["type"] == "hello"
        s.send_json({"type": "subscribe", "workspaces": [slug, "missing"]})
        msg = s.receive_json()
        assert msg == {"type": "subscribed", "workspaces": [slug], "refused": ["missing"]}
        assert approvals.ui_alive(ws / ".hivemind")


def test_topics_for_paths():
    assert topics_for({"C:/w/.hivemind/tasks/0001-x.md"}) == {"tasks"}
    assert topics_for({"/w/.hivemind/events.jsonl"}) == {"events", "agents"}
    assert topics_for({"/h/approvals/w-123/pending/x.json"}) == {"approvals"}
    assert topics_for({"/h/workspaces.yaml"}) == {"workspaces"}


def test_serve_strips_token_env_and_binds_loopback(monkeypatch):
    from hivemind.server import run

    assert security.LOOPBACK == "127.0.0.1"
    source = Path(run.__file__).read_text(encoding="utf-8")
    assert "host=security.LOOPBACK" in source
    monkeypatch.setenv("HIVEMIND_SERVER_TOKEN", "leak")
    monkeypatch.setattr(run, "asyncio", type("A", (), {"run": staticmethod(lambda coro: coro.close())}))
    assert run.serve(dev=True) == 0
    import os

    assert "HIVEMIND_SERVER_TOKEN" not in os.environ
    assert run.serve() == 2
