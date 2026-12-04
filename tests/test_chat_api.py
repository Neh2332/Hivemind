from __future__ import annotations

import asyncio
import time

import pytest
from fastapi.testclient import TestClient
from fixtures.fake_sdk import load, prompts
from starlette.websockets import WebSocketDisconnect

from hivemind.agent import chatfile, session
from hivemind.registry import find_entry
from hivemind.server import chat_api, terms, terms_api
from hivemind.server.app import create_app
from hivemind.server.workspaces import root_for as resolve_root

TOKEN = "t" * 40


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


def on_loop(app, fn):
    async def run():
        return fn()

    return asyncio.run_coroutine_threadsafe(run(), app.state.loop).result(5)


def socket(client, slug, token=TOKEN):
    return client.websocket_connect(f"/api/chat/{slug}?token={token}")


def subscribe(ws, **fields):
    ws.send_json({"t": "subscribe", **fields})


def read_until(ws, pred, limit=400):
    seen = []
    for _ in range(limit):
        msg = ws.receive_json()
        seen.append(msg)
        if pred(msg):
            return seen
    raise AssertionError(f"not reached in {limit} messages")


def is_synced(msg):
    return msg["t"] == "synced"


def is_turn(msg):
    return msg["t"] == "event" and msg.get("type") == "upsert" and msg["item"]["kind"] == "turn"


def run_turn(client, slug, name="basic"):
    client.app.state.fake.use(name)
    first = prompts(load(name))[0]
    res = client.post(f"/api/ws/{slug}/chat/send", json={"text": first})
    assert res.status_code == 200
    return res


def chat_of(app, slug):
    return app.state.chats.get(slug)


def test_post_routes_need_a_token(client, slug):
    bare = TestClient(client.app)
    for path, body in (("send", {"text": "hi"}), ("interrupt", {}), ("model", {"model": "haiku"}), ("permission-mode", {"mode": "plan"}), ("unqueue", {"id": "x"}),
                       ("attachments?name=a.txt", None), ("new", None), ("retry", None), ("restart", None), ("billing-dismiss", None), ("rename", {"title": "x"}), ("earlier", {"before": "x"}),
                       ("respond", {"request_id": "x", "decision": "allow"})):
        res = bare.post(f"/api/ws/{slug}/chat/{path}", json=body)
        assert res.status_code == 401, path


def test_send_limits_give_422(client, slug):
    url = f"/api/ws/{slug}/chat/send"
    assert client.post(url, json={"text": ""}).status_code == 422
    assert client.post(url, json={"text": "x" * 200_001}).status_code == 422
    assert client.post(url, json={"text": "hi", "mode": "later"}).status_code == 422
    assert client.post(url, json={"text": "hi", "attachments": ["a"] * 11}).status_code == 422
    assert client.post(url, json={}).status_code == 422


def test_unknown_workspace_gives_404(client):
    assert client.post("/api/ws/nope/chat/send", json={"text": "hi"}).status_code == 404
    assert client.post("/api/ws/nope/chat/new").status_code == 404
    assert client.post("/api/ws/nope/chat/retry").status_code == 404
    assert client.post("/api/ws/nope/chat/restart").status_code == 404


def test_a_first_request_and_a_first_socket_build_the_chat_off_the_event_loop(client, app, slug, monkeypatch):
    import threading

    from hivemind.agent import chatfile

    loop_thread = on_loop(app, threading.get_ident)
    seen = []
    real = chatfile.load

    def spy(*args, **kw):
        seen.append(threading.get_ident())
        return real(*args, **kw)

    monkeypatch.setattr(chatfile, "load", spy)
    assert client.post(f"/api/ws/{slug}/chat/billing-dismiss").status_code == 200
    assert seen and loop_thread not in seen
    app.state.chats.sessions.clear()
    seen.clear()
    with socket(client, slug) as ws:
        subscribe(ws)
        assert ws.receive_json()["t"] == "snapshot"
    assert seen and loop_thread not in seen


def test_take_is_not_a_route(client, slug):
    assert client.post(f"/api/ws/{slug}/chat/take").status_code in (404, 405)


