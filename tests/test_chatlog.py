from __future__ import annotations

import json
import os
import shutil
import time
from pathlib import Path

import pytest

from hivemind import chatlog
from hivemind.chatlog import Tail, hunks_from, parse_line

FIXTURE = Path(__file__).parent / "fixtures" / "chat_transcript.jsonl"
SLOW = float(os.environ.get("HIVEMIND_PERF_SLACK", "1.0"))

EXPECTED_IDS = [
    "u-1", "a-2", "toolu_edit", "toolu_write", "toolu_pytest", "toolu_denied", "toolu_hm", "toolu_err", "toolu_int", "u-9",
    "toolu_read", "toolu_grep", "toolu_fetch", "toolu_search", "toolu_agent", "toolu_other", "toolu_empty",
    "u-11", "u-12", "sys-1", "sys-2", "cmd-a", "cmd-b", "cmd-c", "cmd-d", "cmd-e", "scmd-a", "scmd-b", "bash-a", "bash-b", "err-1", "u-13", "u-14",
]


@pytest.fixture
def transcript(tmp_path) -> Path:
    dest = tmp_path / "t.jsonl"
    shutil.copyfile(FIXTURE, dest)
    return dest


def line(**obj) -> bytes:
    return json.dumps(obj).encode("utf-8")


def user_line(uid: str, text: str) -> bytes:
    return line(type="user", uuid=uid, timestamp="t", message={"role": "user", "content": text})


def append(path: Path, data: bytes) -> None:
    with open(path, "ab") as fh:
        fh.write(data)


def by_id(items: list[dict]) -> dict[str, dict]:
    return {i["id"]: i for i in items}


def test_fixture_lines_map_as_the_plan_says(transcript):
    items, before, more = Tail(transcript).read_window()
    assert [i["id"] for i in items] == EXPECTED_IDS
    assert (before, more) == (0, False)
    got = by_id(items)

    u1 = got["u-1"]
    assert (u1["kind"], u1["text"], u1["origin"], u1["ts"]) == ("user", "Fix the bug in app.py", "typed", "2026-01-01T10:00:00Z")
    assert (got["a-2"]["kind"], got["a-2"]["text"]) == ("assistant", "I will edit the file.")
    assert "origin" not in got["a-2"]
    assert got["u-13"]["origin"] == "other"
    assert (got["u-14"]["kind"], got["u-14"]["origin"]) == ("user", "typed")

    edit = got["toolu_edit"]["tool"]
    assert (edit["name"], edit["status"], edit["path"], edit["created"]) == ("Edit", "done", "/repo/src/app.py", False)
    assert edit["detail"] == "/repo/src/app.py"
    assert edit["hunks"] == [{"old_start": 3, "old_lines": 2, "new_start": 3, "new_lines": 2, "lines": [" x", "-a", "+b"]}]
    assert json.loads(edit["input"])["new_string"] == "b"
    assert edit["output"].startswith("The file /repo/src/app.py has been updated")
    assert edit["command"] == "" and edit["test"] is None

    write = got["toolu_write"]["tool"]
    assert (write["status"], write["created"], write["path"], write["hunks"]) == ("done", True, "/repo/src/new.py", [])

    run = got["toolu_pytest"]["tool"]
    assert (run["status"], run["command"], run["detail"]) == ("done", "pytest tests -q", "pytest tests -q")
    assert run["test"] == {
        "framework": "pytest",
        "passed": 3,
        "failed": 1,
        "skipped": 0,
        "errors": 0,
        "line": "3 passed, 1 failed",
        "failures": [{"name": "tests/test_x.py::test_y", "path": "tests/test_x.py", "line": 0}],
    }
    assert "1 failed, 3 passed in 0.40s" in run["output"]

    assert got["toolu_denied"]["tool"]["status"] == "denied"
    assert got["toolu_hm"]["tool"]["status"] == "denied"
    assert got["toolu_err"]["tool"]["status"] == "error"
    assert got["toolu_err"]["tool"]["output"] == "Exit code 1"
    assert got["toolu_int"]["tool"]["status"] == "interrupted"
    assert got["toolu_read"]["tool"]["status"] == "running"

    assert (got["u-9"]["kind"], got["u-9"]["text"]) == ("notice", "Stopped.")
    assert got["u-11"]["text"] == "Ran /compact keep tests"
    assert got["sys-1"]["text"] == "Conversation compacted."
    assert (got["sys-2"]["kind"], got["sys-2"]["level"], got["sys-2"]["text"]) == ("notice", "output", "All good")
    assert got["cmd-a"]["text"] == "Ran /model" and got["cmd-a"]["kind"] == "notice"
    assert (got["cmd-b"]["level"], got["cmd-b"]["text"]) == ("output", "Set model to `Opus 5.5` and saved as your default for new sessions")
    assert got["cmd-c"]["text"] == "Ran /cost"
    assert got["cmd-d"]["text"] == "Total cost: $0.12\nTotal duration: 4s"
    assert (got["cmd-e"]["level"], got["cmd-e"]["text"]) == ("output", "Unknown command: /nope")
    assert "cmd-f" not in got
    assert got["scmd-a"]["text"] == "Ran /model" and got["scmd-a"]["level"] == "info"
    assert (got["scmd-b"]["level"], got["scmd-b"]["text"]) == ("output", "Context\nline two")
    assert (got["bash-a"]["kind"], got["bash-a"]["text"], got["bash-a"]["origin"]) == ("user", "! ls", "other")
    assert (got["bash-b"]["kind"], got["bash-b"]["level"], got["bash-b"]["text"]) == ("notice", "output", "README.md\nsrc")
    for i in items:
        assert not i["text"].startswith(("<command-", "<local-command-", "<bash-")) and "\x1b" not in i["text"]
    assert (got["err-1"]["kind"], got["err-1"]["level"], got["err-1"]["text"]) == ("notice", "error", "API Error: 529 overloaded")
    assert (got["u-12"]["level"], got["u-12"]["tag"], got["u-12"]["text"]) == ("info", "task", "completed")
    for skipped in ("a-1", "u-10", "cs-1", "sys-3", "req-1", "att-1", "my-1", "side-1", "a-11"):
        assert skipped not in got


