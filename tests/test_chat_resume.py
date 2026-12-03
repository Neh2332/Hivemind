from __future__ import annotations

import json
import shutil
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from fixtures.fake_sdk import load, prompts

from hivemind import accounts, transcripts
from hivemind.agent import chatfile, history, session
from hivemind.registry import find_entry
from hivemind.server import terms, terms_api
from hivemind.server.app import create_app

TOKEN = "t" * 40
TRANSCRIPT = Path(__file__).parent / "fixtures" / "chat_transcript.jsonl"
SID_A = "11111111-1111-1111-1111-111111111111"
SID_B = "22222222-2222-2222-2222-222222222222"
SID_C = "33333333-3333-3333-3333-333333333333"
CHAT_A = "aaaaaaaaaaaa"
CHAT_B = "bbbbbbbbbbbb"
STAMP = "2026-11-09T10:00:00Z"


async def allow(tool, tin, ctx):
    from claude_agent_sdk import PermissionResultAllow

    return PermissionResultAllow()


@pytest.fixture
def app(ws, fake_sdk, monkeypatch):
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
    return app


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def write_transcript(ws, sid: str, prompt: str) -> None:
    folder = transcripts.project_dir(ws)
    folder.mkdir(parents=True, exist_ok=True)
    lines = [
        {"type": "user", "timestamp": STAMP, "message": {"role": "user", "content": prompt}},
        {"type": "assistant", "message": {"id": "m1", "usage": {"input_tokens": 10, "output_tokens": 5}, "content": "ok"}},
    ]
    (folder / f"{sid}.jsonl").write_text("\n".join(json.dumps(x) for x in lines) + "\n", encoding="utf-8")


def index(ws, chat_id: str, sid: str, title: str = "", updated: str = STAMP) -> None:
    chatfile.index_put(ws, chat_id, sid, title, STAMP, updated)


def user_item(text: str, n: int = 1) -> dict:
    return {"id": f"user:{n}", "kind": "user", "ts": STAMP, "turn": 0, "text": text}


def rows_by_id(client, slug) -> dict:
    return {c["id"]: c for c in client.get(f"/api/ws/{slug}/chats").json()["chats"]}


def test_the_list_merges_the_chat_index_with_transcripts_by_session_id(client, ws, slug):
    write_transcript(ws, SID_A, "Fix the login page")
    write_transcript(ws, SID_C, "Only in a shell")
    index(ws, CHAT_A, SID_A, "Renamed chat")
    index(ws, CHAT_B, SID_B, "", "2026-11-10T10:00:00Z")
    chatfile.append(ws, CHAT_B, user_item("  Plan the\nrelease  "))
    data = client.get(f"/api/ws/{slug}/chats").json()
    rows = {c["id"]: c for c in data["chats"]}
    assert set(rows) == {SID_A, SID_B, SID_C} and len(data["chats"]) == 3
    assert rows[SID_A]["source"] == "chat" and rows[SID_A]["chat_id"] == CHAT_A and rows[SID_A]["title"] == "Renamed chat"
    assert rows[SID_A]["first_prompt"] == "Fix the login page" and rows[SID_A]["total_tokens"] == 15
    assert rows[SID_B]["source"] == "chat" and rows[SID_B]["chat_id"] == CHAT_B
    assert rows[SID_B]["first_prompt"] == "Plan the release" and rows[SID_B]["started"] == STAMP and rows[SID_B]["tasks"] == []
    assert rows[SID_C]["source"] == "transcript" and rows[SID_C]["chat_id"] is None
    updated = [c["updated"] for c in data["chats"]]
    assert updated == sorted(updated, reverse=True) and rows[SID_B]["updated"] > 0


def test_the_list_skips_index_entries_without_a_session_id_and_honours_the_limit(client, ws, slug):
    index(ws, CHAT_A, "")
    for n in range(3):
        write_transcript(ws, f"0000000{n}-0000-0000-0000-000000000000", f"prompt {n}")
    everything = client.get(f"/api/ws/{slug}/chats").json()["chats"]
    assert len(everything) == 3 and all(c["chat_id"] is None for c in everything)
    assert len(client.get(f"/api/ws/{slug}/chats?limit=2").json()["chats"]) == 2


def test_running_is_the_chat_state_summary(client, app, ws, slug):
    assert client.get(f"/api/ws/{slug}/chats").json()["running"] is None
    assert client.post(f"/api/ws/{slug}/chat/billing-dismiss").status_code == 200
    chat = app.state.chats.get(slug)
    data = client.get(f"/api/ws/{slug}/chats").json()
    assert data["running"] == {"chat_id": chat.chat_id, "state": "idle", "session_id": None}
    app.state.fake.use("basic")
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": prompts(load("basic"))[0]}).status_code == 200
    data = client.get(f"/api/ws/{slug}/chats").json()
    assert data["running"]["session_id"] == chat.session_id and data["last"] == chat.session_id