def test_send_to_a_busy_chat_gives_409_and_a_bad_attachment_name_gives_422(client, app, slug):
    app.state.fake.use("interrupt")
    first = prompts(load("interrupt"))[0]
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": first}).status_code == 200
    res = client.post(f"/api/ws/{slug}/chat/send", json={"text": "again"})
    assert res.status_code == 409
    res = client.post(f"/api/ws/{slug}/chat/send", json={"text": "x", "attachments": ["a"], "mode": "queue"})
    assert res.status_code == 422 and "attachment name" in res.json()["detail"]
    assert client.post(f"/api/ws/{slug}/chat/interrupt").status_code == 200


def test_retry_refuses_while_a_finding_remains_and_goes_idle_after_it_is_removed(client, app, slug, monkeypatch):
    url = f"/api/ws/{slug}/chat/retry"
    monkeypatch.setenv("ANTHROPIC_FOO_KEY", "secret-value-123")
    res = client.post(f"/api/ws/{slug}/chat/send", json={"text": "hello"})
    assert res.status_code == 409 and "ANTHROPIC_FOO_KEY" in res.json()["detail"]
    assert "secret-value-123" not in res.text
    res = client.post(url)
    assert res.status_code == 409 and "ANTHROPIC_FOO_KEY" in res.json()["detail"]
    monkeypatch.delenv("ANTHROPIC_FOO_KEY")
    res = client.post(url)
    assert res.status_code == 200
    assert res.json()["state"] == "idle" and res.json()["refused"] is None and res.json()["connected"] is False
    assert app.state.fake.clients == []


def wait_for_running_tool(chat):
    deadline = time.monotonic() + 5
    while not any((i.get("tool") or {}).get("status") == "running" for i in list(chat.items.values())):
        assert time.monotonic() < deadline
        time.sleep(0.02)


def test_restart_stops_the_turn_provisions_and_reconnects_with_resume(client, app, slug, ws, monkeypatch):
    provisioned = []
    monkeypatch.setattr(terms_api, "_provision", lambda root: provisioned.append(root))
    app.state.fake.use("interrupt", "basic")
    first = prompts(load("interrupt"))[0]
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": first}).status_code == 200
    chat = chat_of(app, slug)
    wait_for_running_tool(chat)
    sid, created = chat.session_id, chat.created
    assert len(provisioned) == 1
    res = client.post(f"/api/ws/{slug}/chat/restart")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["state"] == "idle" and body["connected"] is True and body["session_id"] == sid
    assert len(app.state.fake.clients) == 2 and app.state.fake.options[1].resume == sid and not app.state.fake.options[1].session_id
    assert len(provisioned) == 2 and chat.created > created
    assert not any((i.get("tool") or {}).get("status") == "running" for i in chat.items.values())


def test_restart_with_no_session_id_only_drops(client, app, slug, monkeypatch):
    provisioned = []
    monkeypatch.setattr(terms_api, "_provision", lambda root: provisioned.append(root))
    chat = on_loop(app, lambda: app.state.chats.get_or_create(slug, resolve_root(slug)))
    assert chat.session_id == ""
    res = client.post(f"/api/ws/{slug}/chat/restart")
    assert res.status_code == 200
    assert res.json()["connected"] is False and res.json()["state"] == "idle"
    assert app.state.fake.clients == [] and provisioned == [] and chat.needs_provision is True


def test_restart_gives_409_with_the_refusal_text_when_a_finding_remains(client, app, slug, monkeypatch):
    app.state.fake.use("basic")
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": prompts(load("basic"))[0]}).status_code == 200
    monkeypatch.setenv("ANTHROPIC_FOO_KEY", "secret-value-123")
    res = client.post(f"/api/ws/{slug}/chat/restart")
    assert res.status_code == 409 and "ANTHROPIC_FOO_KEY" in res.json()["detail"] and "secret-value-123" not in res.text
    assert len(app.state.fake.clients) == 1


