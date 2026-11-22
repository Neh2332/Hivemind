from __future__ import annotations

import contextlib
import time

import pytest
from fastapi.testclient import TestClient
from test_server_chat import Socket

from hivemind.registry import find_entry
from hivemind.server.app import create_app

TOKEN = "t" * 40
PASTE = b"\x1b[200~"
PASTE_END = b"\x1b[201~"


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
def manager(client, slug):
    def open_manager() -> str:
        r = client.post(f"/api/ws/{slug}/terminals", json={"kind": "manager", "rows": 24, "cols": 100})
        assert r.status_code == 201, r.text
        return r.json()["id"]

    return open_manager


def send(client, sid: str, data: str, submit: bool = False) -> None:
    assert client.post(f"/api/terminals/{sid}/input", json={"data": data, "submit": submit}).json()["ok"]


def command(client, sid: str, text: str) -> None:
    send(client, sid, text)
    send(client, sid, "\r")


class Chat(Socket):
    def __init__(self, ws):
        super().__init__(ws)
        self.seen: list[dict] = []
        self.pos = 0

    def item(self, **match) -> dict:
        for _ in range(40):
            while self.pos < len(self.seen):
                item = self.seen[self.pos]
                self.pos += 1
                if all(item.get(k) == v for k, v in match.items()):
                    return item
            self.seen += self.recv().get("items", [])
        pytest.fail(f"no chat item matching {match}")


@contextlib.contextmanager
def chat(client, sid: str):
    with client.websocket_connect(f"/api/terminals/{sid}/chat?token={TOKEN}") as raw:
        yield Chat(raw)


def ready(fake) -> dict:
    return fake.wait_for(fake.state, what="the fake's state file")


def test_fake_claude_logs_keys(parity_claude, client, manager, ws):
    fake = parity_claude(root=ws)
    sid = manager()
    ready(fake)
    send(client, sid, "\x1b[Z")
    assert fake.wait_log(1)[0].hex() == "1b5b5a"


def test_fake_claude_default_echo(parity_claude, client, manager, ws):
    fake = parity_claude(root=ws)
    sid = manager()
    ready(fake)
    send(client, sid, "hello", submit=True)
    lines = fake.wait_for(lambda: len(fake.transcript()) >= 2 and fake.transcript(), what="the echo turn")
    assert [(x["type"], x["message"]["content"]) for x in lines] == [("user", "hello"), ("assistant", [{"type": "text", "text": "got hello"}])]
    assert lines[1]["parentUuid"] == lines[0]["uuid"]
    assert fake.wait_for(lambda: fake.state()["busy"] is False, what="busy to clear")


def test_fake_claude_esc_writes_are_separate_tokens_only_when_apart(parity_claude, client, manager, ws):
    fake = parity_claude(root=ws)
    sid = manager()
    ready(fake)
    send(client, sid, "\x1b")
    fake.wait_log(1)
    time.sleep(0.15)
    send(client, sid, "\x1b")
    fake.wait_log(2)
    time.sleep(0.15)
    send(client, sid, "\x1b\x1b")
    assert fake.wait_log(3) == [b"\x1b", b"\x1b", b"\x1b\x1b"]


def test_a_due_continue_types_escape_then_one_paste_on_a_real_pty(parity_claude, client, manager, slug, ws, monkeypatch):
    import json
    import time

    from hivemind import resume
    from hivemind.server import resume_api

    monkeypatch.setattr(resume, "QUIET_S", 0.3)
    fake = parity_claude(root=ws)
    sid = manager()
    state = ready(fake)
    stop_ts = resume_api._iso(time.time() - 5)
    state["limit"] = {"ts": stop_ts, "error": "rate_limit", "text": "You've hit your session limit · resets 3pm"}
    (ws / ".hivemind" / "chat" / f"{sid}.json").write_text(json.dumps(state), encoding="utf-8")
    now = time.time()
    resume.save(ws, {**resume.default_state(), "state": "armed", "stop_ts": stop_ts, "session_id": state["session_id"], "term": sid,
                     "window": "five_hour", "resets_at": now - 200, "due": now - 80})

    async def wake() -> None:
        client.app.state.hub.broadcast(slug, {"chat"})

    client.portal.call(wake)
    assert fake.wait_log(2, timeout=15) == [b"\x1b", PASTE + resume.MESSAGE.encode() + PASTE_END + b"\r"]
    assert resume.load(ws)["state"] == "sent"


