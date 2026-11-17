from __future__ import annotations

import asyncio
import builtins
import concurrent.futures
import json
import os
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from hivemind import chatlog
from hivemind.server.app import create_app
from hivemind.server.chat_api import OUTSIDE, Feed, transcript_path
from hivemind.server.terms import TermSession

TOKEN = "t" * 40
TERM = "a1b2c3d4e5f6"
SID_A = "3c6d66d1-531d-4b1e-8117-a9001c12c568"
SID_B = "5e0b1f7a-0f4c-4a58-9d7e-2f6a1c3b9d10"


def user_line(uid: str, text: str, ts: str = "2026-01-01T10:00:00Z") -> str:
    return json.dumps({"type": "user", "uuid": uid, "timestamp": ts, "promptSource": "typed", "message": {"role": "user", "content": text}}) + "\n"


def tool_use_line(tid: str = "toolu_1") -> str:
    block = {"type": "tool_use", "id": tid, "name": "Bash", "input": {"command": "ls"}}
    return json.dumps({"type": "assistant", "uuid": "a-1", "timestamp": "2026-01-01T10:00:01Z", "message": {"role": "assistant", "content": [block]}}) + "\n"


def tool_result_line(tid: str = "toolu_1") -> str:
    block = {"type": "tool_result", "tool_use_id": tid, "content": "listing"}
    return json.dumps({"type": "user", "uuid": "u-r", "timestamp": "2026-01-01T10:00:02Z", "message": {"role": "user", "content": [block]}, "toolUseResult": {"stdout": "listing", "stderr": ""}}) + "\n"


def append(path: Path, text: str) -> None:
    with open(path, "ab") as fh:
        fh.write(text.encode("utf-8"))


class Socket:
    def __init__(self, ws):
        self.ws = ws
        self.pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)

    def recv(self, timeout: float = 8.0) -> dict:
        future = self.pool.submit(self.ws.receive_json)
        try:
            return future.result(timeout=timeout)
        except concurrent.futures.TimeoutError:
            pytest.fail("no message from the chat socket")

    def until(self, kind: str, **match) -> dict:
        for _ in range(20):
            msg = self.recv()
            if msg["t"] == kind and all(msg.get(k) == v for k, v in match.items()):
                return msg
        pytest.fail(f"no {kind} message with {match}")


@pytest.fixture
def claude_home(tmp_path, monkeypatch) -> Path:
    home = tmp_path / "claude-home"
    (home / "projects" / "proj").mkdir(parents=True)
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(home))
    return home


@pytest.fixture
def transcript(claude_home) -> Path:
    path = claude_home / "projects" / "proj" / f"{SID_A}.jsonl"
    path.write_text(user_line("u-1", "hello"), encoding="utf-8")
    return path


@pytest.fixture
def app():
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        app.state.client = c
        yield app


@pytest.fixture
def manager(app, ws) -> TermSession:
    session = TermSession("demo", ws, "manager", "Claude", [], id=TERM)
    app.state.terms.sessions[TERM] = session
    yield session
    app.state.terms.sessions.pop(TERM, None)


def write_state(root: Path, path: Path | str, session_id: str = SID_A, busy: bool = False, attention=None, ts: str = "2026-01-01T10:00:00Z") -> None:
    folder = root / ".hivemind" / "chat"
    folder.mkdir(parents=True, exist_ok=True)
    data = {"term": TERM, "session_id": session_id, "transcript_path": str(path), "source": "startup", "busy": busy, "attention": attention, "ts": ts}
    tmp = folder / f"{TERM}.json.tmp"
    tmp.write_text(json.dumps(data), encoding="utf-8")
    os.replace(tmp, folder / f"{TERM}.json")


def connect(app, sid: str = TERM, token: str | None = TOKEN):
    suffix = f"?token={token}" if token else ""
    return app.state.client.websocket_connect(f"/api/terminals/{sid}/chat{suffix}")