def test_a_turn_runs_through_send_and_the_socket_streams_it(client, app, slug):
    with socket(client, slug) as ws:
        subscribe(ws)
        snap = ws.receive_json()
        assert snap["t"] == "snapshot" and snap["items"] == [] and snap["state"]["state"] == "idle"
        assert ws.receive_json() == {"t": "synced"}
        run_turn(client, slug)
        got = read_until(ws, is_turn)
        users = [m for m in got if m["t"] == "event" and m.get("type") == "upsert" and m["item"]["kind"] == "user"]
        assert len(users) == 1 and users[0]["item"]["text"].startswith("Spike test")
        seqs = [m["seq"] for m in got if m["t"] == "event"]
        assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs) and seqs[0] == snap["seq"] + 1
    assert app.state.terms.manager_for(slug) is None


def test_a_cursor_replays_the_missed_events_then_synced(client, app, slug):
    run_turn(client, slug)
    chat = chat_of(app, slug)
    deadline = time.monotonic() + 5
    while not any(i.startswith("turn:") for i in chat.order):
        assert time.monotonic() < deadline
        time.sleep(0.02)
    time.sleep(0.1)
    top, epoch = chat.seq, chat.epoch
    with socket(client, slug) as ws:
        subscribe(ws, epoch=epoch, after_seq=top - 3)
        got = read_until(ws, is_synced)
        assert [m["seq"] for m in got[:-1]] == [top - 2, top - 1, top] and all(m["t"] == "event" for m in got[:-1])
    with socket(client, slug) as ws:
        subscribe(ws, epoch=epoch, after_seq=top)
        assert ws.receive_json() == {"t": "synced"}


def test_a_gap_over_500_gets_a_snapshot(client, app, slug):
    run_turn(client, slug)
    chat = chat_of(app, slug)
    deadline = time.monotonic() + 5
    while not any(i.startswith("turn:") for i in chat.order):
        assert time.monotonic() < deadline
        time.sleep(0.02)
    time.sleep(0.1)
    epoch = chat.epoch
    old = chat.seq
    on_loop(app, lambda: setattr(chat, "seq", chat.seq + 600))
    with socket(client, slug) as ws:
        subscribe(ws, epoch=epoch, after_seq=old)
        snap = ws.receive_json()
        assert snap["t"] == "snapshot" and snap["seq"] == old + 600 and snap["order"]
        assert ws.receive_json() == {"t": "synced"}


def test_a_different_epoch_or_a_missing_or_future_cursor_gets_a_snapshot(client, app, slug):
    chat = chat_of(app, slug) or on_loop(app, lambda: app.state.chats.get_or_create(slug, find_entry_root(slug)))
    cases = [dict(epoch="other", after_seq=0), dict(epoch=chat.epoch), dict(epoch=chat.epoch, after_seq=chat.seq + 5), dict(epoch=chat.epoch, after_seq=-1)]
    for fields in cases:
        with socket(client, slug) as ws:
            subscribe(ws, **fields)
            snap = ws.receive_json()
            assert snap["t"] == "snapshot" and snap["epoch"] == chat.epoch, fields
            assert ws.receive_json() == {"t": "synced"}


def find_entry_root(slug):
    from hivemind.server.workspaces import root_for

    return root_for(slug)


def test_an_event_emitted_while_the_snapshot_is_built_arrives_exactly_once(client, app, slug):
    chat = on_loop(app, lambda: app.state.chats.get_or_create(slug, find_entry_root(slug)))
    real = chat.snapshot
    for before in (True, False):
        def wrapped(before=before):
            if before:
                chat._emit({"type": "state", "state": {"error": "before"}})
                return real()
            snap = real()
            chat._emit({"type": "state", "state": {"error": "after"}})
            return snap

        chat.snapshot = wrapped
        try:
            with socket(client, slug) as ws:
                subscribe(ws)
                snap = ws.receive_json()
                assert ws.receive_json() == {"t": "synced"}
                on_loop(app, lambda: chat._emit({"type": "state", "state": {"error": "marker"}}))
                got = read_until(ws, lambda m: m["t"] == "event" and m["state"].get("error") == "marker")
                tagged = [m for m in got if m["state"].get("error") in ("before", "after")]
                if before:
                    assert tagged == [] and snap["seq"] >= 1
                else:
                    assert [m["state"]["error"] for m in tagged] == ["after"] and tagged[0]["seq"] == snap["seq"] + 1
                seqs = [m["seq"] for m in got]
                assert len(set(seqs)) == len(seqs)
        finally:
            chat.snapshot = real