def test_partial_last_line_waits_for_its_newline(transcript):
    assert not transcript.read_bytes().endswith(b"\n")
    tail = Tail(transcript)
    items, _, _ = tail.read_window()
    assert "a-11" not in by_id(items)
    assert tail.partial.startswith(b'{"type":"assistant","uuid":"a-11"')
    assert tail.read_new() == []
    append(transcript, b"\n")
    new = tail.read_new()
    assert [(i["id"], i["text"]) for i in new] == [("a-11", "All done.")]
    assert tail.partial == b""
    assert tail.read_new() == []


def test_partial_line_split_over_two_appends(transcript):
    tail = Tail(transcript)
    tail.read_window()
    raw = user_line("u-late", "hello")
    append(transcript, b"\n" + raw[:20])
    assert [i["id"] for i in tail.read_new()] == ["a-11"]
    append(transcript, raw[20:] + b"\n")
    assert [i["text"] for i in tail.read_new()] == ["hello"]


def test_tool_result_returns_the_updated_tool_item(transcript):
    tail = Tail(transcript)
    items, _, _ = tail.read_window()
    running = by_id(items)["toolu_read"]
    assert running["tool"]["status"] == "running"
    result = line(
        type="user", uuid="u-new", timestamp="t",
        message={"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_read", "content": [{"type": "text", "text": "file body"}]}]},
        toolUseResult={"type": "text"},
    )
    append(transcript, b"\n" + result + b"\n")
    new = by_id(tail.read_new())
    assert new["toolu_read"] is running
    assert running["tool"]["status"] == "done"
    assert running["tool"]["output"] == "file body"


def test_unknown_tool_result_is_ignored(transcript):
    tail = Tail(transcript)
    tail.read_window()
    result = line(type="user", uuid="u-x", message={"role": "user", "content": [{"type": "tool_result", "tool_use_id": "nope", "content": "x"}]})
    append(transcript, b"\n" + result + b"\n")
    assert [i["id"] for i in tail.read_new()] == ["a-11"]


def test_shrinking_the_file_returns_none(transcript):
    tail = Tail(transcript)
    tail.read_window()
    transcript.write_bytes(b"")
    assert tail.read_new() is None
    assert tail.read_window() == ([], 0, False)


def test_missing_file_is_handled(tmp_path):
    tail = Tail(tmp_path / "gone.jsonl")
    assert tail.read_window() is None
    assert tail.read_new() is None
    assert tail.read_before(100) == ([], 0, False)


def test_too_much_new_data_asks_for_a_reset(transcript):
    tail = Tail(transcript)
    tail.read_window()
    append(transcript, b"\n" + user_line("u-big", "x" * 5000) + b"\n")
    assert tail.read_new(max_bytes=1000) is None


