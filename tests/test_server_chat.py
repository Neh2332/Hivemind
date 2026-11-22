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

from hivemind import accounts, chatlog, filekinds, hunks
from hivemind.server import chat_api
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


def test_transcript_path_resolves_through_an_account_projects_link(claude_home, tmp_path):
    acc, _ = accounts.add("work")
    assert acc.dir.is_relative_to(tmp_path)
    good = acc.dir / "projects" / "proj" / f"{SID_A}.jsonl"
    assert transcript_path(str(good)) == (claude_home / "projects" / "proj" / f"{SID_A}.jsonl").resolve()
    outside = tmp_path / "outside"
    outside.mkdir()
    accounts._link(outside, claude_home / "projects" / "evil")
    assert transcript_path(str(acc.dir / "projects" / "evil" / f"{SID_A}.jsonl")) is None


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
    assert feed.ws.sent[-1] == {"t": "reset", "items": [], "more": False, "before": 0, "reason": "session"}
    sync(feed)
    assert sum(1 for m in feed.ws.sent if m["t"] == "reset") == 2


def test_a_new_session_with_no_file_yet_clears_the_old_items(ws, transcript, claude_home):
    write_state(ws, transcript)
    feed = Feed(FakeWS(), ws, TERM)
    sync(feed)
    write_state(ws, claude_home / "projects" / "proj" / f"{SID_B}.jsonl", session_id=SID_B)
    sync(feed)
    assert feed.ws.sent[-1] == {"t": "reset", "items": [], "more": False, "before": 0, "reason": "session"}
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


AFTER = b"one\nTWO\nthree\n"
BEFORE = b"one\ntwo\nthree\n"
PATCH = [{"oldStart": 1, "oldLines": 3, "newStart": 1, "newLines": 3, "lines": [" one", "-two", "+TWO", " three"]}]
UNDO_TEXT = "This change cannot be undone here."
MISMATCH = "The file changed after Claude's edit, so this change no longer matches. Ask Claude to undo it."


def edit_lines(tid: str, file_path, patch, kind: str | None = None, name: str = "Edit") -> str:
    use = {"type": "assistant", "uuid": f"a-{tid}", "timestamp": "2026-01-01T10:00:01Z", "message": {"role": "assistant", "content": [{"type": "tool_use", "id": tid, "name": name, "input": {}}]}}
    result = {"filePath": str(file_path), "structuredPatch": patch}
    if kind:
        result["type"] = kind
    res = {"type": "user", "uuid": f"u-{tid}", "timestamp": "2026-01-01T10:00:02Z", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "content": "ok"}]}, "toolUseResult": result}
    return json.dumps(use) + "\n" + json.dumps(res) + "\n"


@pytest.fixture(autouse=True)
def clear_ledger():
    chat_api.UNDONE.clear()
    yield
    chat_api.UNDONE.clear()


@pytest.fixture
def target(ws) -> Path:
    path = ws / "a.txt"
    path.write_bytes(AFTER)
    return path


def put_edit(ws, transcript, file_path, patch=PATCH, tid="toolu_e1", kind=None, name="Edit") -> None:
    append(transcript, edit_lines(tid, file_path, patch, kind, name))
    write_state(ws, transcript)


def undo(app, tid: str = "toolu_e1", hunk: int = 0, sid: str = TERM, **extra):
    return app.state.client.post(f"/api/terminals/{sid}/chat/reject-hunk", json={"tool_id": tid, "hunk": hunk, **extra})


def test_reject_hunk_restores_the_file_and_reports_path_and_line(app, manager, ws, transcript, target):
    put_edit(ws, transcript, target)
    r = undo(app)
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "path": "a.txt", "line": 2}
    assert target.read_bytes() == BEFORE
    assert not list(ws.glob(".hm-*"))


def test_reject_hunk_restores_a_3000_char_line_in_full_and_refuses_when_it_no_longer_matches(app, manager, ws, transcript, target):
    long = "q" * 3000
    patch = [{"oldStart": 1, "oldLines": 3, "newStart": 1, "newLines": 3, "lines": [" one", f"-{long}", "+TWO", " three"]}]
    put_edit(ws, transcript, target, patch)
    r = undo(app)
    assert r.status_code == 200 and target.read_bytes() == f"one\n{long}\nthree\n".encode()
    other = ws / "b.txt"
    other.write_bytes(b"one\nTWO changed\nthree\n")
    put_edit(ws, transcript, other, patch, tid="toolu_e2")
    r = undo(app, "toolu_e2")
    assert r.status_code == 409 and r.json()["detail"] == MISMATCH
    assert other.read_bytes() == b"one\nTWO changed\nthree\n"