def test_bad_token_unknown_sid_and_shell_are_refused(app, manager, ws):
    with pytest.raises(WebSocketDisconnect) as e:
        with connect(app, token=None):
            pass
    assert e.value.code == 4401
    with pytest.raises(WebSocketDisconnect) as e:
        with connect(app, sid="ffffffffffff"):
            pass
    assert e.value.code == 4404
    shell = TermSession("demo", ws, "shell", "Shell 1", [], id="bbbbbbbbbbbb")
    app.state.terms.sessions[shell.id] = shell
    with pytest.raises(WebSocketDisconnect) as e:
        with connect(app, sid=shell.id):
            pass
    assert e.value.code == 4409


def test_waiting_then_live_with_the_window(app, manager, ws, transcript):
    with connect(app) as raw:
        s = Socket(raw)
        first = s.recv()
        assert first == {"t": "state", "state": "waiting", "session_id": "", "busy": False, "attention": None, "reason": ""}
        write_state(ws, transcript)
        live = s.until("state", state="live")
        assert live["session_id"] == SID_A
        reset = s.recv()
        assert reset["t"] == "reset"
        assert [i["id"] for i in reset["items"]] == ["u-1"]
        assert (reset["before"], reset["more"]) == (0, False)


def test_state_file_present_at_connect_gives_live_then_reset(app, manager, ws, transcript):
    write_state(ws, transcript)
    with connect(app) as raw:
        s = Socket(raw)
        assert s.recv()["state"] == "live"
        assert [i["id"] for i in s.recv()["items"]] == ["u-1"]


def test_appended_lines_and_tool_results_stream_as_items(app, manager, ws, transcript):
    write_state(ws, transcript)
    with connect(app) as raw:
        s = Socket(raw)
        s.until("reset")
        append(transcript, user_line("u-2", "second"))
        got = s.until("items")
        assert [i["id"] for i in got["items"]] == ["u-2"]
        assert got["items"][0]["text"] == "second"
        append(transcript, tool_use_line())
        running = s.until("items")["items"][0]
        assert (running["id"], running["tool"]["status"]) == ("toolu_1", "running")
        append(transcript, tool_result_line())
        done = s.until("items")["items"][0]
        assert (done["id"], done["tool"]["status"], done["tool"]["output"]) == ("toolu_1", "done", "listing")


def test_a_partial_line_is_held_until_its_newline(app, manager, ws, transcript):
    write_state(ws, transcript)
    with connect(app) as raw:
        s = Socket(raw)
        s.until("reset")
        line = user_line("u-2", "whole")
        append(transcript, line[:20])
        time.sleep(0.4)
        append(transcript, line[20:])
        assert [i["id"] for i in s.until("items")["items"]] == ["u-2"]


@pytest.mark.parametrize("where, name", [("outside", f"{SID_A}.jsonl"), ("inside", "notes.jsonl"), ("traversal", f"{SID_A}.jsonl"), ("inside", f"{SID_A}.json")])
def test_bad_transcript_paths_are_unavailable_and_never_opened(app, manager, ws, claude_home, tmp_path, monkeypatch, where, name):
    if where == "outside":
        target = tmp_path / "elsewhere" / name
    elif where == "inside":
        target = claude_home / "projects" / "proj" / name
    else:
        target = claude_home / "projects" / ".." / ".." / "stolen" / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(user_line("u-secret", "secret"), encoding="utf-8")
    write_state(ws, target)
    opened: list[str] = []
    real = builtins.open

    def spy(file, *a, **k):
        opened.append(os.path.normcase(str(file)))
        return real(file, *a, **k)

    monkeypatch.setattr(builtins, "open", spy)
    with connect(app) as raw:
        s = Socket(raw)
        msg = s.recv()
        assert msg["state"] == "unavailable" and msg["reason"] == OUTSIDE
        time.sleep(0.4)
    assert not any(os.path.normcase(str(target.resolve())) in o or "u-secret" in o for o in opened)
    assert all(Path(o).name != name for o in opened)


def test_transcript_path_accepts_only_uuid_files_inside_projects(claude_home, tmp_path):
    good = claude_home / "projects" / "proj" / f"{SID_A}.jsonl"
    assert transcript_path(str(good)) == good.resolve()
    for bad in (None, "", 5, str(tmp_path / f"{SID_A}.jsonl"), str(claude_home / "projects" / "x" / "a.jsonl"), str(claude_home / "projects" / f"{SID_A}.jsonl.bak"), str(claude_home / "projects" / ".." / f"{SID_A}.jsonl")):
        assert transcript_path(bad) is None