def test_a_snapshot_taken_mid_stream_carries_the_text_so_far(client, app, slug):
    chat = on_loop(app, lambda: app.state.chats.get_or_create(slug, find_entry_root(slug)))

    def stream():
        chat._put({"id": "assistant:s", "kind": "assistant", "ts": "t", "turn": 1, "text": "Hel", "streaming": True})
        chat._delta("assistant:s", "lo wor")

    on_loop(app, stream)
    with socket(client, slug) as ws:
        subscribe(ws)
        snap = ws.receive_json()
        item = next(i for i in snap["items"] if i["id"] == "assistant:s")
        assert item["text"] == "Hello wor" and item["streaming"] is True
        assert ws.receive_json() == {"t": "synced"}
        on_loop(app, lambda: chat._delta("assistant:s", "ld"))
        msg = read_until(ws, lambda m: m.get("type") == "delta")[-1]
        assert msg["id"] == "assistant:s" and msg["text"] == "ld"


def test_a_new_chat_pushes_a_snapshot_of_the_new_epoch(client, app, slug):
    with socket(client, slug) as ws:
        subscribe(ws)
        first = ws.receive_json()
        ws.receive_json()
        res = client.post(f"/api/ws/{slug}/chat/new")
        assert res.status_code == 200 and res.json()["chat_id"] != first["state"]["chat_id"]
        snap = read_until(ws, lambda m: m["t"] == "snapshot")[-1]
        assert snap["epoch"] != first["epoch"] and snap["seq"] == 0 and snap["items"] == []


def test_overflow_closes_with_1013(client, app, slug, monkeypatch):
    monkeypatch.setattr(chat_api, "QUEUE_MAX", 2)
    chat = on_loop(app, lambda: app.state.chats.get_or_create(slug, find_entry_root(slug)))
    with socket(client, slug) as ws:
        subscribe(ws)
        ws.receive_json()
        assert ws.receive_json() == {"t": "synced"}

        def flood():
            for i in range(6):
                chat._emit({"type": "state", "state": {"error": str(i)}})

        on_loop(app, flood)
        with pytest.raises(WebSocketDisconnect) as exc:
            for _ in range(10):
                ws.receive_json()
        assert exc.value.code == 1013


def test_the_socket_refuses_a_bad_token_and_an_unknown_workspace(client, slug):
    with pytest.raises(WebSocketDisconnect) as exc:
        with socket(client, slug, token="nope") as ws:
            ws.receive_json()
    assert exc.value.code == 4401
    with pytest.raises(WebSocketDisconnect) as exc:
        with socket(client, "unknown-ws") as ws:
            ws.receive_json()
    assert exc.value.code == 4404


def test_the_socket_closes_when_the_first_message_is_not_a_subscribe(client, slug):
    with socket(client, slug) as ws:
        ws.send_json({"t": "hello"})
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
        assert exc.value.code == 4400


def test_a_binary_first_frame_closes_with_4400(client, slug):
    with socket(client, slug) as ws:
        ws.send_bytes(b"ab")
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
        assert exc.value.code == 4400


def test_the_socket_refuses_a_wrong_origin_and_a_wrong_host(client, slug):
    for headers in ({"Origin": "http://evil.example"}, {"Host": "evil.example"}):
        with pytest.raises(WebSocketDisconnect) as exc:
            with client.websocket_connect(f"/api/chat/{slug}?token={TOKEN}", headers=headers) as ws:
                ws.receive_json()
        assert exc.value.code == 4401, headers