def test_unknown_sid_shell_sid_and_unknown_tool_id_are_404(app, manager, ws, transcript, target):
    put_edit(ws, transcript, target)
    assert undo(app, sid="ffffffffffff").status_code == 404
    shell = TermSession("demo", ws, "shell", "Shell 1", [], id="bbbbbbbbbbbb")
    app.state.terms.sessions[shell.id] = shell
    r = undo(app, sid=shell.id)
    assert r.status_code == 404 and r.json()["detail"] == "This chat is not open."
    r = undo(app, "toolu_missing")
    assert r.status_code == 404 and r.json()["detail"] == "This change is not in the current chat."
    assert target.read_bytes() == AFTER


def test_a_chat_that_is_not_live_is_409(app, manager, ws, transcript, target):
    append(transcript, edit_lines("toolu_e1", target, PATCH))
    r = undo(app)
    assert r.status_code == 409 and r.json()["detail"] == "The chat is not live, so Hivemind cannot check this change."
    write_state(ws, ws / "missing.jsonl")
    assert undo(app).status_code == 409
    assert target.read_bytes() == AFTER


def test_a_body_with_a_path_or_bad_fields_is_refused(app, manager, ws, transcript, target):
    put_edit(ws, transcript, target)
    assert undo(app, path="a.txt").status_code == 422
    assert undo(app, text="x").status_code == 422
    assert undo(app, hunk=-1).status_code == 422
    assert undo(app, hunk=10000).status_code == 422
    assert undo(app, tid="../x").status_code == 422
    assert undo(app, tid="x" * 101).status_code == 422
    assert target.read_bytes() == AFTER


def outside_file(tmp_path) -> Path:
    path = tmp_path / "outside.txt"
    path.write_bytes(AFTER)
    return path


def link(path: Path, to: Path) -> None:
    try:
        path.symlink_to(to, target_is_directory=to.is_dir())
    except OSError:
        pytest.skip("symlinks are not allowed here")


def case_create(ws, tmp_path):
    return {"kind": "create"}, 422, UNDO_TEXT


def case_hunk_out_of_range(ws, tmp_path):
    return {"hunk": 3}, 422, UNDO_TEXT


def case_invalid_hunk(ws, tmp_path):
    return {"patch": [{"oldStart": 1, "oldLines": 9, "newStart": 1, "newLines": 3, "lines": [" one", "-two", "+TWO", " three"]}]}, 422, UNDO_TEXT


def case_outside_absolute(ws, tmp_path):
    return {"file": outside_file(tmp_path)}, 403, "This file is outside the workspace."


def case_outside_dotdot(ws, tmp_path):
    outside_file(tmp_path)
    return {"file": "../outside.txt"}, 403, "This file is outside the workspace."


def case_symlink_out(ws, tmp_path):
    folder = tmp_path / "out"
    folder.mkdir()
    (folder / "f.txt").write_bytes(AFTER)
    link(ws / "to_out", folder)
    return {"file": ws / "to_out" / "f.txt"}, 403, "This file is outside the workspace."


def case_symlink_into_git(ws, tmp_path):
    (ws / ".git" / "hunk.txt").write_bytes(AFTER)
    link(ws / "to_git", ws / ".git")
    return {"file": ws / "to_git" / "hunk.txt"}, 403, "Hivemind does not write into its own or git's folders."


def case_hivemind_path(ws, tmp_path):
    (ws / ".hivemind" / "x.txt").write_bytes(AFTER)
    return {"file": ws / ".hivemind" / "x.txt"}, 403, "Hivemind does not write into its own or git's folders."


def case_stream_name(ws, tmp_path):
    return {"file": "a.txt:ads"}, 422, "That isn't a file name Hivemind will open."


def case_nul_in_path(ws, tmp_path):
    return {"file": "a\x00.txt"}, 422, "That isn't a file name Hivemind will open."


def case_image(ws, tmp_path):
    (ws / "pic.png").write_bytes(AFTER)
    return {"file": ws / "pic.png"}, 422, UNDO_TEXT