def test_missing_transcript_is_waiting_then_goes_live_when_it_appears(app, manager, ws, claude_home):
    path = claude_home / "projects" / "newproj" / f"{SID_A}.jsonl"
    write_state(ws, path)
    with connect(app) as raw:
        s = Socket(raw)
        msg = s.recv()
        assert msg["state"] == "waiting" and msg["session_id"] == SID_A and msg["reason"] == ""
        path.parent.mkdir(parents=True)
        path.write_text(user_line("u-1", "hello"), encoding="utf-8")
        s.until("state", state="live")
        assert [i["id"] for i in s.until("reset")["items"]] == ["u-1"]


def test_new_session_id_sends_a_fresh_reset(app, manager, ws, transcript, claude_home):
    other = claude_home / "projects" / "proj" / f"{SID_B}.jsonl"
    other.write_text(user_line("o-1", "from the new session"), encoding="utf-8")
    write_state(ws, transcript)
    with connect(app) as raw:
        s = Socket(raw)
        assert [i["id"] for i in s.until("reset")["items"]] == ["u-1"]
        write_state(ws, other, session_id=SID_B)
        assert s.until("state", state="live")["session_id"] == SID_B
        assert [i["id"] for i in s.until("reset")["items"]] == ["o-1"]


def test_truncating_the_transcript_sends_reset(app, manager, ws, transcript):
    append(transcript, user_line("u-2", "second"))
    write_state(ws, transcript)
    with connect(app) as raw:
        s = Socket(raw)
        assert len(s.until("reset")["items"]) == 2
        transcript.write_text(user_line("n-1", "fresh"), encoding="utf-8")
        assert [i["id"] for i in s.until("reset")["items"]] == ["n-1"]


def test_busy_and_attention_arrive_as_state_and_attention_clears_on_newer_lines(app, manager, ws, transcript):
    write_state(ws, transcript)
    with connect(app) as raw:
        s = Socket(raw)
        s.until("reset")
        write_state(ws, transcript, busy=True)
        assert s.until("state", busy=True)["attention"] is None
        ask = {"type": "permission_prompt", "message": "Allow Bash?", "ts": "2026-01-01T10:05:00Z"}
        write_state(ws, transcript, busy=True, attention=ask)
        assert s.until("state", busy=True)["attention"] == ask
        append(transcript, user_line("u-2", "later", ts="2026-01-01T10:06:00Z"))
        cleared = s.until("state", busy=True)
        assert cleared["attention"] is None
        write_state(ws, transcript, busy=False)
        assert s.until("state", busy=False)["attention"] is None


def test_chat_folder_is_created_and_socket_close_stops_the_watcher(app, manager, ws, transcript):
    folder = ws / ".hivemind" / "chat"
    if folder.exists():
        for f in folder.iterdir():
            f.unlink()
        folder.rmdir()
    with connect(app) as raw:
        s = Socket(raw)
        assert s.recv()["state"] == "waiting"
        assert folder.is_dir()
        raw.send_text("not json")
        raw.send_json({"t": "earlier", "before": 5})
        write_state(ws, transcript)
        assert s.until("state", state="live")


class FakeWS:
    def __init__(self):
        self.sent: list[dict] = []

    async def send_json(self, msg: dict) -> None:
        self.sent.append(msg)


def sync(feed: Feed) -> None:
    asyncio.run(feed.sync())


def states(feed: Feed) -> list[dict]:
    return [m for m in feed.ws.sent if m["t"] == "state"]


def interrupt_line(ts: str) -> str:
    return user_line("u-int", "[Request interrupted by user]", ts=ts)


def api_error_line(ts: str) -> str:
    msg = {"role": "assistant", "content": [{"type": "text", "text": "API Error: 529 overloaded"}]}
    return json.dumps({"type": "assistant", "uuid": "a-err", "timestamp": ts, "isApiErrorMessage": True, "message": msg}) + "\n"