def big_file(path: Path, target: int) -> list[bytes]:
    lines = []
    with open(path, "wb") as fh:
        n = 0
        while fh.tell() < target:
            raw = user_line(f"u-{n:06d}", f"message {n} " + "y" * 900)
            fh.write(raw + b"\n")
            lines.append(raw)
            n += 1
    return lines


def test_window_over_a_big_file_starts_on_a_line_boundary(tmp_path):
    path = tmp_path / "big.jsonl"
    lines = big_file(path, 10_000_000)
    data = path.read_bytes()
    items, before, more = Tail(path).read_window(max_items=100_000)
    assert more is True
    assert len(data) - before <= 4_000_000
    assert data[before - 1:before] == b"\n"
    assert items[0]["id"] == json.loads(data[before:data.index(b"\n", before)])["uuid"]
    assert items[-1]["id"] == json.loads(lines[-1])["uuid"]

    items, before, more = Tail(path).read_window()
    assert len(items) == 500 and more is True
    assert items[-1]["id"] == json.loads(lines[-1])["uuid"]
    assert data[before - 1:before] == b"\n"
    assert data[before:].startswith(lines[len(lines) - 500])


def test_read_before_returns_the_items_ahead_of_an_offset(tmp_path):
    path = tmp_path / "big.jsonl"
    lines = big_file(path, 10_000_000)
    tail = Tail(path)
    items, before, _ = tail.read_window(max_items=300)
    older, start, more = tail.read_before(before, max_items=200)
    assert more is True and len(older) == 200
    assert json.loads(lines[len(lines) - 301])["uuid"] == older[-1]["id"]
    assert older[-1]["id"] not in {i["id"] for i in items}
    everything, start, more = Tail(path).read_before(len(path.read_bytes()), max_bytes=100_000_000, max_items=1_000_000)
    assert (start, more, len(everything)) == (0, False, len(lines))
    assert Tail(path).read_before(0) == ([], 0, False)


def test_text_over_the_cap_is_cut_and_flagged():
    raw = user_line("u-long", "z" * 100_001)
    (item,) = parse_line(raw, {})
    assert len(item["text"]) == 100_000 and item["truncated"] is True
    (item,) = parse_line(user_line("u-ok", "z" * 100_000), {})
    assert len(item["text"]) == 100_000 and "truncated" not in item