def case_missing_file(ws, tmp_path):
    return {"file": ws / "gone.txt"}, 404, "The file no longer exists."


def case_nul_byte(ws, tmp_path):
    (ws / "a.txt").write_bytes(b"one\nTWO\0\nthree\n")
    return {}, 422, UNDO_TEXT


def case_bad_utf8(ws, tmp_path):
    (ws / "a.txt").write_bytes(b"one\nTWO\n\xff\xfethree\n")
    return {}, 422, UNDO_TEXT


def case_too_large(ws, tmp_path):
    (ws / "a.txt").write_bytes(AFTER + b"x" * 100)
    filekinds.MAX_EDIT = 50
    return {}, 413, "This file is too large to change here."


def case_edited_since(ws, tmp_path):
    (ws / "a.txt").write_bytes(b"one\nTWO!\nthree\n")
    return {}, 409, MISMATCH


CASES = [
    case_create, case_hunk_out_of_range, case_invalid_hunk, case_outside_absolute, case_outside_dotdot, case_symlink_out, case_symlink_into_git,
    case_hivemind_path, case_stream_name, case_nul_in_path, case_image, case_missing_file, case_nul_byte, case_bad_utf8, case_too_large, case_edited_since,
]


@pytest.mark.parametrize("make", CASES, ids=lambda f: f.__name__[5:])
def test_every_refusal_leaves_the_file_byte_identical(app, manager, ws, transcript, target, tmp_path, monkeypatch, make):
    monkeypatch.setattr(filekinds, "MAX_EDIT", filekinds.MAX_EDIT)
    opts, status, detail = make(ws, tmp_path)
    file = opts.get("file", target)
    put_edit(ws, transcript, file, opts.get("patch", PATCH), kind=opts.get("kind"))
    watched = [p for p in (ws / "a.txt", ws / "pic.png", ws / ".hivemind" / "x.txt", ws / ".git" / "hunk.txt", tmp_path / "outside.txt", tmp_path / "out" / "f.txt") if p.is_file()]
    before = {p: p.read_bytes() for p in watched}
    r = undo(app, hunk=opts.get("hunk", 0))
    assert r.status_code == status, r.text
    assert r.json()["detail"] == detail
    assert {p: p.read_bytes() for p in watched} == before
    assert not list(ws.glob(".hm-*")) and not list((ws / ".git").glob(".hm-*")) and not list(tmp_path.glob(".hm-*"))


def test_rejecting_the_same_hunk_twice_is_already_undone_and_writes_nothing(app, manager, ws, transcript):
    path = ws / "rep.txt"
    path.write_bytes(b"x\nb\ny\nmid\n")
    patch = [{"oldStart": 1, "oldLines": 3, "newStart": 1, "newLines": 3, "lines": [" x", "-a", "+b", " y"]}]
    put_edit(ws, transcript, path, patch)
    assert undo(app).status_code == 200
    first = path.read_bytes()
    assert first == b"x\na\ny\nmid\n"
    r = undo(app)
    assert r.status_code == 409 and r.json()["detail"] == "This change was already undone."
    assert path.read_bytes() == first


REPLACE_ALL_AFTER = b"a\ny\nb\nm1\nm2\nm3\nm4\nm5\nm6\nc\ny\nd\n"
REPLACE_ALL_PATCH = [
    {"oldStart": 1, "oldLines": 3, "newStart": 1, "newLines": 3, "lines": [" a", "-x", "+y", " b"]},
    {"oldStart": 10, "oldLines": 3, "newStart": 10, "newLines": 3, "lines": [" c", "-x", "+y", " d"]},
]


@pytest.mark.parametrize("order", [(0, 1), (1, 0)])
def test_a_hunk_stays_already_undone_after_another_hunk_of_the_file_is_undone(app, manager, ws, transcript, order):
    path = ws / "multi.txt"
    path.write_bytes(REPLACE_ALL_AFTER)
    put_edit(ws, transcript, path, REPLACE_ALL_PATCH)
    for h in order:
        assert undo(app, hunk=h).status_code == 200
    done = path.read_bytes()
    assert done == REPLACE_ALL_AFTER.replace(b"y", b"x")
    for h in order:
        r = undo(app, hunk=h)
        assert r.status_code == 409 and r.json()["detail"] == "This change was already undone."
        assert path.read_bytes() == done