def test_interrupt_drops_the_process_and_force_is_accepted(client, app, slug):
    app.state.fake.use("interrupt")
    first = prompts(load("interrupt"))[0]
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": first}).status_code == 200
    chat = chat_of(app, slug)
    deadline = time.monotonic() + 5
    while not any((i.get("tool") or {}).get("status") == "running" for i in list(chat.items.values())):
        assert time.monotonic() < deadline
        time.sleep(0.02)
    res = client.post(f"/api/ws/{slug}/chat/interrupt", json={"force": False})
    assert res.status_code == 200 and res.json()["state"] == "idle" and res.json()["connected"] is False
    res = client.post(f"/api/ws/{slug}/chat/interrupt", json={"force": True})
    assert res.status_code == 200 and res.json()["state"] == "idle"
    assert client.post(f"/api/ws/{slug}/chat/interrupt").status_code == 200


def test_shutting_the_app_down_closes_the_chat_process(app, slug):
    app.state.fake.use("basic")
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        assert c.post(f"/api/ws/{slug}/chat/send", json={"text": prompts(load("basic"))[0]}).status_code == 200
        chat = chat_of(app, slug)
        deadline = time.monotonic() + 5
        while not chat.connected:
            assert time.monotonic() < deadline
            time.sleep(0.02)
    assert app.state.fake.clients[0].disconnected
    assert app.state.chats.sessions == {}


def test_billing_dismiss_clears_the_billing_state(client, app, slug):
    run_turn(client, slug, "ratelimit")
    chat = chat_of(app, slug)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and not (chat.billing and chat.state == "idle"):
        time.sleep(0.02)
    assert chat.billing["kind"] == "spend_limit"
    res = client.post(f"/api/ws/{slug}/chat/billing-dismiss")
    assert res.status_code == 200 and res.json()["billing"] is None
    assert chat.billing is None
    assert client.post("/api/ws/nope/chat/billing-dismiss").status_code == 404


def test_earlier_pages_back_to_the_first_item_and_validates_its_body(client, app, slug):
    run_turn(client, slug)
    chat = chat_of(app, slug)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and not (chat.state == "idle" and any(i.startswith("turn:") for i in chat.order)):
        time.sleep(0.02)
    order = list(chat.order)
    url = f"/api/ws/{slug}/chat/earlier"
    last = client.post(url, json={"before": order[-1], "limit": 2}).json()["items"]
    assert [i["id"] for i in last] == order[-3:-1]
    everything = client.post(url, json={"before": order[-1], "limit": 300}).json()["items"]
    assert [i["id"] for i in everything] == order[:-1]
    assert client.post(url, json={"before": order[0]}).json() == {"items": []}
    assert client.post(url, json={"before": "nope"}).json() == {"items": []}
    assert client.post(url, json={"before": order[-1], "limit": 301}).status_code == 422
    assert client.post(url, json={"before": order[-1], "limit": 0}).status_code == 422
    assert client.post(url, json={"before": ""}).status_code == 422
    assert client.post("/api/ws/nope/chat/earlier", json={"before": "x"}).status_code == 404


QUESTION = {"questions": [{"question": "Which layout?", "options": [{"label": "Grid"}, {"label": "List"}], "multiSelect": False},
                          {"question": "Which parts?", "options": [{"label": "Header"}, {"label": "Footer"}], "multiSelect": True}]}


def ask_on_loop(app, slug, tool, tin, tool_use_id="toolu_01"):
    from claude_agent_sdk.types import ToolPermissionContext

    chat = chat_of(app, slug)
    future = asyncio.run_coroutine_threadsafe(chat.requests.can_use_tool(tool, tin, ToolPermissionContext(tool_use_id=tool_use_id)), app.state.loop)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and not on_loop(app, lambda: chat.requests.pending()):
        time.sleep(0.02)
    return future, on_loop(app, lambda: chat.requests.pending()[0].rid)


def connected_chat(client, app, slug):
    run_turn(client, slug)
    chat = chat_of(app, slug)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and not (chat.state == "idle" and any(i.startswith("turn:") for i in chat.order)):
        time.sleep(0.02)
    assert chat.connected
    return chat


