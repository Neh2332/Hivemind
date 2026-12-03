from __future__ import annotations

import json
import threading

import pytest

from hivemind import atomicio, policy
from hivemind.agent import chatfile
from hivemind.policy import LOCKED_REASON, Policy

CHAT = "a1b2c3d4e5f6"


def item(item_id: str, text: str = "hi", ts: str = "2026-12-02T10:00:00Z", **extra) -> dict:
    return {"id": item_id, "kind": "assistant", "ts": ts, "turn": 0, "text": text, **extra}


def test_round_trip_keeps_order(tmp_path):
    for i, ts in enumerate(["2026-12-02T10:00:00Z", "2026-12-02T10:00:01Z", "2026-12-02T10:00:02Z"]):
        chatfile.append(tmp_path, CHAT, item(f"m{i}", f"text {i}", ts))
    items, order, last_ts = chatfile.load(tmp_path, CHAT)
    assert order == ["m0", "m1", "m2"]
    assert items["m1"]["text"] == "text 1"
    assert last_ts == "2026-12-02T10:00:02Z"


def test_missing_file_loads_empty(tmp_path):
    assert chatfile.load(tmp_path, CHAT) == ({}, [], "")


def test_last_line_per_id_wins_and_keeps_first_position(tmp_path):
    chatfile.append(tmp_path, CHAT, item("a", "one"))
    chatfile.append(tmp_path, CHAT, item("b", "two"))
    chatfile.append(tmp_path, CHAT, item("a", "one, edited", streaming=False))
    items, order, _ = chatfile.load(tmp_path, CHAT)
    assert order == ["a", "b"]
    assert items["a"]["text"] == "one, edited"


def test_torn_last_line_and_bad_json_are_skipped(tmp_path):
    chatfile.append(tmp_path, CHAT, item("a"))
    path = chatfile.items_path(tmp_path, CHAT)
    with open(path, "ab") as fh:
        fh.write(b"not json at all\n[1, 2]\n{\"no_id\": 1}\n" + json.dumps(item("b")).encode("utf-8")[:20])
    items, order, _ = chatfile.load(tmp_path, CHAT)
    assert order == ["a"]
    assert list(items) == ["a"]


def test_limit_keeps_the_newest_ids(tmp_path):
    for i in range(5):
        chatfile.append(tmp_path, CHAT, item(f"m{i}"))
    items, order, _ = chatfile.load(tmp_path, CHAT, limit=2)
    assert order == ["m3", "m4"]
    assert set(items) == {"m3", "m4"}


def test_oversize_item_is_cut_and_flagged(tmp_path):
    big = "x" * (chatfile.MAX_LINE * 2)
    chatfile.append(tmp_path, CHAT, {"id": "t1", "kind": "tool", "ts": "2026-12-02T10:00:00Z", "tool": {"name": "Bash", "output": big, "status": "done"}})
    chatfile.append(tmp_path, CHAT, item("m1", big))
    path = chatfile.items_path(tmp_path, CHAT)
    assert all(len(line) <= chatfile.MAX_LINE + 1 for line in path.read_bytes().splitlines(keepends=True))
    items, _, _ = chatfile.load(tmp_path, CHAT)
    assert items["t1"]["truncated"] is True and 0 < len(items["t1"]["tool"]["output"]) < len(big)
    assert items["m1"]["truncated"] is True and 0 < len(items["m1"]["text"]) < len(big)


def test_oversize_input_is_dropped_when_text_and_output_are_empty(tmp_path):
    tool = {"name": "Write", "input": {"content": "y" * (chatfile.MAX_LINE * 2)}, "status": "done"}
    chatfile.append(tmp_path, CHAT, {"id": "t1", "kind": "tool", "ts": "2026-12-02T10:00:00Z", "tool": tool})
    items, _, _ = chatfile.load(tmp_path, CHAT)
    assert items["t1"]["tool"]["input"] == {} and items["t1"]["truncated"] is True


def test_small_item_is_not_flagged(tmp_path):
    chatfile.append(tmp_path, CHAT, item("m1"))
    assert "truncated" not in chatfile.load(tmp_path, CHAT)[0]["m1"]


def test_replace_swaps_the_file(tmp_path):
    chatfile.append(tmp_path, CHAT, item("old"))
    chatfile.replace(tmp_path, CHAT, [item("n1"), item("n2")])
    assert chatfile.load(tmp_path, CHAT)[1] == ["n1", "n2"]


def test_replace_leaves_the_old_file_when_writing_fails(tmp_path, monkeypatch):
    chatfile.append(tmp_path, CHAT, item("old"))

    def boom(src, dst):
        raise OSError("disk full")

    monkeypatch.setattr(atomicio.os, "replace", boom)
    with pytest.raises(OSError):
        chatfile.replace(tmp_path, CHAT, [item("n1")])
    monkeypatch.undo()
    assert chatfile.load(tmp_path, CHAT)[1] == ["old"]
    assert [p.name for p in chatfile.chat_dir(tmp_path).iterdir()] == [f"{CHAT}.jsonl"]


def test_replace_with_unserializable_item_leaves_the_old_file(tmp_path):
    chatfile.append(tmp_path, CHAT, item("old"))
    with pytest.raises(TypeError):
        chatfile.replace(tmp_path, CHAT, [item("n1", extra={1, 2})])
    assert chatfile.load(tmp_path, CHAT)[1] == ["old"]