def test_last_is_the_saved_session_only_while_no_chat_exists_and_is_empty_after_new(client, app, ws, slug):
    from hivemind.paths import WorkspacePaths

    path = WorkspacePaths(ws).session
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"session_id": SID_A}), encoding="utf-8")
    assert app.state.chats.get(slug) is None
    assert client.get(f"/api/ws/{slug}/chats").json()["last"] == SID_A
    app.state.fake.use("basic")
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": prompts(load("basic"))[0]}).status_code == 200
    chat = app.state.chats.get(slug)
    assert client.get(f"/api/ws/{slug}/chats").json()["last"] == chat.session_id
    first = chat.session_id
    assert client.post(f"/api/ws/{slug}/chat/new").status_code == 200
    data = client.get(f"/api/ws/{slug}/chats").json()
    assert data["last"] is None and data["last"] != first


def test_resume_of_an_indexed_chat_restores_its_items_without_a_transcript_read(client, app, ws, slug, monkeypatch):
    index(ws, CHAT_A, SID_A, "Mine")
    chatfile.append(ws, CHAT_A, user_item("hello again"))
    monkeypatch.setattr(history, "load_transcript", lambda path: pytest.fail("the transcript was read"))
    res = client.post(f"/api/ws/{slug}/chat/resume", json={"session_id": SID_A})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["chat_id"] == CHAT_A and body["session_id"] == SID_A and body["title"] == "Mine" and body["connected"] is False
    chat = app.state.chats.get(slug)
    assert chat.order == ["user:1"] and chat.items["user:1"]["text"] == "hello again" and chat.known
    assert app.state.fake.clients == []


def test_resume_of_a_session_with_only_a_transcript_builds_the_items_from_it(client, app, ws, slug):
    folder = transcripts.project_dir_for(ws, accounts.active().home)
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / f"{SID_A}.jsonl"
    shutil.copyfile(TRANSCRIPT, target)
    try:
        res = client.post(f"/api/ws/{slug}/chat/resume", json={"session_id": SID_A})
        assert res.status_code == 200, res.text
        chat = app.state.chats.get(slug)
        expected = [i["id"] for i in history.load_transcript(target)]
        assert expected and chat.order == expected and chat.session_id == SID_A
        assert chatfile.items_path(ws, chat.chat_id).exists()
    finally:
        target.unlink()


def test_resume_connects_on_the_next_send_after_the_background_check(client, app, ws, slug, monkeypatch):
    seen = []
    monkeypatch.setattr(terms, "free_background_chat", lambda argv, root, config_dir="": seen.append(argv))
    index(ws, CHAT_A, SID_A)
    app.state.fake.use("basic")
    assert client.post(f"/api/ws/{slug}/chat/resume", json={"session_id": SID_A}).status_code == 200
    assert seen == [] and app.state.fake.clients == []
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": prompts(load("basic"))[0]}).status_code == 200
    assert len(seen) == 1 and seen[0][-2:] == ["--resume", SID_A]
    assert app.state.fake.options[0].resume == SID_A


def test_a_busy_background_session_gives_409_with_its_message(client, app, ws, slug, monkeypatch):
    def busy(argv, root, config_dir=""):
        raise terms.TermError("This chat is still working as a background session. Wait for it to finish.")

    monkeypatch.setattr(terms, "free_background_chat", busy)
    index(ws, CHAT_A, SID_A)
    assert client.post(f"/api/ws/{slug}/chat/resume", json={"session_id": SID_A}).status_code == 200
    res = client.post(f"/api/ws/{slug}/chat/send", json={"text": "hi"})
    assert res.status_code == 409 and "still working as a background session" in res.json()["detail"]
    assert app.state.fake.clients == []


def test_resume_stops_a_running_turn_and_switches_the_chat(client, app, ws, slug):
    app.state.fake.use("interrupt")
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": prompts(load("interrupt"))[0]}).status_code == 200
    chat = app.state.chats.get(slug)
    deadline = time.monotonic() + 5
    while not any((i.get("tool") or {}).get("status") == "running" for i in list(chat.items.values())):
        assert time.monotonic() < deadline
        time.sleep(0.02)
    old_chat = chat.chat_id
    index(ws, CHAT_A, SID_A)
    chatfile.append(ws, CHAT_A, user_item("other chat"))
    res = client.post(f"/api/ws/{slug}/chat/resume", json={"session_id": SID_A})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["state"] == "idle" and body["connected"] is False and body["chat_id"] == CHAT_A and body["chat_id"] != old_chat
    assert chat.order == ["user:1"]


def test_an_invalid_session_id_gives_422(client, slug):
    url = f"/api/ws/{slug}/chat/resume"
    for bad in ("../etc", "short", "x" * 65, "not hex!!", ""):
        assert client.post(url, json={"session_id": bad}).status_code == 422, bad
    assert client.post(url, json={}).status_code == 422
    assert client.post(url).status_code == 422


def test_resume_needs_a_token_and_a_known_workspace(client, slug):
    bare = TestClient(client.app)
    assert bare.post(f"/api/ws/{slug}/chat/resume", json={"session_id": SID_A}).status_code == 401
    assert client.post("/api/ws/nope/chat/resume", json={"session_id": SID_A}).status_code == 404
