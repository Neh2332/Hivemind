from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from hivemind import hook, transcripts
from hivemind.agent import history
from hivemind.agent.history import hunks_from, load_transcript, parse_line

FIXTURE = Path(__file__).parent / "fixtures" / "chat_transcript.jsonl"

EXPECTED_IDS = [
    "user:u-1", "msg-1:text:0", "toolu_edit", "toolu_write", "toolu_pytest", "toolu_denied", "toolu_hm", "toolu_err", "toolu_int", "notice:u-9",
    "toolu_read", "toolu_grep", "toolu_fetch", "toolu_search", "toolu_agent", "toolu_other", "toolu_empty",
    "notice:u-11", "notice:u-12", "notice:sys-1", "notice:sys-2", "notice:cmd-a", "notice:cmd-b", "notice:cmd-c", "notice:cmd-d", "notice:cmd-e",
    "notice:scmd-a", "notice:scmd-b", "user:bash-a", "notice:bash-b", "notice:err-1", "user:u-13", "user:u-14", "msg-11:text:0",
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


def by_id(items: list[dict]) -> dict[str, dict]:
    return {i["id"]: i for i in items}


def write(path: Path, *lines: bytes) -> Path:
    path.write_bytes(b"\n".join(lines) + b"\n")
    return path


def test_fixture_lines_map_as_the_plan_says(transcript):
    items = load_transcript(transcript)
    assert [i["id"] for i in items] == EXPECTED_IDS
    got = by_id(items)

    u1 = got["user:u-1"]
    assert (u1["kind"], u1["text"], u1["ts"], u1["turn"]) == ("user", "Fix the bug in app.py", "2026-01-01T10:00:00Z", 0)
    assert (got["msg-1:text:0"]["kind"], got["msg-1:text:0"]["text"]) == ("assistant", "I will edit the file.")
    assert got["user:u-13"]["turn"] == 2 and got["user:u-14"]["turn"] == 3 and got["msg-11:text:0"]["turn"] == 3

    edit = got["toolu_edit"]["tool"]
    assert (edit["name"], edit["status"], edit["path"], edit["created"]) == ("Edit", "done", "/repo/src/app.py", False)
    assert edit["detail"] == "/repo/src/app.py"
    assert edit["hunks"] == [{"old_start": 3, "old_lines": 2, "new_start": 3, "new_lines": 2, "lines": [" x", "-a", "+b"]}]
    assert edit["input"]["new_string"] == "b"
    assert edit["output"].startswith("The file /repo/src/app.py has been updated")
    assert "command" not in edit and "test" not in edit

    write_tool = got["toolu_write"]["tool"]
    assert (write_tool["status"], write_tool["created"], write_tool["path"], write_tool["hunks"]) == ("done", True, "/repo/src/new.py", [])

    run = got["toolu_pytest"]["tool"]
    assert (run["status"], run["command"], run["detail"]) == ("done", "pytest tests -q", "pytest tests -q")
    assert run["test"] == {
        "framework": "pytest", "passed": 3, "failed": 1, "skipped": 0, "errors": 0, "line": "3 passed, 1 failed",
        "failures": [{"name": "tests/test_x.py::test_y", "path": "tests/test_x.py", "line": 0}],
    }
    assert "1 failed, 3 passed in 0.40s" in run["output"]

    assert got["toolu_denied"]["tool"]["status"] == "denied"
    assert got["toolu_hm"]["tool"]["status"] == "denied"
    assert got["toolu_err"]["tool"]["status"] == "error"
    assert got["toolu_err"]["tool"]["output"] == "Exit code 1"
    assert got["toolu_int"]["tool"]["status"] == "interrupted"
    assert got["toolu_read"]["tool"]["status"] == "interrupted"

    assert (got["notice:u-9"]["kind"], got["notice:u-9"]["text"], got["notice:u-9"]["level"]) == ("notice", "Stopped.", "info")
    assert got["notice:u-11"]["text"] == "Ran /compact keep tests"
    assert got["notice:sys-1"]["text"] == "Conversation compacted."
    assert got["notice:sys-2"]["text"] == "All good"
    assert got["notice:cmd-a"]["text"] == "Ran /model"
    assert got["notice:cmd-b"]["text"] == "Set model to `Opus 5.5` and saved as your default for new sessions"
    assert got["notice:cmd-c"]["text"] == "Ran /cost"
    assert got["notice:cmd-d"]["text"] == "Total cost: $0.12\nTotal duration: 4s"
    assert got["notice:cmd-e"]["text"] == "Unknown command: /nope"
    assert "notice:cmd-f" not in got
    assert got["notice:scmd-a"]["text"] == "Ran /model"
    assert got["notice:scmd-b"]["text"] == "Context\nline two"
    assert (got["user:bash-a"]["kind"], got["user:bash-a"]["text"]) == ("user", "! ls")
    assert (got["notice:bash-b"]["kind"], got["notice:bash-b"]["level"], got["notice:bash-b"]["text"]) == ("notice", "info", "README.md\nsrc")
    for i in items:
        if "text" in i:
            assert not i["text"].startswith(("<command-", "<local-command-", "<bash-")) and "\x1b" not in i["text"]
        assert i["kind"] != "notice" or i["level"] in ("info", "warn", "error")
    assert (got["notice:err-1"]["level"], got["notice:err-1"]["text"]) == ("error", "API Error: 529 overloaded")
    assert got["notice:u-12"]["text"] == "completed"
    for skipped in ("a-1", "u-10", "cs-1", "sys-3", "req-1", "att-1", "my-1", "side-1"):
        assert not any(skipped in i for i in got)


def test_the_last_line_without_a_newline_is_read_and_a_torn_one_is_not(transcript):
    assert not transcript.read_bytes().endswith(b"\n")
    assert load_transcript(transcript)[-1]["text"] == "All done."
    transcript.write_bytes(transcript.read_bytes()[:-20])
    assert load_transcript(transcript)[-1]["id"] == "user:u-14"


def test_limit_keeps_the_latest_items_and_missing_files_give_nothing(transcript, tmp_path):
    assert [i["id"] for i in load_transcript(transcript, limit=3)] == EXPECTED_IDS[-3:]
    assert load_transcript(transcript, limit=0) == []
    assert load_transcript(tmp_path / "gone.jsonl") == []


def test_a_thinking_block_with_text_becomes_a_reasoning_item_and_model_is_kept(tmp_path):
    path = write(
        tmp_path / "t.jsonl",
        user_line("u1", "hi"),
        line(type="assistant", uuid="a1", message={"id": "m1", "model": "claude-opus-5-5", "content": [{"type": "thinking", "thinking": "hmm"}]}),
        line(type="assistant", uuid="a2", message={"id": "m1", "model": "claude-opus-5-5", "content": [{"type": "text", "text": "one"}]}),
        line(type="assistant", uuid="a3", message={"id": "m1", "model": "<synthetic>", "content": [{"type": "text", "text": "two"}]}),
    )
    got = by_id(load_transcript(path))
    assert (got["m1:thinking:0"]["kind"], got["m1:thinking:0"]["text"], got["m1:thinking:0"]["model"]) == ("reasoning", "hmm", "claude-opus-5-5")
    assert got["m1:text:0"]["model"] == "claude-opus-5-5"
    assert got["m1:text:1"]["text"] == "two" and "model" not in got["m1:text:1"]


def test_tool_result_returns_the_updated_tool_item():
    tools: dict = {}
    use = line(type="assistant", uuid="a", message={"id": "m", "content": [{"type": "tool_use", "id": "toolu_read", "name": "Read", "input": {"file_path": "f"}}]})
    (running,) = parse_line(use, tools)
    assert running["tool"]["status"] == "running"
    result = line(type="user", uuid="u", message={"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_read", "content": [{"type": "text", "text": "file body"}]}]},
                  toolUseResult={"type": "text"})
    (done,) = parse_line(result, tools)
    assert done is running and done["tool"]["status"] == "done" and done["tool"]["output"] == "file body"
    unknown = line(type="user", uuid="u2", message={"role": "user", "content": [{"type": "tool_result", "tool_use_id": "nope", "content": "x"}]})
    assert parse_line(unknown, tools) == []