def test_P05_clear_starts_a_new_transcript_and_the_chat_resets(parity_claude, client, manager, ws):
    fake = parity_claude("commands", root=ws)
    sid = manager()
    first = ready(fake)["session_id"]
    with chat(client, sid) as s:
        s.until("reset")
        send(client, sid, "hello", submit=True)
        s.item(kind="assistant")
        command(client, sid, "/clear")
        reset = s.until("reset")
    assert reset["items"] == [] and fake.state()["session_id"] != first
    assert fake.log_bytes()[-1] == b"/clear\r"


def test_P20_a_command_with_an_argument_is_written_raw_and_its_output_is_a_notice(parity_claude, client, manager, ws):
    fake = parity_claude("commands", root=ws)
    sid = manager()
    ready(fake)
    with chat(client, sid) as s:
        s.until("reset")
        command(client, sid, "/model opus")
        notice = s.item(kind="notice")
    assert notice["text"] == "Set model to opus" and notice["level"] == "output"
    assert fake.log_bytes() == [b"/model opus\r"]


def test_P25_exit_ends_the_fake(parity_claude, client, manager, slug, ws):
    fake = parity_claude("commands", root=ws)
    sid = manager()
    ready(fake)
    command(client, sid, "/exit")

    def ended():
        listed = client.get(f"/api/ws/{slug}/terminals").json()
        return listed and listed[0]["alive"] is False and listed[0]

    info = fake.wait_for(ended, what="the fake to exit")
    assert info["exit_code"] == 0
    assert fake.log_bytes() == [b"/exit\r"]


def test_P27_a_command_that_starts_a_turn_is_written_raw_and_its_turn_renders(parity_claude, client, manager, ws):
    fake = parity_claude("commands", root=ws)
    sid = manager()
    ready(fake)
    with chat(client, sid) as s:
        s.until("reset")
        command(client, sid, "/init")
        assert s.item(kind="notice")["text"] == "Ran /init"
        assert s.item(kind="assistant")["text"] == "Created CLAUDE.md."
    assert fake.log_bytes() == [b"/init\r"]


def test_P35_ctrl_d_is_forwarded_as_one_raw_key(parity_claude, client, manager, ws):
    fake = parity_claude("commands", root=ws)
    sid = manager()
    ready(fake)
    send(client, sid, "\x04")
    assert fake.wait_log(1) == [b"\x04"]


def test_P53_a_bang_command_is_written_raw_and_its_output_renders(parity_claude, client, manager, ws):
    fake = parity_claude("commands", root=ws)
    sid = manager()
    ready(fake)
    with chat(client, sid) as s:
        s.until("reset")
        command(client, sid, "!ls")
        assert s.item(kind="user")["text"] == "! ls"
        assert s.item(kind="notice")["text"] == "README.md"
    assert fake.log_bytes() == [b"!ls\r"]


def test_P57_three_lines_arrive_as_one_paste(parity_claude, client, manager, ws):
    fake = parity_claude(root=ws)
    sid = manager()
    ready(fake)
    send(client, sid, "one\ntwo\nthree", submit=True)
    assert fake.wait_log(1) == [PASTE + b"one\ntwo\nthree" + PASTE_END + b"\r"]
    lines = fake.wait_for(lambda: fake.transcript(), what="the turn")
    assert lines[0]["message"]["content"] == "one\ntwo\nthree"


def test_P58_a_large_paste_arrives_whole(parity_claude, client, manager, ws):
    fake = parity_claude(root=ws)
    sid = manager()
    ready(fake)
    text = ("abcdefghij\n" * 4545)[:50_000]
    send(client, sid, text, submit=True)
    assert fake.wait_log(1, timeout=20) == [PASTE + text.encode() + PASTE_END + b"\r"]


def test_P03_an_mcp_prompt_typed_as_a_command_is_written_raw(parity_claude, client, manager, ws):
    fake = parity_claude("commands", root=ws)
    sid = manager()
    ready(fake)
    command(client, sid, "/mcp__demo__p")
    assert fake.wait_log(1) == [b"/mcp__demo__p\r"]


def test_P10_a_forked_session_resets_the_chat_with_the_copied_turns(parity_claude, client, manager, ws):
    fake = parity_claude("commands", root=ws)
    sid = manager()
    first = ready(fake)["session_id"]
    with chat(client, sid) as s:
        s.until("reset")
        send(client, sid, "hello", submit=True)
        s.item(kind="assistant")
        command(client, sid, "/branch")
        reset = s.until("reset")
    assert fake.state()["session_id"] != first
    assert [(i["kind"], i["text"]) for i in reset["items"]] == [("user", "hello"), ("assistant", "got hello")]
    assert reset["reason"] == "session"