def test_respond_limits_give_422(client, slug):
    url = f"/api/ws/{slug}/chat/respond"
    assert client.post(url, json={}).status_code == 422
    assert client.post(url, json={"request_id": ""}).status_code == 422
    assert client.post(url, json={"request_id": "x" * 65}).status_code == 422
    assert client.post(url, json={"request_id": "x", "decision": "maybe"}).status_code == 422
    assert client.post(url, json={"request_id": "x", "message": "m" * 2001}).status_code == 422
    assert client.post(url, json={"request_id": "x", "answers": {f"q{i}": "a" for i in range(21)}}).status_code == 422
    assert client.post(url, json={"request_id": "x", "answers": {"q": "a" * 2001}}).status_code == 422
    assert client.post(url, json={"request_id": "x", "answers": {"q": ["a"] * 21}}).status_code == 422
    assert client.post(url, json={"request_id": "x", "answers": {"q": 5}}).status_code == 422
    assert client.post("/api/ws/nope/chat/respond", json={"request_id": "x", "decision": "allow"}).status_code == 404


def test_respond_to_an_unknown_request_gives_404(client, slug):
    res = client.post(f"/api/ws/{slug}/chat/respond", json={"request_id": "nope", "decision": "allow"})
    assert res.status_code == 404 and "unknown or already answered" in res.json()["detail"]


def test_respond_gives_409_when_the_session_has_no_process(client, app, slug):
    client.post(f"/api/ws/{slug}/chat/retry")
    future, rid = ask_on_loop(app, slug, "AskUserQuestion", QUESTION)
    assert not chat_of(app, slug).connected
    res = client.post(f"/api/ws/{slug}/chat/respond", json={"request_id": rid, "answers": {"Which layout?": "Grid", "Which parts?": ["Header"]}})
    assert res.status_code == 409 and res.json()["detail"] == "Claude is not running."
    on_loop(app, chat_of(app, slug).requests.withdraw_all)
    assert future.result(5).message == "Withdrawn."


def test_respond_answers_a_question_and_a_second_answer_gives_404(client, app, slug):
    chat = connected_chat(client, app, slug)
    future, rid = ask_on_loop(app, slug, "AskUserQuestion", QUESTION)
    url = f"/api/ws/{slug}/chat/respond"
    bad = client.post(url, json={"request_id": rid, "answers": {"Which layout?": "Grid"}})
    assert bad.status_code == 422 and "Missing" in bad.json()["detail"]
    bad = client.post(url, json={"request_id": rid, "decision": "allow"})
    assert bad.status_code == 422
    res = client.post(url, json={"request_id": rid, "answers": {"Which layout?": "Grid", "Which parts?": ["Header", "Footer"]}})
    assert res.status_code == 200 and res.json()["chat_id"] == chat.chat_id
    result = future.result(5)
    assert result.updated_input["answers"] == {"Which layout?": "Grid", "Which parts?": "Header, Footer"}
    assert chat.items[f"request:{rid}"]["request"]["state"] == "answered"
    assert client.post(url, json={"request_id": rid, "answers": {}}).status_code == 404


def test_respond_answers_a_plan_with_approve_and_keep_planning(client, app, slug):
    connected_chat(client, app, slug)
    url = f"/api/ws/{slug}/chat/respond"
    future, rid = ask_on_loop(app, slug, "ExitPlanMode", {"plan": "# Plan"})
    assert client.post(url, json={"request_id": rid}).status_code == 422
    assert client.post(url, json={"request_id": rid, "decision": "allow"}).status_code == 200
    assert future.result(5).behavior == "allow"
    future, rid = ask_on_loop(app, slug, "ExitPlanMode", {"plan": "# Plan"}, "toolu_02")
    assert client.post(url, json={"request_id": rid, "decision": "keep_planning", "message": "Add tests."}).status_code == 200
    result = future.result(5)
    assert result.behavior == "deny" and result.message == "Add tests."