def test_text_over_the_cap_is_cut_and_flagged():
    (item,) = parse_line(user_line("u-long", "z" * 100_001), {})
    assert len(item["text"]) == 100_000 and item["truncated"] is True
    (item,) = parse_line(user_line("u-ok", "z" * 100_000), {})
    assert len(item["text"]) == 100_000 and "truncated" not in item


def test_tool_input_and_output_are_cut_at_20000():
    tools: dict = {}
    small = line(type="assistant", uuid="a0", message={"id": "m0", "content": [{"type": "tool_use", "id": "t0", "name": "Bash", "input": {"command": "echo hi"}}]})
    (item,) = parse_line(small, tools)
    assert item["tool"]["input"] == {"command": "echo hi"} and "truncated" not in item
    use = line(type="assistant", uuid="a", message={"id": "m", "content": [{"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "echo " + "q" * 30_000}}]})
    (item,) = parse_line(use, tools)
    assert isinstance(item["tool"]["input"], str) and len(item["tool"]["input"]) == 20_000 and item["truncated"] is True
    assert len(item["tool"]["detail"]) == 120 and item["tool"]["command"].startswith("echo q")
    res = line(type="user", uuid="u", message={"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "x"}]},
               toolUseResult={"stdout": "o" * 30_000, "stderr": "", "interrupted": False})
    (done,) = parse_line(res, tools)
    assert done is item and len(done["tool"]["output"]) == 20_000 and done["truncated"] is True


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
    kept, cut = hunks_from([{"lines": ["+" + "x" * 5000, " short"]}])
    assert cut is False and [len(x) for x in kept[0]["lines"]] == [2000, 6]


def test_oversized_patch_marks_the_tool_item_truncated():
    tools: dict = {}
    use = line(type="assistant", uuid="a", message={"id": "m", "content": [{"type": "tool_use", "id": "t1", "name": "Edit", "input": {"file_path": "f"}}]})
    parse_line(use, tools)
    res = line(type="user", uuid="u", message={"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]},
               toolUseResult={"filePath": "f", "structuredPatch": [{"oldStart": 1, "oldLines": 0, "newStart": 1, "newLines": 0, "lines": ["+x"] * 2500}]})
    (item,) = parse_line(res, tools)
    assert item["tool"]["hunks"] == [] and item["truncated"] is True


@pytest.mark.parametrize("raw", [
    b"", b"   ", b"not json at all {", b"\xff\xfe\x00 broken bytes", b"[1,2,3]", b'"just a string"', b"null",
    b'{"type":"nope","uuid":"x"}', b'{"type":"user"}', b'{"type":"user","uuid":"x","message":"odd"}',
    b'{"type":"user","uuid":"x","message":{"content":42}}',
    b'{"type":"assistant","uuid":"x","message":{"content":[1,"a",null,{"type":"tool_use"}]}}',
    b'{"type":"system","uuid":"x","subtype":"local_command","content":7}', b'{"type":"system","subtype":"compact_boundary"}',
    b'{"type":"attachment","uuid":"x"}', b'{"type":"file-history-snapshot","uuid":"x"}', b'{"type":"cost-state"}',
    b'{"type":"ai-title","title":"x"}', b'{"type":"last-prompt"}',
    b'{"type":"user","uuid":"x","isMeta":true,"message":{"content":"hi"}}',
    b'{"type":"user","uuid":"x","isSidechain":true,"message":{"content":"hi"}}',
    b"[" * 100_000,
])
def test_unknown_and_garbage_lines_are_skipped(raw):
    assert parse_line(raw, {}) == []


def test_garbage_between_good_lines_does_not_stop_the_stream(tmp_path):
    path = tmp_path / "g.jsonl"
    path.write_bytes(user_line("u-1", "a") + b"\n{broken\n\n" + user_line("u-2", "b") + b"\n")
    assert [i["text"] for i in load_transcript(path)] == ["a", "b"]


def test_a_very_large_line_is_replaced_by_a_notice():
    raw = b'{"type":"user","uuid":"big","message":{"content":"' + b"a" * 8_000_001 + b'"}}'
    (notice,) = parse_line(raw, {})
    assert (notice["kind"], notice["text"], notice["level"]) == ("notice", "Skipped one very large transcript entry.", "warn")
    assert parse_line(raw, {})[0]["id"] == notice["id"]


def test_command_and_interrupt_variants():
    (a,) = parse_line(user_line("c1", "<command-name>/help</command-name><command-args></command-args>"), {})
    assert a["text"] == "Ran /help"
    (b,) = parse_line(user_line("c2", "<command-name>clear</command-name>"), {})
    assert b["text"] == "Ran /clear"
    (c,) = parse_line(user_line("c3", "[Request interrupted by user]"), {})
    assert c["text"] == "Stopped."
    (d,) = parse_line(user_line("c4", "<local-command-stdout>x</local-command-stdout>"), {})
    assert (d["kind"], d["level"], d["text"]) == ("notice", "info", "x")
    assert parse_line(user_line("c4b", "<local-command-stdout>\x1b[2m \x1b[22m</local-command-stdout>"), {}) == []
    (e,) = parse_line(user_line("c7", "<local-command-stdout>" + "z" * 5000 + "</local-command-stdout>"), {})
    assert len(e["text"]) == 4000 and e["truncated"] is True


def test_bash_mode_input_and_output():
    (a,) = parse_line(user_line("b1", "<bash-input>git status</bash-input>"), {})
    assert (a["kind"], a["text"]) == ("user", "! git status")
    (b,) = parse_line(user_line("b2", "<bash-stdout>ok</bash-stdout><bash-stderr>warn</bash-stderr>"), {})
    assert (b["kind"], b["level"], b["text"]) == ("notice", "info", "ok\nwarn")
    (c,) = parse_line(user_line("b3", "<bash-stdout></bash-stdout><bash-stderr>\x1b[31mnope\x1b[0m</bash-stderr>"), {})
    assert (c["kind"], c["level"], c["text"]) == ("notice", "error", "nope")
    assert parse_line(user_line("b4", "<bash-stdout></bash-stdout><bash-stderr></bash-stderr>"), {}) == []
    assert parse_line(user_line("b5", "<bash-input> </bash-input>"), {}) == []
    (d,) = parse_line(user_line("b6", "<bash-stdout>" + "z" * 3000 + "</bash-stdout><bash-stderr></bash-stderr>"), {})
    assert len(d["text"]) == 2000 and d["truncated"] is True


def test_system_local_command_never_leaks_raw_tags():
    plain = line(type="system", subtype="local_command", uuid="s1", timestamp="t", content="\x1b[1mhello\x1b[0m")
    (item,) = parse_line(plain, {})
    assert item["text"] == "hello"
    odd = line(type="system", subtype="local_command", uuid="s2", timestamp="t", content="<command-message>x</command-message>")
    assert parse_line(odd, {}) == []
    both = line(type="system", subtype="local_command", uuid="s3", timestamp="t", content="<command-name>/x</command-name><command-args>a</command-args>")
    assert [i["text"] for i in parse_line(both, {})] == ["Ran /x a"]


@pytest.mark.parametrize("text", ["what does <command-name> do?", "<div> is ignored, fix it", "<b>hi</b>"])
def test_typed_text_with_angle_brackets_stays_a_user_row(text):
    (item,) = parse_line(line(type="user", uuid="t", timestamp="t", promptSource="typed", message={"role": "user", "content": text}), {})
    assert (item["kind"], item["text"]) == ("user", text)


def test_command_text_inside_a_normal_message_is_not_a_command_notice():
    (item,) = parse_line(user_line("c5", "what does <command-name> do?"), {})
    assert item["kind"] == "user"
    assert parse_line(user_line("c6", "<div> is ignored"), {}) == []


def test_compact_summary_is_skipped():
    assert parse_line(line(type="user", uuid="cs", isCompactSummary=True, message={"role": "user", "content": "Summary of the chat"}), {}) == []


def test_tool_status_words_and_test_detection_rules():
    tools: dict = {}

    def run(tid: str, name: str, command: str, result, content: str = "", is_error: bool = False):
        parse_line(line(type="assistant", uuid="a" + tid, message={"id": "m" + tid, "content": [{"type": "tool_use", "id": tid, "name": name, "input": {"command": command}}]}), tools)
        block = {"type": "tool_result", "tool_use_id": tid, "content": content, "is_error": is_error}
        (item,) = parse_line(line(type="user", uuid="u" + tid, message={"content": [block]}, toolUseResult=result), tools)
        return item["tool"]

    out = "Tests: 2 failed, 5 passed, 7 total\n"
    assert run("t1", "Bash", "npx vitest run", {"stdout": out, "stderr": ""})["test"]["framework"] == "jest"
    assert run("t2", "PowerShell", "uv run pytest -q", {"stdout": "", "stderr": "=== 4 passed in 1.00s ==="})["test"]["passed"] == 4
    assert "test" not in run("t3", "Bash", "echo hi", {"stdout": "=== 4 passed in 1.00s ===", "stderr": ""})
    assert "test" not in run("t4", "Bash", "pytest", {"stdout": "no counts here", "stderr": ""})
    assert run("t5", "Bash", "ls", {"stdout": "", "stderr": ""}, "plain text result")["output"] == "plain text result"
    assert run("t6", "Bash", "x", {"stdout": "", "stderr": "", "interrupted": True}, "stopped", True)["status"] == "interrupted"
    assert run("t7", "Bash", "x", {}, "boom", True)["status"] == "error"
    assert run("t8", "Bash", "x", {}, "The user doesn't want to proceed", True)["status"] == "denied"
    assert run("t9", "Bash", "x", "Error: plain string", "No answer in Hivemind.", True)["status"] == "denied"


def test_tools_dict_is_bounded():
    tools: dict = {}
    for n in range(history.MAX_TOOLS + 50):
        parse_line(line(type="assistant", uuid=f"a{n}", message={"id": f"m{n}", "content": [{"type": "tool_use", "id": f"t{n}", "name": "Read", "input": {}}]}), tools)
    assert len(tools) == history.MAX_TOOLS
    assert "t0" not in tools and f"t{history.MAX_TOOLS + 49}" in tools


def test_tool_detail_matches_the_hook(transcript):
    tools = [i["tool"] for i in load_transcript(transcript) if i["kind"] == "tool"]
    assert len(tools) >= 12
    for tool in tools:
        assert hook.tool_detail(tool["name"], tool["input"]) == tool["detail"]
    assert {t["name"] for t in tools} >= {"Bash", "Read", "Edit", "Write", "Grep", "WebFetch", "WebSearch", "Agent", "Mystery"}


def link(uid: str, parent, kind: str = "user", text: str = "x", **extra) -> bytes:
    message = None
    if kind == "user":
        extra.setdefault("promptSource", "typed")
        message = {"role": "user", "content": text}
    elif kind == "assistant":
        message = {"id": f"m-{uid}", "role": "assistant", "content": [{"type": "text", "text": text}]}
    obj = {"type": kind, "uuid": uid, "parentUuid": parent, "timestamp": "t", **extra}
    if message:
        obj["message"] = message
    return line(**obj)


def tool_use(uid: str, parent: str, tid: str) -> bytes:
    block = {"type": "tool_use", "id": tid, "name": "Bash", "input": {"command": "ls"}}
    return line(type="assistant", uuid=uid, parentUuid=parent, timestamp="t", message={"id": f"m-{uid}", "role": "assistant", "content": [block]})


def tool_result(uid: str, parent: str, tid: str) -> bytes:
    block = {"type": "tool_result", "tool_use_id": tid, "content": "ok"}
    return line(type="user", uuid=uid, parentUuid=parent, timestamp="t", message={"role": "user", "content": [block]})


def ids(path: Path) -> list[str]:
    return [i["id"] for i in load_transcript(path)]


def test_a_rewind_drops_the_abandoned_turns(tmp_path):
    path = write(tmp_path / "t.jsonl", link("u1", None), link("a1", "u1", "assistant"), link("u2", "a1"), link("a2", "u2", "assistant"), link("u3", "a1"))
    assert ids(path) == ["user:u1", "m-a1:text:0", "user:u3"]


def test_ordinary_flow_never_looks_like_a_rewind(tmp_path):
    path = write(
        tmp_path / "t.jsonl", link("u1", None), tool_use("a1", "u1", "t1"), tool_use("a2", "a1", "t2"), tool_result("r1", "a1", "t1"),
        tool_result("r2", "a2", "t2"), link("a3", "r2", "assistant", "done"), link("td", "a3", "system", subtype="turn_duration"),
        line(type="attachment", uuid="at1", parentUuid="td", timestamp="t"), link("u2", "td"),
    )
    assert ids(path) == ["user:u1", "t1", "t2", "m-a3:text:0", "user:u2"]


def test_a_late_result_for_a_dropped_tool_is_ignored(tmp_path):
    path = write(tmp_path / "t.jsonl", link("u1", None), tool_use("a1", "u1", "t1"), link("u2", "u1", text="again"), tool_result("r1", "a1", "t1"))
    assert ids(path) == ["user:u1", "user:u2"]


def test_a_rewind_to_a_parent_outside_the_read_window_changes_nothing(tmp_path):
    path = write(tmp_path / "t.jsonl", link("u1", None), link("a1", "u1", "assistant"), link("u2", "nowhere"))
    assert ids(path) == ["user:u1", "m-a1:text:0", "user:u2"]


def test_project_dir_for_uses_the_given_home_and_the_resolved_root(tmp_path):
    root = tmp_path / "work"
    got = transcripts.project_dir_for(root, tmp_path / "home")
    assert got.parent == tmp_path / "home" / "projects"
    assert got.name == transcripts.encode_project_dir(root.resolve())
    assert transcripts.project_dir(root) == transcripts.project_dir_for(root, transcripts.claude_home())


def test_a_tool_with_no_result_loads_as_interrupted_never_running(tmp_path):
    path = write(tmp_path / "t.jsonl", link("u1", None), tool_use("a1", "u1", "t1"), tool_use("a2", "a1", "t2"), tool_result("r1", "a1", "t1"))
    got = by_id(load_transcript(path))
    assert got["t1"]["tool"]["status"] == "done" and got["t2"]["tool"]["status"] == "interrupted"
    assert not any((i.get("tool") or {}).get("status") == "running" for i in load_transcript(path))


def test_text_blocks_of_a_tool_result_are_joined():
    assert transcripts.text_of([{"type": "text", "text": "a"}, {"type": "image"}, {"type": "text", "text": "b"}]) == "a\nb"
    assert transcripts.text_of("plain") == "plain" and transcripts.text_of(None) == ""
    assert history.text_of is transcripts.text_of
