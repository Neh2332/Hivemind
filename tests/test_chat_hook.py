from __future__ import annotations

import json
from pathlib import Path

import pytest
from conftest import run_hook

TERM = "a1b2c3d4e5f6"
SID = "3c6d66d1-531d-4b1e-8117-a9001c12c568"
TRANSCRIPT = "C:\\Users\\me\\.claude\\projects\\C--work-app\\3c6d66d1-531d-4b1e-8117-a9001c12c568.jsonl"


def fire(ws: Path, event: str, term: str | None = TERM, **extra) -> int:
    payload = {"hook_event_name": event, "cwd": str(ws), "session_id": SID, "transcript_path": TRANSCRIPT, **extra}
    rc, _out, _t = run_hook(payload, ws, env={"HIVEMIND_TERM_ID": term} if term is not None else None)
    return rc


def state_path(ws: Path, term: str = TERM) -> Path:
    return ws / ".hivemind" / "chat" / f"{term}.json"


def state(ws: Path) -> dict:
    return json.loads(state_path(ws).read_text(encoding="utf-8"))


def test_session_start_writes_the_full_record(ws):
    assert fire(ws, "SessionStart", source="startup") == 0
    rec = state(ws)
    assert rec["term"] == TERM and rec["session_id"] == SID and rec["transcript_path"] == TRANSCRIPT
    assert rec["source"] == "startup" and rec["busy"] is False and rec["attention"] is None and rec["ts"].endswith("Z")


@pytest.mark.parametrize("term", [None, "", "ABC", "a1b2c3d4e5f6a", "a1b2c3d4e5f", "A1B2C3D4E5F6", "../x"])
def test_no_valid_term_writes_nothing(ws, term):
    assert fire(ws, "SessionStart", term=term, source="startup") == 0
    assert not (ws / ".hivemind" / "chat").exists()


def test_subagent_session_writes_nothing(ws):
    assert fire(ws, "SessionStart", source="startup", agent_type="dev") == 0
    assert not (ws / ".hivemind" / "chat").exists()


def test_mcp_client_session_writes_nothing(ws):
    rc, _out, _t = run_hook({"hook_event_name": "SessionStart", "cwd": str(ws), "session_id": SID, "source": "startup"}, ws,
                            env={"HIVEMIND_TERM_ID": TERM, "CLAUDE_CODE_ENTRYPOINT": "claude-vscode"})
    assert rc == 0
    assert not (ws / ".hivemind" / "chat").exists()


def test_prompt_then_stop_flip_busy(ws):
    fire(ws, "SessionStart", source="startup")
    fire(ws, "UserPromptSubmit", prompt="hello")
    assert state(ws)["busy"] is True
    fire(ws, "Stop", last_assistant_message="done")
    rec = state(ws)
    assert rec["busy"] is False and rec["attention"] is None
    assert rec["session_id"] == SID and rec["transcript_path"] == TRANSCRIPT


def test_stop_failure_clears_busy_and_attention(ws):
    fire(ws, "SessionStart", source="startup")
    fire(ws, "UserPromptSubmit", prompt="hello")
    fire(ws, "Notification", message="m", notification_type="permission_prompt")
    assert fire(ws, "StopFailure", error="rate_limit") == 0
    rec = state(ws)
    assert rec["busy"] is False and rec["attention"] is None


def test_system_notice_turn_sets_busy_and_keeps_attention(ws):
    fire(ws, "SessionStart", source="startup")
    fire(ws, "Notification", message="m", notification_type="permission_prompt")
    assert fire(ws, "UserPromptSubmit", prompt="<task-notification><task-id>abcd1234</task-id><status>completed</status></task-notification>") == 0
    rec = state(ws)
    assert rec["busy"] is True and rec["attention"]["type"] == "permission_prompt"


def test_prompt_without_a_state_file_creates_none(ws):
    fire(ws, "UserPromptSubmit", prompt="hello")
    assert not state_path(ws).exists()


def test_permission_prompt_sets_attention_and_next_prompt_clears_it(ws):
    fire(ws, "SessionStart", source="startup")
    fire(ws, "Notification", message="x" * 500, notification_type="permission_prompt")
    att = state(ws)["attention"]
    assert att["type"] == "permission_prompt" and att["message"] == "x" * 300 and att["ts"].endswith("Z")
    fire(ws, "UserPromptSubmit", prompt="ok")
    assert state(ws)["attention"] is None


def test_elicitation_dialog_sets_attention(ws):
    fire(ws, "SessionStart", source="startup")
    fire(ws, "Notification", message="pick one", notification_type="elicitation_dialog")
    assert state(ws)["attention"]["type"] == "elicitation_dialog"


def test_idle_prompt_does_not_set_attention(ws):
    fire(ws, "SessionStart", source="startup")
    fire(ws, "Notification", message="waiting", notification_type="idle_prompt")
    assert state(ws)["attention"] is None


def test_other_session_leaves_the_file_alone(ws):
    fire(ws, "SessionStart", source="startup")
    fire(ws, "UserPromptSubmit", prompt="hi")
    before = state_path(ws).read_text(encoding="utf-8")
    rc, _out, _t = run_hook({"hook_event_name": "Stop", "cwd": str(ws), "session_id": "other-session"}, ws, env={"HIVEMIND_TERM_ID": TERM})
    assert rc == 0
    assert state_path(ws).read_text(encoding="utf-8") == before
    assert state(ws)["busy"] is True


def test_new_session_start_replaces_the_record(ws):
    fire(ws, "SessionStart", source="startup")
    fire(ws, "UserPromptSubmit", prompt="hi")
    rc, _out, _t = run_hook({"hook_event_name": "SessionStart", "cwd": str(ws), "session_id": "next", "transcript_path": "t.jsonl", "source": "clear"}, ws,
                            env={"HIVEMIND_TERM_ID": TERM})
    assert rc == 0
    rec = state(ws)
    assert rec["session_id"] == "next" and rec["source"] == "clear" and rec["busy"] is False


@pytest.mark.parametrize("content", ["not json", "[1, 2]", "", "{"])
def test_corrupt_state_file_does_not_fail_the_hook(ws, content):
    fire(ws, "SessionStart", source="startup")
    state_path(ws).write_text(content, encoding="utf-8")
    for event, extra in (("UserPromptSubmit", {"prompt": "hi"}), ("Stop", {}), ("Notification", {"message": "m", "notification_type": "permission_prompt"})):
        assert fire(ws, event, **extra) == 0
    assert state_path(ws).read_text(encoding="utf-8") == content