@pytest.mark.parametrize("make", [interrupt_line, api_error_line])
def test_interrupt_or_api_error_newer_than_the_state_clears_busy(ws, transcript, make):
    write_state(ws, transcript, busy=True)
    feed = Feed(FakeWS(), ws, TERM)
    sync(feed)
    assert states(feed)[-1]["busy"] is True
    append(transcript, make("2026-01-01T10:06:00Z"))
    sync(feed)
    assert states(feed)[-1]["busy"] is False
    write_state(ws, transcript, busy=True, ts="2026-01-01T10:07:00Z")
    sync(feed)
    assert states(feed)[-1]["busy"] is True


def test_an_old_interrupt_does_not_clear_a_new_turn(ws, transcript):
    append(transcript, interrupt_line("2026-01-01T09:00:00Z"))
    write_state(ws, transcript, busy=True)
    feed = Feed(FakeWS(), ws, TERM)
    sync(feed)
    assert states(feed)[-1]["busy"] is True


def test_attention_survives_a_transcript_line_in_the_same_second(ws, transcript):
    ask = {"type": "permission_prompt", "message": "Allow Bash?", "ts": "2026-01-01T10:05:00Z"}
    write_state(ws, transcript, busy=True, attention=ask)
    feed = Feed(FakeWS(), ws, TERM)
    sync(feed)
    append(transcript, user_line("u-2", "same second", ts="2026-01-01T10:05:00.500Z"))
    sync(feed)
    assert states(feed)[-1]["attention"] == ask
    append(transcript, user_line("u-3", "next second", ts="2026-01-01T10:05:01.200Z"))
    sync(feed)
    assert states(feed)[-1]["attention"] is None


def test_losing_the_transcript_resets_the_client(ws, transcript, claude_home):
    write_state(ws, transcript)
    feed = Feed(FakeWS(), ws, TERM)
    sync(feed)
    assert feed.ws.sent[-1]["t"] == "reset" and feed.ws.sent[-1]["items"]
    transcript.unlink()
    sync(feed)
    assert states(feed)[-1]["state"] == "waiting" and states(feed)[-1]["session_id"] == SID_A
    assert feed.ws.sent[-1] == {"t": "reset", "items": [], "more": False, "before": 0}
    sync(feed)
    assert sum(1 for m in feed.ws.sent if m["t"] == "reset") == 2


def test_a_new_session_with_no_file_yet_clears_the_old_items(ws, transcript, claude_home):
    write_state(ws, transcript)
    feed = Feed(FakeWS(), ws, TERM)
    sync(feed)
    write_state(ws, claude_home / "projects" / "proj" / f"{SID_B}.jsonl", session_id=SID_B)
    sync(feed)
    assert feed.ws.sent[-1] == {"t": "reset", "items": [], "more": False, "before": 0}
    assert states(feed)[-1]["state"] == "waiting"


def test_a_failed_window_read_sends_no_reset_and_retries(ws, transcript, monkeypatch):
    write_state(ws, transcript)
    feed = Feed(FakeWS(), ws, TERM)
    with monkeypatch.context() as m:
        m.setattr(chatlog.Tail, "read_window", lambda self, *a, **k: None)
        sync(feed)
    assert states(feed)[-1]["state"] == "live"
    assert not any(m["t"] == "reset" for m in feed.ws.sent)
    sync(feed)
    assert [i["id"] for i in feed.ws.sent[-1]["items"]] == ["u-1"]


def test_watch_filter_passes_only_the_transcript_and_the_state_file(ws, transcript, claude_home):
    feed = Feed(FakeWS(), ws, TERM)
    keep = feed._watched(transcript)
    folder = transcript.parent
    assert keep(None, str(transcript)) and keep(None, str(ws / ".hivemind" / "chat" / f"{TERM}.json"))
    assert not keep(None, str(folder / f"{SID_B}.jsonl")) and not keep(None, str(folder / "notes.txt"))
    assert not keep(None, str(ws / ".hivemind" / "chat" / "other.json"))
    assert feed._watched(claude_home / "projects" / "new" / f"{SID_A}.jsonl")(None, str(claude_home / "projects" / "new"))