def test_an_outside_edit_still_drops_the_ledger_entry(app, manager, ws, transcript):
    path = ws / "multi.txt"
    path.write_bytes(REPLACE_ALL_AFTER)
    put_edit(ws, transcript, path, REPLACE_ALL_PATCH)
    assert undo(app, hunk=0).status_code == 200
    path.write_bytes(path.read_bytes() + b"more\n")
    assert undo(app, hunk=1).status_code == 200
    r = undo(app, hunk=0)
    assert r.status_code == 409 and r.json()["detail"] == MISMATCH


def test_the_ledger_forgets_a_hunk_once_the_file_changes_again(app, manager, ws, transcript, target):
    put_edit(ws, transcript, target)
    assert undo(app).status_code == 200
    target.write_bytes(AFTER)
    assert undo(app).status_code == 200
    assert target.read_bytes() == BEFORE


def test_a_write_failure_is_409_and_leaves_the_file_and_no_temp(app, manager, ws, transcript, target, monkeypatch):
    put_edit(ws, transcript, target)

    def boom(path, data):
        raise PermissionError("locked by an editor")

    monkeypatch.setattr(filekinds, "atomic_write", boom)
    r = undo(app)
    assert r.status_code == 409 and r.json()["detail"] == "Hivemind could not write the file: locked by an editor"
    assert target.read_bytes() == AFTER and not list(ws.glob(".hm-*"))
    assert chat_api.UNDONE == {}


def test_a_failed_replace_cleans_up_the_temp_file(app, manager, ws, transcript, target, monkeypatch):
    put_edit(ws, transcript, target)
    monkeypatch.setattr(os, "replace", lambda *a, **k: (_ for _ in ()).throw(PermissionError("denied")))
    r = undo(app)
    assert r.status_code == 409 and "denied" in r.json()["detail"]
    assert target.read_bytes() == AFTER and not list(ws.glob(".hm-*"))


def test_a_file_edited_between_the_read_and_the_write_keeps_the_newer_content(app, manager, ws, transcript, target, monkeypatch):
    put_edit(ws, transcript, target)
    real = hunks.reverse

    def racing(data, h):
        out = real(data, h)
        target.write_bytes(data + b"newer\n")
        return out

    monkeypatch.setattr(hunks, "reverse", racing)
    r = undo(app)
    assert r.status_code == 409 and r.json()["detail"] == MISMATCH
    assert target.read_bytes() == AFTER + b"newer\n"
    assert chat_api.UNDONE == {}