def test_respond_answers_a_full_control_ask_card_and_refuses_a_queue_entry(client, app, slug, monkeypatch):
    from hivemind import approvals

    chat = connected_chat(client, app, slug)
    on_loop(app, lambda: (setattr(chat, "mode", "auto"), setattr(chat, "_reported_mode", "auto")))
    url = f"/api/ws/{slug}/chat/respond"
    future, rid = ask_on_loop(app, slug, "Bash", {"command": "ls -la"})
    assert chat.items[f"request:{rid}"]["request"]["kind"] == "ask"
    assert client.post(url, json={"request_id": rid, "decision": "deny"}).status_code == 200
    assert future.result(5).behavior == "deny"
    on_loop(app, lambda: (setattr(chat, "mode", "default"), setattr(chat, "_reported_mode", "default")))
    approvals.touch_heartbeat(chat.root / ".hivemind")
    monkeypatch.setattr(approvals, "wait", lambda hm, rid, *a, **k: time.sleep(0.5))
    future, rid = ask_on_loop(app, slug, "Bash", {"command": "ls -la"}, "toolu_02")
    res = client.post(url, json={"request_id": rid, "decision": "allow"})
    assert res.status_code == 422 and "approvals route" in res.json()["detail"]
    assert future.result(5).behavior == "deny"


def test_model_and_permission_mode_validate_their_values(client, slug):
    model, mode = f"/api/ws/{slug}/chat/model", f"/api/ws/{slug}/chat/permission-mode"
    for body in ({}, {"model": "gpt"}, {"model": "claude-opus-5-5"}, {"model": ""}):
        assert client.post(model, json=body).status_code == 422
    for body in ({}, {"mode": "dontAsk"}, {"mode": "root"}, {"mode": ""}):
        assert client.post(mode, json=body).status_code == 422


def test_model_and_permission_mode_set_the_live_client_and_the_state(client, app, slug):
    chat = connected_chat(client, app, slug)
    res = client.post(f"/api/ws/{slug}/chat/model", json={"model": "haiku"})
    assert res.status_code == 200 and res.json()["model"] == "haiku"
    for value in ("acceptEdits", "plan", "default", "auto"):
        res = client.post(f"/api/ws/{slug}/chat/permission-mode", json={"mode": value})
        assert res.status_code == 200 and res.json()["mode"] == value
    calls = app.state.fake.clients[0].calls
    assert ("set_model", "haiku") in calls
    assert [c[1] for c in calls if c[0] == "set_permission_mode"] == ["acceptEdits", "plan", "default", "auto"]
    assert chat.connected


def test_bypass_through_the_route_restarts_claude_on_the_next_send(client, app, slug):
    chat = connected_chat(client, app, slug)
    res = client.post(f"/api/ws/{slug}/chat/permission-mode", json={"mode": "bypassPermissions"})
    assert res.status_code == 200
    body = res.json()
    assert body["mode"] == "bypassPermissions" and body["connected"] is False and body["state"] == "idle"
    assert not any(c[0] == "set_permission_mode" for c in app.state.fake.clients[0].calls)
    app.state.fake.use("basic")
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": prompts(load("basic"))[0]}).status_code == 200
    assert app.state.fake.options[-1].permission_mode == "bypassPermissions" and chat.mode == "bypassPermissions"


def test_unqueue_validates_removes_and_answers_404_for_an_unknown_id(client, app, slug):
    url = f"/api/ws/{slug}/chat/unqueue"
    assert client.post(url, json={}).status_code == 422
    assert client.post(url, json={"id": ""}).status_code == 422
    assert client.post(url, json={"id": "x" * 81}).status_code == 422
    assert client.post(url, json={"id": "user:missing"}).status_code == 404
    app.state.fake.use("interrupt")
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": prompts(load("interrupt"))[0]}).status_code == 200
    queued = client.post(f"/api/ws/{slug}/chat/send", json={"text": "later", "mode": "queue"}).json()["queued"]
    assert [q["text"] for q in queued] == ["later"]
    res = client.post(url, json={"id": queued[0]["id"], "send": True})
    assert res.status_code == 409
    res = client.post(url, json={"id": queued[0]["id"]})
    assert res.status_code == 200 and res.json()["queued"] == []
    assert client.post(f"/api/ws/{slug}/chat/interrupt").status_code == 200


