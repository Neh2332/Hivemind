from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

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


def test_exit_ends_the_fake(parity_claude, client, manager, slug, ws):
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


def test_ctrl_d_is_forwarded_as_one_raw_key(parity_claude, client, manager, ws):
    fake = parity_claude("commands", root=ws)
    sid = manager()
    ready(fake)
    send(client, sid, "\x04")
    assert fake.wait_log(1) == [b"\x04"]


def test_three_lines_arrive_as_one_paste(parity_claude, client, manager, ws):
    fake = parity_claude(root=ws)
    sid = manager()
    ready(fake)
    send(client, sid, "one\ntwo\nthree", submit=True)
    assert fake.wait_log(1) == [PASTE + b"one\ntwo\nthree" + PASTE_END + b"\r"]
    lines = fake.wait_for(lambda: fake.transcript(), what="the turn")
    assert lines[0]["message"]["content"] == "one\ntwo\nthree"


def test_a_large_paste_arrives_whole(parity_claude, client, manager, ws):
    fake = parity_claude(root=ws)
    sid = manager()
    ready(fake)
    text = ("abcdefghij\n" * 4545)[:50_000]
    send(client, sid, text, submit=True)
    assert fake.wait_log(1, timeout=20) == [PASTE + text.encode() + PASTE_END + b"\r"]


def test_an_mcp_prompt_typed_as_a_command_is_written_raw(parity_claude, client, manager, ws):
    fake = parity_claude("commands", root=ws)
    sid = manager()
    ready(fake)
    command(client, sid, "/mcp__demo__p")
    assert fake.wait_log(1) == [b"/mcp__demo__p\r"]