def test_a_same_size_same_mtime_change_between_the_read_and_the_write_is_refused(app, manager, ws, transcript, target, monkeypatch):
    put_edit(ws, transcript, target)
    real = hunks.reverse
    stamp = target.stat()
    other = AFTER.replace(b"TWO", b"2WO")

    def racing(data, h):
        out = real(data, h)
        target.write_bytes(other)
        os.utime(target, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        return out

    monkeypatch.setattr(hunks, "reverse", racing)
    r = undo(app)
    assert len(other) == len(AFTER) and target.stat().st_mtime_ns == stamp.st_mtime_ns
    assert r.status_code == 409 and r.json()["detail"] == MISMATCH
    assert target.read_bytes() == other and not list(ws.glob(".hm-*"))
    assert chat_api.UNDONE == {}


def test_a_write_over_an_existing_file_can_be_undone_but_a_create_cannot(app, manager, ws, transcript, target):
    put_edit(ws, transcript, target, kind="update", name="Write")
    assert undo(app).status_code == 200 and target.read_bytes() == BEFORE
    made = ws / "made.txt"
    made.write_bytes(b"print(1)\n")
    put_edit(ws, transcript, made, [], tid="toolu_e2", kind="create", name="Write")
    assert undo(app, "toolu_e2").status_code == 422 and made.read_bytes() == b"print(1)\n"


def test_a_non_edit_tool_result_is_not_found(app, manager, ws, transcript, target):
    put_edit(ws, transcript, target, name="Bash")
    r = undo(app)
    assert r.status_code == 404 and target.read_bytes() == AFTER


def test_the_ledger_key_includes_the_resolved_path(app, manager, ws, transcript, target):
    put_edit(ws, transcript, target)
    assert undo(app).status_code == 200
    assert list(chat_api.UNDONE)[0][0] == os.path.normcase(str(target.resolve()))


@pytest.fixture
def slug(ws) -> str:
    from hivemind.registry import find_entry

    return find_entry(ws).slug


def attach(app, slug, name, data=b"hello", **kw):
    return app.state.client.post(f"/api/ws/{slug}/chat/attachments", params={"name": name}, content=data, **kw)


def test_an_attachment_lands_under_hivemind_attachments_with_a_clean_name(app, ws, slug):
    r = attach(app, slug, "my shot (1).PNG", b"\x89PNG data")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["size"] == 9
    assert body["path"].startswith(".hivemind/attachments/") and body["path"].endswith("-my-shot--1-.png")
    assert (ws / body["path"]).read_bytes() == b"\x89PNG data"
    assert not list((ws / ".hivemind" / "attachments").glob(".hm-*"))


@pytest.mark.parametrize("raw", ["../../etc/passwd.txt", "..\\..\\evil.txt", "sub/dir/x.txt", ".hidden.txt", "C:\\x\\y.txt"])
def test_an_attachment_name_cannot_leave_the_folder(app, ws, slug, raw):
    r = attach(app, slug, raw)
    assert r.status_code == 200, r.text
    folder = (ws / ".hivemind" / "attachments").resolve()
    saved = (ws / r.json()["path"]).resolve()
    assert saved.parent == folder and len(saved.name) <= 100
    assert list(folder.iterdir()) == [saved]


@pytest.mark.parametrize("name", ["tool.exe", "a.zip", "noext", ".env", "x.", "a.svg", "run.msi"])
def test_an_attachment_with_a_refused_extension_is_422(app, ws, slug, name):
    r = attach(app, slug, name)
    assert r.status_code == 422 and r.json()["detail"] == "Hivemind can attach images, PDFs and text files."
    assert not (ws / ".hivemind" / "attachments").exists()


def test_an_attachment_over_20_mb_is_413_and_an_empty_one_is_422(app, ws, slug, monkeypatch):
    monkeypatch.setattr(chat_api, "MAX_ATTACHMENT", 100)
    r = attach(app, slug, "big.txt", b"x" * 101)
    assert r.status_code == 413 and r.json()["detail"] == "That file is larger than 20 MB."
    assert attach(app, slug, "ok.txt", b"x" * 100).status_code == 200
    assert attach(app, slug, "none.txt", b"").status_code == 422
    assert [p.name for p in (ws / ".hivemind" / "attachments").iterdir()][0].endswith("-ok.txt")


def test_an_attachment_stream_over_the_limit_without_a_length_is_413(app, ws, slug, monkeypatch):
    monkeypatch.setattr(chat_api, "MAX_ATTACHMENT", 100)

    def body():
        yield b"x" * 60
        yield b"x" * 60

    r = attach(app, slug, "big.txt", body())
    assert r.status_code == 413
    assert not list((ws / ".hivemind" / "attachments").glob("*.txt"))


def test_uploads_prune_files_older_than_30_days_and_keep_the_rest(app, ws, slug):
    folder = ws / ".hivemind" / "attachments"
    folder.mkdir(parents=True)
    old, fresh = folder / "old.txt", folder / "fresh.txt"
    old.write_text("o")
    fresh.write_text("f")
    stale = time.time() - 31 * 86400
    os.utime(old, (stale, stale))
    assert attach(app, slug, "new.txt").status_code == 200
    assert not old.exists() and fresh.exists()


def test_two_uploads_of_the_same_name_in_one_second_do_not_overwrite(app, ws, slug):
    a = attach(app, slug, "n.txt", b"one").json()["path"]
    b = attach(app, slug, "n.txt", b"two").json()["path"]
    assert a != b
    assert (ws / a).read_bytes() == b"one" and (ws / b).read_bytes() == b"two"


def test_an_attachments_folder_behind_a_link_is_refused(app, ws, slug, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    link(ws / ".hivemind" / "attachments", outside)
    r = attach(app, slug, "x.txt")
    assert r.status_code == 409
    assert not list(outside.iterdir())


def test_attachment_for_an_unknown_workspace_is_404(app):
    assert attach(app, "nope-nope", "x.txt").status_code == 404


def test_the_attachment_route_needs_the_token(app, ws, slug):
    r = app.state.client.post(f"/api/ws/{slug}/chat/attachments", params={"name": "x.txt"}, content=b"x", headers={"Authorization": "Bearer wrong"})
    assert r.status_code in (401, 403)


def many_lines(n: int) -> bytes:
    return "".join(user_line(f"u-{i}", f"m{i}") for i in range(n)).encode("utf-8")


def test_earlier_pages_back_from_the_reset_offset_until_the_start(app, manager, ws, transcript, monkeypatch):
    transcript.write_bytes(many_lines(6))
    write_state(ws, transcript)
    one = len(user_line("u-0", "m0").encode())
    orig = chatlog.Tail.read_window
    monkeypatch.setattr(chatlog.Tail, "read_window", lambda self, **kw: orig(self, max_bytes=one * 2 + 5))
    with connect(app) as raw:
        s = Socket(raw)
        reset = s.until("reset")
        assert reset["more"] is True and reset["before"] == one * 4
        assert [i["id"] for i in reset["items"]] == ["u-4", "u-5"]
        raw.send_json({"t": "earlier", "before": reset["before"]})
        msg = s.until("earlier")
        assert [i["id"] for i in msg["items"]] == ["u-0", "u-1", "u-2", "u-3"]
        assert (msg["more"], msg["before"]) == (False, 0)


def test_earlier_aligns_to_a_line_and_ignores_bad_requests(app, manager, ws, transcript):
    transcript.write_bytes(many_lines(4))
    write_state(ws, transcript)
    one = len(user_line("u-0", "m0"))
    with connect(app) as raw:
        s = Socket(raw)
        s.until("reset")
        raw.send_json({"t": "earlier", "before": one * 2 + 7})
        msg = s.until("earlier")
        assert [i["id"] for i in msg["items"]] == ["u-0", "u-1"]
        assert (msg["more"], msg["before"]) == (False, 0)
        raw.send_text("not json")
        raw.send_json({"t": "earlier", "before": -1})
        raw.send_json({"t": "earlier", "before": "5"})
        raw.send_json({"t": "earlier", "before": True})
        raw.send_json({"t": "other"})
        raw.send_json({"t": "earlier", "before": 0})
        assert s.until("earlier") == {"t": "earlier", "items": [], "more": False, "before": 0}
        raw.send_json({"t": "earlier", "before": 10**9})
        assert len(s.until("earlier")["items"]) == 4


def test_earlier_with_no_live_transcript_answers_empty(app, manager, ws):
    with connect(app) as raw:
        s = Socket(raw)
        s.until("state", state="waiting")
        raw.send_json({"t": "earlier", "before": 100})
        assert s.until("earlier") == {"t": "earlier", "items": [], "more": False, "before": 0}


def chained(uid: str, parent: str | None, kind: str = "user", text: str = "x") -> str:
    message = {"role": "user", "content": text} if kind == "user" else {"role": "assistant", "content": [{"type": "text", "text": text}]}
    extra = {"promptSource": "typed"} if kind == "user" else {}
    return json.dumps({"type": kind, "uuid": uid, "parentUuid": parent, "timestamp": "2026-01-01T10:00:00Z", "message": message, **extra}) + "\n"


def resets(feed: Feed) -> list[dict]:
    return [m for m in feed.ws.sent if m["t"] == "reset"]


def test_a_rewind_sends_a_reset_with_reason_rewind_and_the_active_chain(ws, transcript):
    transcript.write_text(chained("c1", None, text="one") + chained("c2", "c1", "assistant", "two") + chained("c3", "c2", text="three"), encoding="utf-8")
    write_state(ws, transcript)
    feed = Feed(FakeWS(), ws, TERM)
    sync(feed)
    assert [(r["reason"], [i["id"] for i in r["items"]]) for r in resets(feed)] == [("session", ["c1", "c2", "c3"])]
    append(transcript, chained("c4", "c2", "assistant", "four") + chained("c5", "c4", text="five"))
    sync(feed)
    assert len(resets(feed)) == 1
    assert [i["id"] for m in feed.ws.sent if m["t"] == "items" for i in m["items"]] == ["c4", "c5"]
    append(transcript, chained("c6", "c2", text="back to two"))
    sync(feed)
    assert [(r["reason"], [i["id"] for i in r["items"]]) for r in resets(feed)][-1] == ("rewind", ["c1", "c2", "c6"])
    append(transcript, chained("c7", "c6", "assistant", "seven"))
    sync(feed)
    assert len(resets(feed)) == 2 and feed.ws.sent[-1]["items"][0]["id"] == "c7"