def test_unqueue_with_steer_through_the_route_restarts_with_that_text(client, app, slug):
    app.state.fake.use("interrupt", "basic")
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": prompts(load("interrupt"))[0]}).status_code == 200
    steer = prompts(load("basic"))[0]
    queued = client.post(f"/api/ws/{slug}/chat/send", json={"text": steer, "mode": "queue"}).json()["queued"]
    res = client.post(f"/api/ws/{slug}/chat/unqueue", json={"id": queued[0]["id"], "steer": True})
    assert res.status_code == 200 and res.json()["queued"] == []
    assert len(app.state.fake.clients) == 2 and app.state.fake.options[1].resume


def test_rename_validates_the_title_and_unknown_workspaces_give_404(client, slug):
    url = f"/api/ws/{slug}/chat/rename"
    assert client.post(url, json={}).status_code == 422
    assert client.post(url, json={"title": ""}).status_code == 422
    assert client.post(url, json={"title": "   "}).status_code == 422
    assert client.post(url, json={"title": "\n\t\x00"}).status_code == 422
    assert client.post(url, json={"title": "x" * 81}).status_code == 422
    assert client.post(url, json={"title": "x" * 3000}).status_code == 422
    assert client.post(url, json={"title": "x" * 80}).status_code == 200
    assert client.post("/api/ws/nope/chat/rename", json={"title": "a"}).status_code == 404


def test_rename_strips_control_characters_and_updates_the_index(client, app, slug):
    chat = connected_chat(client, app, slug)
    res = client.post(f"/api/ws/{slug}/chat/rename", json={"title": "  Fix\x00 the\nbug\x1b  "})
    assert res.status_code == 200 and res.json()["title"] == "Fix thebug"
    assert chat.title == "Fix thebug"
    entry = next(c for c in chatfile.index_get(chat.root) if c["chat_id"] == chat.chat_id)
    assert entry["title"] == "Fix thebug" and entry["session_id"] == chat.session_id


def test_rename_drops_invisible_format_and_separator_characters(client, app, slug):
    url = f"/api/ws/{slug}/chat/rename"
    assert client.post(url, json={"title": "​​"}).status_code == 422
    assert client.post(url, json={"title": "  "}).status_code == 422
    res = client.post(url, json={"title": "a‮b"})
    assert res.status_code == 200 and res.json()["title"] == "ab"


def test_the_twenty_first_queued_message_is_refused_with_409(client, app, slug):
    app.state.fake.use("interrupt")
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": prompts(load("interrupt"))[0]}).status_code == 200
    for n in range(20):
        assert client.post(f"/api/ws/{slug}/chat/send", json={"text": f"q{n}", "mode": "queue"}).status_code == 200
    res = client.post(f"/api/ws/{slug}/chat/send", json={"text": "one more", "mode": "queue"})
    assert res.status_code == 409 and res.json()["detail"] == "Up to 20 messages can wait in the queue."
    assert len(chat_of(app, slug).queue) == 20
    assert client.post(f"/api/ws/{slug}/chat/interrupt").status_code == 200


def test_the_new_title_is_in_the_next_snapshot_and_is_emitted_as_a_state_event(client, app, slug):
    chat = chat_of(app, slug) or on_loop(app, lambda: app.state.chats.get_or_create(slug, find_entry_root(slug)))
    with socket(client, slug) as ws:
        subscribe(ws)
        assert ws.receive_json()["state"]["title"] == ""
        assert ws.receive_json() == {"t": "synced"}
        assert client.post(f"/api/ws/{slug}/chat/rename", json={"title": "Plan"}).status_code == 200
        seen = read_until(ws, lambda m: m["t"] == "event" and m.get("type") == "state" and "title" in m["state"])
        assert seen[-1]["state"]["title"] == "Plan"
    with socket(client, slug) as ws:
        subscribe(ws)
        assert ws.receive_json()["state"]["title"] == "Plan"
    assert chat.title == "Plan"