def test_tool_input_and_output_are_cut():
    tools: dict = {}
    use = line(type="assistant", uuid="a", message={"content": [{"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "echo " + "q" * 5000}}]})
    (item,) = parse_line(use, tools)
    assert len(item["tool"]["input"]) == 2000
    assert len(item["tool"]["detail"]) == 120
    assert item["tool"]["command"].startswith("echo q")
    res = line(type="user", uuid="u", message={"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "x"}]},
               toolUseResult={"stdout": "o" * 6000, "stderr": "", "interrupted": False})
    (done,) = parse_line(res, tools)
    assert done is item and len(done["tool"]["output"]) == 4000


def test_hunks_over_the_line_cap_are_cut():
    hunk = {"oldStart": 1, "oldLines": 1500, "newStart": 1, "newLines": 1500, "lines": ["+x"] * 1500}
    kept, cut = hunks_from([hunk])
    assert len(kept) == 1 and cut is False
    kept, cut = hunks_from([hunk, dict(hunk, oldStart=2000)])
    assert len(kept) == 1 and cut is True
    kept, cut = hunks_from([dict(hunk, lines=["+x"] * 2001)])
    assert kept == [] and cut is True
    kept, cut = hunks_from([{"lines": ["+x"] * 2000}])
    assert len(kept) == 1 and cut is False
    assert hunks_from(None) == ([], False)
    assert hunks_from(["junk", {"lines": "abc"}]) == ([{"old_start": 0, "old_lines": 0, "new_start": 0, "new_lines": 0, "lines": []}], False)


def test_long_hunk_lines_are_cut():
    kept, cut = hunks_from([{"lines": ["+" + "x" * 5000, " short"]}])
    assert cut is False and [len(x) for x in kept[0]["lines"]] == [2000, 6]


def test_oversized_patch_marks_the_tool_item_truncated():
    tools: dict = {}
    use = line(type="assistant", uuid="a", message={"content": [{"type": "tool_use", "id": "t1", "name": "Edit", "input": {"file_path": "f"}}]})
    parse_line(use, tools)
    res = line(type="user", uuid="u", message={"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]},
               toolUseResult={"filePath": "f", "structuredPatch": [{"oldStart": 1, "oldLines": 0, "newStart": 1, "newLines": 0, "lines": ["+x"] * 2500}]})
    (item,) = parse_line(res, tools)
    assert item["tool"]["hunks"] == [] and item["truncated"] is True


@pytest.mark.parametrize("raw", [
    b"",
    b"   ",
    b"not json at all {",
    b"\xff\xfe\x00 broken bytes",
    b"[1,2,3]",
    b'"just a string"',
    b"null",
    b'{"type":"nope","uuid":"x"}',
    b'{"type":"user"}',
    b'{"type":"user","uuid":"x","message":"odd"}',
    b'{"type":"user","uuid":"x","message":{"content":42}}',
    b'{"type":"assistant","uuid":"x","message":{"content":[1,"a",null,{"type":"tool_use"}]}}',
    b'{"type":"system","uuid":"x","subtype":"local_command","content":7}',
    b'{"type":"system","subtype":"compact_boundary"}',
    b'{"type":"attachment","uuid":"x"}',
    b'{"type":"file-history-snapshot","uuid":"x"}',
    b'{"type":"cost-state"}',
    b'{"type":"ai-title","title":"x"}',
    b'{"type":"last-prompt"}',
    b'{"type":"user","uuid":"x","isMeta":true,"message":{"content":"hi"}}',
    b'{"type":"user","uuid":"x","isSidechain":true,"message":{"content":"hi"}}',
    b"[" * 100_000,
])
def test_unknown_and_garbage_lines_are_skipped(raw):
    assert parse_line(raw, {}) == []


def test_garbage_between_good_lines_does_not_stop_the_stream(tmp_path):
    path = tmp_path / "g.jsonl"
    path.write_bytes(user_line("u-1", "a") + b"\n{broken\n\n" + user_line("u-2", "b") + b"\n")
    items, _, _ = Tail(path).read_window()
    assert [i["text"] for i in items] == ["a", "b"]


def test_a_very_large_line_is_replaced_by_a_notice():
    raw = b'{"type":"user","uuid":"big","message":{"content":"' + b"a" * 8_000_001 + b'"}}'
    (notice,) = parse_line(raw, {})
    assert (notice["kind"], notice["text"], notice["level"]) == ("notice", "Skipped one very large transcript entry.", "warn")
    assert parse_line(raw, {})[0]["id"] == notice["id"]


def test_a_huge_unfinished_line_becomes_a_notice_not_a_buffer(tmp_path):
    path = tmp_path / "h.jsonl"
    path.write_bytes(b"")
    tail = Tail(path)
    tail.read_window()
    append(path, b'{"type":"user","uuid":"big","message":{"content":"' + b"a" * 7_900_000)
    assert tail.read_new() == []
    append(path, b"a" * 200_000)
    new = tail.read_new()
    assert [i["text"] for i in new] == ["Skipped one very large transcript entry."]
    assert tail.partial == b""


def test_command_and_interrupt_variants():
    (a,) = parse_line(user_line("c1", "<command-name>/help</command-name><command-args></command-args>"), {})
    assert a["text"] == "Ran /help"
    (b,) = parse_line(user_line("c2", "<command-name>clear</command-name>"), {})
    assert b["text"] == "Ran /clear"
    (c,) = parse_line(user_line("c3", "[Request interrupted by user]"), {})
    assert c["text"] == "Stopped."
    (d,) = parse_line(user_line("c4", "<local-command-stdout>x</local-command-stdout>"), {})
    assert (d["kind"], d["level"], d["text"]) == ("notice", "output", "x")
    assert parse_line(user_line("c4b", "<local-command-stdout>\x1b[2m \x1b[22m</local-command-stdout>"), {}) == []


def test_command_output_is_cut_at_4000_characters():
    (item,) = parse_line(user_line("c7", "<local-command-stdout>" + "z" * 5000 + "</local-command-stdout>"), {})
    assert len(item["text"]) == 4000 and item["truncated"] is True


def test_bash_mode_input_and_output():
    (a,) = parse_line(user_line("b1", "<bash-input>git status</bash-input>"), {})
    assert (a["kind"], a["text"]) == ("user", "! git status")
    (b,) = parse_line(user_line("b2", "<bash-stdout>ok</bash-stdout><bash-stderr>warn</bash-stderr>"), {})
    assert (b["kind"], b["level"], b["text"]) == ("notice", "output", "ok\nwarn")
    (c,) = parse_line(user_line("b3", "<bash-stdout></bash-stdout><bash-stderr>\x1b[31mnope\x1b[0m</bash-stderr>"), {})
    assert (c["kind"], c["level"], c["text"]) == ("notice", "error", "nope")
    assert parse_line(user_line("b4", "<bash-stdout></bash-stdout><bash-stderr></bash-stderr>"), {}) == []
    assert parse_line(user_line("b5", "<bash-input> </bash-input>"), {}) == []


def test_bash_output_is_cut_at_2000_characters():
    (item,) = parse_line(user_line("b6", "<bash-stdout>" + "z" * 3000 + "</bash-stdout><bash-stderr></bash-stderr>"), {})
    assert len(item["text"]) == 2000 and item["truncated"] is True


def test_system_local_command_never_leaks_raw_tags():
    plain = line(type="system", subtype="local_command", uuid="s1", timestamp="t", content="\x1b[1mhello\x1b[0m")
    (item,) = parse_line(plain, {})
    assert item["text"] == "hello"
    odd = line(type="system", subtype="local_command", uuid="s2", timestamp="t", content="<command-message>x</command-message>")
    assert parse_line(odd, {}) == []
    both = line(type="system", subtype="local_command", uuid="s3", timestamp="t", content="<command-name>/x</command-name><command-args>a</command-args>")
    assert [i["text"] for i in parse_line(both, {})] == ["Ran /x a"]


@pytest.mark.parametrize("text", ["what does <command-name> do?", "<div> is ignored, fix it", "<b>hi</b>"])
def test_typed_text_with_angle_brackets_stays_a_user_bubble(text):
    (item,) = parse_line(line(type="user", uuid="t", timestamp="t", promptSource="typed", message={"role": "user", "content": text}), {})
    assert (item["kind"], item["text"], item["origin"]) == ("user", text, "typed")


def test_command_text_inside_a_normal_message_is_not_a_command_notice():
    (item,) = parse_line(user_line("c5", "what does <command-name> do?"), {})
    assert item["kind"] == "user"
    assert parse_line(user_line("c6", "<div> is ignored"), {}) == []


@pytest.mark.parametrize("source, origin", [("typed", "typed"), ("queued", "typed"), ("suggestion_accepted", "typed"), ("other", "other"), (None, "other")])
def test_origin_by_prompt_source(source, origin):
    (item,) = parse_line(line(type="user", uuid="o", timestamp="t", promptSource=source, message={"role": "user", "content": "hi"}), {})
    assert item["origin"] == origin


def test_compact_summary_is_skipped():
    assert parse_line(line(type="user", uuid="cs", isCompactSummary=True, message={"role": "user", "content": "Summary of the chat"}), {}) == []


def test_tool_status_words_and_test_detection_rules():
    tools: dict = {}

    def run(tid: str, name: str, command: str, result: dict, content: str = "", is_error: bool = False):
        parse_line(line(type="assistant", uuid="a" + tid, message={"content": [{"type": "tool_use", "id": tid, "name": name, "input": {"command": command}}]}), tools)
        block = {"type": "tool_result", "tool_use_id": tid, "content": content, "is_error": is_error}
        (item,) = parse_line(line(type="user", uuid="u" + tid, message={"content": [block]}, toolUseResult=result), tools)
        return item["tool"]

    out = "Tests: 2 failed, 5 passed, 7 total\n"
    assert run("t1", "Bash", "npx vitest run", {"stdout": out, "stderr": ""})["test"]["framework"] == "jest"
    assert run("t2", "PowerShell", "uv run pytest -q", {"stdout": "", "stderr": "=== 4 passed in 1.00s ==="})["test"]["passed"] == 4
    assert run("t3", "Bash", "echo hi", {"stdout": "=== 4 passed in 1.00s ===", "stderr": ""})["test"] is None
    assert run("t4", "Bash", "pytest", {"stdout": "no counts here", "stderr": ""})["test"] is None
    assert run("t5", "Bash", "ls", {"stdout": "", "stderr": ""}, "plain text result")["output"] == "plain text result"
    assert run("t6", "Bash", "x", {"stdout": "", "stderr": "", "interrupted": True}, "stopped", True)["status"] == "interrupted"
    assert run("t7", "Bash", "x", {}, "boom", True)["status"] == "error"
    assert run("t8", "Bash", "x", {}, "The user doesn't want to proceed", True)["status"] == "denied"


def test_tools_dict_is_bounded():
    tools: dict = {}
    for n in range(chatlog.MAX_TOOLS + 50):
        parse_line(line(type="assistant", uuid=f"a{n}", message={"content": [{"type": "tool_use", "id": f"t{n}", "name": "Read", "input": {}}]}), tools)
    assert len(tools) == chatlog.MAX_TOOLS
    assert "t0" not in tools and f"t{chatlog.MAX_TOOLS + 49}" in tools


@pytest.mark.perf
def test_window_over_a_20mb_file_with_half_api_requests_is_fast(tmp_path):
    path = tmp_path / "speed.jsonl"
    request = b'{"type":"api-request","data":{"messages":"' + b"r" * 20_000 + b'"}}\n'
    chat = user_line("u-0", "hello " + "w" * 900) + b"\n"
    with open(path, "wb") as fh:
        n = 0
        while fh.tell() < 20_000_000:
            fh.write(request)
            for _ in range(20):
                fh.write(chat.replace(b"u-0", f"u-{n}".encode()))
                n += 1
    t = time.perf_counter()
    items, before, more = Tail(path).read_window()
    window = time.perf_counter() - t
    t = time.perf_counter()
    everything, _, _ = Tail(path).read_window(max_bytes=30_000_000, max_items=10_000_000)
    whole = time.perf_counter() - t
    assert len(items) == 500 and more is True
    assert len(everything) == n
    assert window < 1.0 * SLOW, f"window read took {window:.2f} s"
    assert whole < 1.0 * SLOW, f"whole-file read took {whole:.2f} s"


def test_tool_detail_matches_the_hook(transcript):
    from hivemind import hook

    tools = [i["tool"] for i in Tail(transcript).read_window()[0] if i["kind"] == "tool"]
    assert len(tools) >= 12
    for tool in tools:
        tin = json.loads(tool["input"])
        assert chatlog.tool_detail(tool["name"], tin) == hook.tool_detail(tool["name"], tin) == tool["detail"]
    assert {t["name"] for t in tools} >= {"Bash", "Read", "Edit", "Write", "Grep", "WebFetch", "WebSearch", "Agent", "Mystery"}
    extra = [
        ("Glob", {"pattern": "*.py"}),
        ("Task", {"prompt": "do it " * 50}),
        ("NotebookEdit", {"notebook_path": "n.ipynb"}),
        ("Bash", {"command": "a\n  b   c " * 40}),
    ]
    for name, tin in extra:
        assert chatlog.tool_detail(name, tin) == hook.tool_detail(name, tin)


def tool_pair(tid: str, name: str, result: dict, uid: str = "u-p") -> bytes:
    use = line(type="assistant", uuid=f"a-{uid}", timestamp="t", message={"role": "assistant", "content": [{"type": "tool_use", "id": tid, "name": name, "input": {}}]})
    res = line(type="user", uuid=uid, timestamp="t", message={"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "content": "ok"}]}, toolUseResult=result)
    return use + b"\n" + res + b"\n"


def test_find_patch_returns_the_file_the_raw_patch_and_the_type(transcript):
    path, patch, kind = chatlog.find_patch(transcript, "toolu_edit")
    assert (path, kind) == ("/repo/src/app.py", "")
    assert patch == [{"oldStart": 3, "oldLines": 2, "newStart": 3, "newLines": 2, "lines": [" x", "-a", "+b"]}]
    path, patch, kind = chatlog.find_patch(transcript, "toolu_write")
    assert (path, patch, kind) == ("/repo/src/new.py", [], "create")


def test_find_patch_keeps_lines_over_2000_chars(tmp_path):
    long = "y" * 3000
    result = {"filePath": "/r/a.txt", "structuredPatch": [{"oldStart": 1, "oldLines": 1, "newStart": 1, "newLines": 1, "lines": [f"-{long}", "+z"]}]}
    path = tmp_path / "t.jsonl"
    path.write_bytes(tool_pair("toolu_long", "Edit", result))
    got = chatlog.find_patch(path, "toolu_long")
    assert got[1][0]["lines"][0] == f"-{long}"
    cut = Tail(path).read_window()[0][0]["tool"]["hunks"][0]["lines"][0]
    assert len(cut) < len(f"-{long}")


def test_find_patch_is_none_for_unknown_forged_and_non_edit_ids(tmp_path):
    result = {"filePath": "/r/a.txt", "structuredPatch": [{"oldStart": 1, "oldLines": 1, "newStart": 1, "newLines": 1, "lines": ["-a", "+b"]}]}
    path = tmp_path / "t.jsonl"
    path.write_bytes(
        tool_pair("toolu_ok", "Edit", result)
        + tool_pair("toolu_bash", "Bash", result, "u-b")
        + tool_pair("toolu_side", "Edit", result, "u-s").replace(b'"type": "user"', b'"type": "user", "isSidechain": true')
        + tool_pair("toolu_other", "Edit", {"stdout": "x"}, "u-o")
        + b'{"type":"api-request toolu_ok"}\nnot json toolu_ok\n'
    )
    assert chatlog.find_patch(path, "toolu_ok") is not None
    for tid in ("toolu_missing", "toolu_bash", "toolu_other", "toolu_side"):
        assert chatlog.find_patch(path, tid) is None
    assert chatlog.find_patch(tmp_path / "nope.jsonl", "toolu_ok") is None


def test_find_patch_scans_a_large_transcript_quickly(tmp_path):
    result = {"filePath": "/r/a.txt", "structuredPatch": [{"oldStart": 1, "oldLines": 1, "newStart": 1, "newLines": 1, "lines": ["-a", "+b"]}]}
    path = tmp_path / "big.jsonl"
    filler = line(type="user", uuid="u-f", timestamp="t", message={"role": "user", "content": "x" * 500}) + b"\n"
    with open(path, "wb") as fh:
        fh.write(tool_pair("toolu_last", "Edit", result))
        for _ in range(80_000):
            fh.write(filler)
    assert path.stat().st_size > 40_000_000
    start = time.perf_counter()
    assert chatlog.find_patch(path, "toolu_last") is not None
    assert chatlog.find_patch(path, "toolu_nothing") is None
    assert time.perf_counter() - start < 1.0 * SLOW


def test_read_before_is_line_aligned_and_clamps_inside_a_line(tmp_path):
    path = tmp_path / "t.jsonl"
    lines = [user_line(f"u-{n}", f"m{n}") for n in range(6)]
    path.write_bytes(b"\n".join(lines) + b"\n")
    offset = len(lines[0]) + 1 + len(lines[1]) + 1
    items, start, more = Tail(path).read_before(offset)
    assert [i["id"] for i in items] == ["u-0", "u-1"] and (start, more) == (0, False)
    mid, start, more = Tail(path).read_before(offset + 5)
    assert [i["id"] for i in mid] == ["u-0", "u-1"]
    items, start, more = Tail(path).read_before(offset, max_bytes=len(lines[1]) + 1)
    assert [i["id"] for i in items] == ["u-1"] and start == len(lines[0]) + 1 and more is True


def link(uid: str, parent, kind: str = "user", text: str = "x", **extra) -> bytes:
    message = None
    if kind == "user":
        extra.setdefault("promptSource", "typed")
        message = {"role": "user", "content": text}
    elif kind == "assistant":
        message = {"role": "assistant", "content": [{"type": "text", "text": text}]}
    obj = {"type": kind, "uuid": uid, "parentUuid": parent, "timestamp": "t", **extra}
    if message:
        obj["message"] = message
    return line(**obj)


def write_lines(path: Path, *lines: bytes) -> None:
    append(path, b"\n".join(lines) + b"\n")


def ids(items: list[dict]) -> list[str]:
    return [i["id"] for i in items]


def tool_use(uid: str, parent: str, tid: str) -> bytes:
    block = {"type": "tool_use", "id": tid, "name": "Bash", "input": {"command": "ls"}}
    return line(type="assistant", uuid=uid, parentUuid=parent, timestamp="t", message={"role": "assistant", "content": [block]})


def tool_result(uid: str, parent: str, tid: str) -> bytes:
    block = {"type": "tool_result", "tool_use_id": tid, "content": "ok"}
    return line(type="user", uuid=uid, parentUuid=parent, timestamp="t", message={"role": "user", "content": [block]})


def test_a_rewind_inside_the_window_drops_the_abandoned_turns(tmp_path):
    path = tmp_path / "t.jsonl"
    write_lines(path, link("u1", None), link("a1", "u1", "assistant"), link("u2", "a1"), link("a2", "u2", "assistant"), link("u3", "a1"))
    items, _, _ = Tail(path).read_window()
    assert ids(items) == ["u1", "a1", "u3"]


def test_ordinary_flow_never_looks_like_a_rewind(tmp_path):
    path = tmp_path / "t.jsonl"
    write_lines(
        path,
        link("u1", None),
        tool_use("a1", "u1", "t1"),
        tool_use("a2", "a1", "t2"),
        tool_result("r1", "a1", "t1"),
        tool_result("r2", "a2", "t2"),
        link("a3", "r2", "assistant", "done"),
        link("td", "a3", "system", subtype="turn_duration"),
        line(type="attachment", uuid="at1", parentUuid="td", timestamp="t"),
        link("u2", "td"),
    )
    tail = Tail(path)
    items, _, _ = tail.read_window()
    assert ids(items) == ["u1", "t1", "t2", "a3", "u2"]
    assert not tail.rewound


def test_a_prompt_that_drops_nothing_visible_is_not_a_rewind(tmp_path):
    path = tmp_path / "t.jsonl"
    write_lines(path, link("u1", None), link("a1", "u1", "assistant"))
    tail = Tail(path)
    tail.read_window()
    write_lines(path, line(type="attachment", uuid="at1", parentUuid="a1", timestamp="t"), link("u2", "a1"))
    assert ids(tail.read_new()) == ["u2"]
    assert not tail.rewound


def test_read_new_flags_a_rewind_and_read_rewound_returns_the_active_chain(tmp_path):
    path = tmp_path / "t.jsonl"
    write_lines(path, link("u1", None), link("a1", "u1", "assistant"), link("u2", "a1"), link("a2", "u2", "assistant"))
    tail = Tail(path)
    tail.read_window()
    write_lines(path, link("u3", "a1"))
    assert ids(tail.read_new()) == ["u3"] and tail.rewound
    items, _, _ = tail.read_rewound()
    assert ids(items) == ["u1", "a1", "u3"] and not tail.rewound
    write_lines(path, link("a3", "u3", "assistant"))
    assert ids(tail.read_new()) == ["a3"] and not tail.rewound


def test_a_late_result_for_a_dropped_tool_is_ignored(tmp_path):
    path = tmp_path / "t.jsonl"
    write_lines(path, link("u1", None), tool_use("a1", "u1", "t1"), link("u2", "u1", text="again"))
    tail = Tail(path)
    tail.read_window()
    write_lines(path, tool_result("r1", "a1", "t1"))
    assert tail.read_new() == []


def padded(uid: str, parent: str) -> bytes:
    return link(uid, parent, "assistant", "p" * 500_000)


def long_file(path: Path) -> None:
    write_lines(path, link("u0", None), *[padded(f"a{n}", "u0" if n == 0 else f"a{n - 1}") for n in range(12)])


def test_a_rewind_to_a_parent_older_than_the_window_pages_back_until_it_is_found(tmp_path):
    path = tmp_path / "t.jsonl"
    long_file(path)
    tail = Tail(path)
    items, _, more = tail.read_window()
    assert more and "u0" not in ids(items)
    write_lines(path, link("u9", "u0", text="restart"))
    tail.read_new()
    assert tail.rewound and tail.chain.lost == "u0"
    items, before, more = tail.read_rewound()
    assert ids(items) == ["u0", "u9"] and (before, more) == (0, False)
    assert not tail.rewound


def test_a_rewind_to_a_live_parent_more_than_4mb_back_pages_back_to_it(tmp_path):
    path = tmp_path / "t.jsonl"
    turns = []
    for n in range(250):
        turns += [link(f"q{n}", "a0" if n == 0 else f"a{n}"), link(f"a{n + 1}", f"q{n}", "assistant", "p" * 26_000)]
    write_lines(path, link("u0", None), link("a0", "u0", "assistant"), *turns)
    assert path.stat().st_size > 6_000_000
    tail = Tail(path)
    assert len(tail.read_new()) == 502
    write_lines(path, link("u9", "a0", text="restart"))
    tail.read_new()
    assert tail.rewound and tail.chain.target == "a0"
    items, _, more = tail.read_rewound()
    assert ids(items) == ["u0", "a0", "u9"] and not more and not tail.rewound


def test_a_cut_holding_only_a_system_prompt_is_not_a_rewind(tmp_path):
    path = tmp_path / "t.jsonl"
    write_lines(path, link("u1", None), link("a1", "u1", "assistant"), link("a2", "a1", "assistant"))
    tail = Tail(path)
    tail.read_window()
    write_lines(path, link("n1", "a2", promptSource="system"), link("u3", "a2"))
    tail.read_new()
    assert not tail.rewound
    write_lines(path, link("u4", "a1"))
    tail.read_new()
    assert tail.rewound


def test_a_rewind_parent_that_is_never_found_resets_from_the_window_start(tmp_path):
    path = tmp_path / "t.jsonl"
    long_file(path)
    tail = Tail(path)
    tail.read_window()
    write_lines(path, link("u9", "nowhere", text="restart"))
    tail.read_new()
    assert tail.rewound
    items, _, more = tail.read_rewound()
    assert more and ids(items)[-1] == "u9" and "u0" not in ids(items) and not tail.rewound
    write_lines(path, link("u10", "nowhere-else"))
    tail.read_new()
    items, _, _ = tail.read_rewound(cap=4_000_000)
    assert ids(items)[-1] == "u10" and not tail.rewound