def test_earlier_returns_the_items_before_an_id(tmp_path):
    for i in range(6):
        chatfile.append(tmp_path, CHAT, item(f"m{i}"))
    assert [i["id"] for i in chatfile.earlier(tmp_path, CHAT, "m4", 2)] == ["m2", "m3"]
    assert [i["id"] for i in chatfile.earlier(tmp_path, CHAT, "m2", 10)] == ["m0", "m1"]
    assert chatfile.earlier(tmp_path, CHAT, "m0", 5) == []
    assert chatfile.earlier(tmp_path, CHAT, "nope", 5) == []


@pytest.mark.parametrize("bad", ["", "../x", "A1B2C3D4E5F6", "a1b2c3d4e5f", "a1b2c3d4e5f6a", "a1b2c3d4e5f6\n", "a1b2c3d4e5g6"])
def test_bad_chat_id_is_rejected(tmp_path, bad):
    with pytest.raises(ValueError):
        chatfile.append(tmp_path, bad, item("a"))
    with pytest.raises(ValueError):
        chatfile.load(tmp_path, bad)
    with pytest.raises(ValueError):
        chatfile.index_put(tmp_path, bad, "sid", "t", "c", "u")
    assert not (tmp_path / ".hivemind").exists()


def test_index_put_inserts_then_updates_one_entry(tmp_path):
    chatfile.index_put(tmp_path, CHAT, "sid-1", "First", "2026-12-02T10:00:00Z", "2026-12-02T10:00:00Z", "/t/1.jsonl")
    chatfile.index_put(tmp_path, CHAT, "sid-1", "Renamed", "2026-12-02T10:00:00Z", "2026-12-02T11:00:00Z", "/t/1.jsonl")
    entries = chatfile.index_get(tmp_path)
    assert len(entries) == 1
    assert entries[0]["title"] == "Renamed" and entries[0]["updated"] == "2026-12-02T11:00:00Z"
    assert set(entries[0]) == {"chat_id", "session_id", "title", "created", "updated", "transcript_path"}


def test_index_get_lists_newest_first_and_ignores_junk(tmp_path):
    chatfile.index_put(tmp_path, "000000000001", "s1", "old", "c", "2026-12-01T00:00:00Z")
    chatfile.index_put(tmp_path, "000000000002", "s2", "new", "c", "2026-12-02T00:00:00Z")
    path = chatfile.index_path(tmp_path)
    data = json.loads(path.read_text(encoding="utf-8"))
    data["chats"].append("junk")
    data["chats"].append({"title": "no id"})
    path.write_text(json.dumps(data), encoding="utf-8")
    assert [c["chat_id"] for c in chatfile.index_get(tmp_path)] == ["000000000002", "000000000001"]


def test_index_get_on_a_missing_or_broken_file(tmp_path):
    assert chatfile.index_get(tmp_path) == []
    chatfile.index_path(tmp_path).parent.mkdir(parents=True)
    chatfile.index_path(tmp_path).write_text("{broken", encoding="utf-8")
    assert chatfile.index_get(tmp_path) == []


def test_index_update_from_two_threads_loses_nothing(tmp_path):
    errors = []

    def put(start: int):
        try:
            for i in range(start, start + 15):
                chatfile.index_put(tmp_path, f"{i:012x}", f"s{i}", f"t{i}", "c", f"2026-12-02T00:00:{i % 60:02d}Z")
        except Exception as exc:
            errors.append(exc)

    threads = [threading.Thread(target=put, args=(0,)), threading.Thread(target=put, args=(100,))]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert errors == []
    assert len(chatfile.index_get(tmp_path)) == 30


def test_chat_for_session_finds_an_entry(tmp_path):
    chatfile.index_put(tmp_path, CHAT, "sid-9", "T", "c", "u")
    assert chatfile.chat_for_session(tmp_path, "sid-9")["chat_id"] == CHAT
    assert chatfile.chat_for_session(tmp_path, "other") is None
    assert chatfile.chat_for_session(tmp_path, "") is None


def test_parallel_appends_write_whole_lines(tmp_path):
    def run(tag: str):
        for i in range(40):
            chatfile.append(tmp_path, CHAT, item(f"{tag}{i}", tag * 200))

    threads = [threading.Thread(target=run, args=(t,)) for t in "ab"]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    items, order, _ = chatfile.load(tmp_path, CHAT)
    assert len(order) == 80


def test_chat_folder_is_locked_for_agents(ws):
    assert ".hivemind/chat/" in policy.LOCKED_DIRS
    edit = {"hook_event_name": "PreToolUse", "cwd": str(ws), "tool_name": "Edit", "agent_type": "backend",
            "tool_input": {"file_path": ".hivemind/chat/index.json", "old_string": "a", "new_string": "b"}}
    bash = {"hook_event_name": "PreToolUse", "cwd": str(ws), "tool_name": "Bash", "agent_type": "backend",
            "tool_input": {"command": "echo x > .hivemind/chat/a.jsonl"}}
    assert Policy(ws).check(edit) == LOCKED_REASON
    assert Policy(ws).check(bash) == LOCKED_REASON
