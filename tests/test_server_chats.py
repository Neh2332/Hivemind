from __future__ import annotations

import json
import sys

import pytest
from fastapi.testclient import TestClient

from hivemind.registry import find_entry
from hivemind.server.app import create_app
from hivemind.transcripts import project_dir

TOKEN = "t" * 40
SID_OLD = "11111111-1111-1111-1111-111111111111"
SID_NEW = "22222222-2222-2222-2222-222222222222"


def transcript(ws, sid: str, prompt: str) -> None:
    d = project_dir(ws)
    d.mkdir(parents=True, exist_ok=True)
    lines = [
        {"type": "user", "timestamp": "2026-11-09T10:00:00Z", "message": {"role": "user", "content": prompt}},
        {"type": "assistant", "message": {"id": "m1", "usage": {"input_tokens": 1200, "output_tokens": 300}, "content": "ok"}},
    ]
    (d / f"{sid}.jsonl").write_text("\n".join(json.dumps(x) for x in lines) + "\n", encoding="utf-8")


@pytest.fixture
def client():
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c
        app.state.terms.close_all()


def test_lists_saved_chats_and_resumes_one(client, ws, monkeypatch):
    slug = find_entry(ws).slug
    transcript(ws, SID_OLD, "Fix the login page")
    transcript(ws, SID_NEW, "Add dark mode for task 4")
    data = client.get(f"/api/ws/{slug}/chats").json()
    by_id = {c["id"]: c for c in data["chats"]}
    assert set(by_id) == {SID_OLD, SID_NEW}
    assert by_id[SID_OLD]["first_prompt"] == "Fix the login page"
    assert by_id[SID_NEW]["tasks"] == [4]
    assert data["running"] is None

    monkeypatch.setattr("hivemind.paths.safe_which", lambda name: sys.executable if name == "claude" else None)
    info = client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager", "session_id": SID_OLD, "replace": True}).json()
    assert info["argv"][info["argv"].index("--resume") + 1] == SID_OLD
    assert client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager", "session_id": "../etc"}).status_code == 422


def test_session_file_that_is_not_an_object(client, ws):
    from hivemind.paths import WorkspacePaths

    WorkspacePaths(ws).session.write_text("[]", encoding="utf-8")
    r = client.get(f"/api/ws/{find_entry(ws).slug}/chats")
    assert r.status_code == 200, r.text
    assert r.json()["chats"] == [] and r.json()["last"] is None


def test_chat_title_is_the_last_title_line(client, ws):
    d = project_dir(ws)
    d.mkdir(parents=True, exist_ok=True)
    lines = [
        {"type": "user", "timestamp": "2026-11-09T10:00:00Z", "message": {"role": "user", "content": "Tidy the sidebar"}},
        {"type": "ai-title", "aiTitle": "First   guess", "sessionId": SID_OLD},
        {"type": "ai-title", "aiTitle": "Sidebar\ntidy-up", "sessionId": SID_OLD},
    ]
    (d / f"{SID_OLD}.jsonl").write_text("\n".join(json.dumps(x) for x in lines) + "\n", encoding="utf-8")
    renamed = lines[:2] + [{"type": "custom-title", "customTitle": "x" * 200, "sessionId": SID_NEW}]
    (d / f"{SID_NEW}.jsonl").write_text("\n".join(json.dumps(x) for x in renamed) + "\n", encoding="utf-8")
    transcript(ws, "33333333-3333-3333-3333-333333333333", "No title here")
    by_id = {c["id"]: c for c in client.get(f"/api/ws/{find_entry(ws).slug}/chats").json()["chats"]}
    assert by_id[SID_OLD]["title"] == "Sidebar tidy-up"
    assert by_id[SID_NEW]["title"] == "x" * 120
    assert by_id["33333333-3333-3333-3333-333333333333"]["title"] == ""
