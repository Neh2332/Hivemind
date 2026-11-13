from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from hivemind import shells
from hivemind.registry import find_entry
from hivemind.server.app import create_app

TOKEN = "t" * 40


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


@pytest.fixture
def temp_root(tmp_path, monkeypatch):
    root = tmp_path / "claude-tmp"
    root.mkdir()
    monkeypatch.setattr(shells, "temp_roots", lambda: [root])
    return root


def boom(*args, **kwargs):
    raise AssertionError("probed an ended shell")


def make(ws, sid: str = "b1", **changes) -> dict:
    hm = ws / ".hivemind"
    shells.record(hm, sid, tool="Bash", command="npm run dev", session_id="s1")
    return shells.update(hm, sid, **changes)


def test_ended_shell_is_not_probed(client, ws, slug, temp_root, monkeypatch):
    make(ws, ended=time.time(), final_status="finished", output="", final_size=0)
    monkeypatch.setattr(shells, "output_path", boom)
    monkeypatch.setattr(shells, "status", boom)
    rows = client.get(f"/api/ws/{slug}/shells").json()
    assert rows[0]["status"] == "finished"
    assert rows[0]["can_stop"] is False
    assert rows[0]["pids"] == []


def test_first_view_after_end_saves_final_fields(client, ws, slug, temp_root, monkeypatch):
    out = temp_root / "proj" / "s1" / "tasks" / "b1.output"
    out.parent.mkdir(parents=True)
    out.write_text("hello\n", encoding="utf-8")
    make(ws, ended=time.time())
    monkeypatch.setattr(shells, "status", lambda entry, path: ("finished", []))
    row = client.get(f"/api/ws/{slug}/shells").json()[0]
    assert row["status"] == "finished" and row["has_output"]
    saved = shells.get(ws / ".hivemind", "b1")
    assert saved["final_status"] == "finished"
    assert saved["output"] == str(out)
    assert saved["final_size"] == out.stat().st_size
    monkeypatch.setattr(shells, "output_path", boom)
    monkeypatch.setattr(shells, "status", boom)
    row = client.get(f"/api/ws/{slug}/shells").json()[0]
    assert row["status"] == "finished" and row["has_output"] and row["size"] == out.stat().st_size
    assert "hello" in client.get(f"/api/ws/{slug}/shells/b1/output").json()["text"]


def test_still_running_after_end_is_not_frozen(client, ws, slug, temp_root, monkeypatch):
    make(ws, ended=time.time())
    monkeypatch.setattr(shells, "status", lambda entry, path: ("running", [{"pid": 4242, "name": "node"}]))
    row = client.get(f"/api/ws/{slug}/shells").json()[0]
    assert row["status"] == "running" and row["can_stop"]
    assert "final_status" not in shells.get(ws / ".hivemind", "b1")


def test_stored_output_outside_temp_roots_is_ignored(client, ws, slug, temp_root, monkeypatch):
    secret = ws / "tasks" / "b1.output"
    secret.parent.mkdir()
    secret.write_text("secret\n", encoding="utf-8")
    make(ws, ended=time.time(), final_status="finished", output=str(secret), final_size=7)
    assert shells.stored_output(shells.get(ws / ".hivemind", "b1")) is None
    monkeypatch.setattr(shells, "output_path", lambda entry, roots=None: None)
    r = client.get(f"/api/ws/{slug}/shells/b1/output").json()
    assert r["missing"] and "secret" not in r["text"]


def test_stored_output_needs_the_task_file_name(temp_root):
    other = temp_root / "proj" / "s1" / "tasks" / "zz.output"
    other.parent.mkdir(parents=True)
    other.write_text("x", encoding="utf-8")
    assert shells.stored_output({"id": "b1", "output": str(other)}) is None
    assert shells.stored_output({"id": "zz", "output": str(other)}) == other
