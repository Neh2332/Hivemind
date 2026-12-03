from __future__ import annotations

import json
import os
import time
from pathlib import Path

import pytest
from conftest import run_hook
from test_hook_policy import GELATO_CANCEL
from test_permission_request import Answerer

from hivemind import approvals
from hivemind import hook as hook_mod
from hivemind.paths import WorkspacePaths
from hivemind.policy import Policy
from hivemind.store.files import read_events

CHAT = "a1b2c3d4e5f6"
SID = "3c6d66d1-531d-4b1e-8117-a9001c12c568"
OTHER_SID = "9f9f66d1-531d-4b1e-8117-a9001c12c568"
TRANSCRIPT = "C:\\Users\\me\\.claude\\projects\\C--work-app\\3c6d66d1-531d-4b1e-8117-a9001c12c568.jsonl"
SDK = {"CLAUDE_CODE_ENTRYPOINT": "sdk-py"}
PUSH = {"command": "git push origin main"}


def write_state(ws: Path, chat: str = CHAT, session_id: str = SID) -> Path:
    path = ws / ".hivemind" / "chat" / f"{chat}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"term": chat, "session_id": session_id, "source": "chat", "busy": False, "attention": None, "connected": False}), encoding="utf-8")
    return path


def fire(ws: Path, event: str, env: dict | None = None, **extra) -> tuple[str, float]:
    payload = {"hook_event_name": event, "cwd": str(ws), "session_id": SID, "transcript_path": TRANSCRIPT, **extra}
    rc, out, took = run_hook(payload, ws, env=env)
    assert rc == 0
    return out, took


def events(ws: Path) -> list:
    return read_events(WorkspacePaths(ws).events).events


def make(ws: Path, monkeypatch, event: str = "PreToolUse", chat: str | None = CHAT, **extra) -> hook_mod.Hook:
    if chat is None:
        monkeypatch.delenv("HIVEMIND_CHAT_ID", raising=False)
    else:
        monkeypatch.setenv("HIVEMIND_CHAT_ID", chat)
    data = {"hook_event_name": event, "cwd": str(ws), "session_id": SID, "tool_name": "Bash", "tool_input": PUSH, "tool_use_id": "toolu_01", **extra}
    return hook_mod.Hook(ws, data)


def grants(ws: Path) -> list[str]:
    folder = ws / ".hivemind" / "chat" / "grants"
    return sorted(p.name for p in folder.iterdir()) if folder.is_dir() else []


def decision(h: hook_mod.Hook) -> tuple[str, str]:
    spec = (h.output or {}).get("hookSpecificOutput", {})
    return spec.get("permissionDecision", ""), spec.get("permissionDecisionReason", "")


def approve(monkeypatch, answer: str | None) -> None:
    monkeypatch.setattr(approvals, "wait", lambda hm, rid, *a, **k: answer)


def test_matching_state_file_makes_the_session_the_manager(ws):
    write_state(ws)
    fire(ws, "SessionStart", env={"HIVEMIND_CHAT_ID": CHAT, **SDK}, source="startup")
    session = json.loads((ws / ".hivemind" / "session.json").read_text(encoding="utf-8"))
    assert session["session_id"] == SID
    assert not (ws / ".hivemind" / "client-session.json").exists()
    seen = events(ws)
    assert seen and all(e.model_dump().get("client") in (None, "") for e in seen)
    raw = (ws / ".hivemind" / "events.jsonl").read_text(encoding="utf-8")
    assert '"client"' not in raw


def test_mismatched_session_id_keeps_the_client_label(ws):
    write_state(ws, session_id=OTHER_SID)
    fire(ws, "SessionStart", env={"HIVEMIND_CHAT_ID": CHAT, **SDK}, source="startup")
    client = json.loads((ws / ".hivemind" / "client-session.json").read_text(encoding="utf-8"))
    assert client["session_id"] == SID and client["client"] == "zed/sdk"
    assert not (ws / ".hivemind" / "session.json").exists()
    assert '"client": "zed/sdk"' in (ws / ".hivemind" / "events.jsonl").read_text(encoding="utf-8")


def test_missing_state_file_keeps_the_client_label(ws):
    fire(ws, "SessionStart", env={"HIVEMIND_CHAT_ID": CHAT, **SDK}, source="startup")
    assert (ws / ".hivemind" / "client-session.json").is_file()
    assert not (ws / ".hivemind" / "session.json").exists()


@pytest.mark.parametrize("chat", ["a1b2c3d4e5f", "a1b2c3d4e5f6a", "A1B2C3D4E5F6", "a1b2c3d4e5f6\n", "../x", ""])
def test_invalid_chat_id_keeps_the_client_label(ws, chat):
    for valid in (CHAT, "a1b2c3d4e5f", "a1b2c3d4e5f6a", "A1B2C3D4E5F6"):
        write_state(ws, chat=valid)
    fire(ws, "SessionStart", env={"HIVEMIND_CHAT_ID": chat, **SDK}, source="startup")
    assert (ws / ".hivemind" / "client-session.json").is_file()
    assert not (ws / ".hivemind" / "session.json").exists()


def test_empty_session_ids_never_match(ws):
    write_state(ws, session_id="")
    fire(ws, "SessionStart", env={"HIVEMIND_CHAT_ID": CHAT, **SDK}, source="startup", session_id="")
    assert (ws / ".hivemind" / "client-session.json").is_file()


def test_session_start_never_rewrites_the_state_file(ws):
    path = write_state(ws)
    before = path.read_text(encoding="utf-8")
    fire(ws, "SessionStart", env={"HIVEMIND_CHAT_ID": CHAT}, source="startup")
    fire(ws, "Stop", env={"HIVEMIND_CHAT_ID": CHAT})
    assert path.read_text(encoding="utf-8") == before


def test_chat_term_ignores_the_chat_id(ws, monkeypatch):
    write_state(ws)
    h = make(ws, monkeypatch)
    assert h.chat == CHAT
    assert h._chat_term() == ""
    monkeypatch.setenv("HIVEMIND_TERM_ID", "b1b2c3d4e5f6")
    assert h._chat_term() == "b1b2c3d4e5f6"


def test_chat_session_check_is_one_small_read(ws, monkeypatch):
    write_state(ws)
    times = []
    for _ in range(5):
        t = time.perf_counter()
        make(ws, monkeypatch)
        times.append(time.perf_counter() - t)
    assert min(times) < 0.05 * float(os.environ.get("HIVEMIND_PERF_SLACK", "1.0"))


@pytest.mark.parametrize("tool,tin", [("Bash", {"command": "ls -la"}), ("Edit", {"file_path": "a.txt", "old_string": "a", "new_string": "b"}),
                                      ("Write", {"file_path": "a.txt", "content": "x"}), ("Bash", {"command": GELATO_CANCEL})])
def test_chat_permission_request_sends_no_decision_and_keeps_attention(ws, tool, tin):
    write_state(ws)
    approvals.set_auto(True, 1)
    try:
        out, _ = fire(ws, "PermissionRequest", env={"HIVEMIND_CHAT_ID": CHAT}, tool_name=tool, tool_input=tin)
    finally:
        approvals.set_auto(False)
    assert out.strip() == ""
    assert approvals.pending(ws / ".hivemind") == []
    types = [e.type for e in events(ws)]
    assert "attention" in types and "approved" not in types


def test_terminal_permission_request_still_follows_auto_approve(ws):
    approvals.set_auto(True, 1)
    try:
        out, _ = fire(ws, "PermissionRequest", tool_name="Bash", tool_input={"command": "ls -la"})
    finally:
        approvals.set_auto(False)
    assert json.loads(out)["hookSpecificOutput"]["decision"] == {"behavior": "allow"}


def test_nested_process_permission_request_keeps_todays_behaviour(ws):
    write_state(ws, session_id=OTHER_SID)
    approvals.set_auto(True, 1)
    try:
        out, _ = fire(ws, "PermissionRequest", env={"HIVEMIND_CHAT_ID": CHAT}, tool_name="Bash", tool_input={"command": "ls -la"})
    finally:
        approvals.set_auto(False)
    assert json.loads(out)["hookSpecificOutput"]["decision"] == {"behavior": "allow"}


@pytest.mark.parametrize("mode", ["auto", "bypassPermissions"])
def test_chat_permission_request_in_full_control_sends_no_decision_and_no_full_control_event(ws, mode):
    write_state(ws)
    out, _ = fire(ws, "PermissionRequest", env={"HIVEMIND_CHAT_ID": CHAT}, tool_name="Bash", tool_input={"command": "ls -la"}, permission_mode=mode)
    assert out.strip() == ""
    types = [e.type for e in events(ws)]
    assert "attention" in types and "full_control" not in types
    assert not (ws / ".hivemind" / "security.jsonl").exists()


@pytest.mark.parametrize("tool", ["AskUserQuestion", "ExitPlanMode"])
def test_chat_interactive_permission_request_emits_approval_asked(ws, tool):
    write_state(ws)
    out, _ = fire(ws, "PermissionRequest", env={"HIVEMIND_CHAT_ID": CHAT}, tool_name=tool, tool_input={})
    assert out.strip() == ""
    assert [e.type for e in events(ws)].count("approval_asked") == 1


def test_chat_approval_times_out_to_a_deny(ws, monkeypatch):
    write_state(ws)
    approvals.touch_heartbeat(ws / ".hivemind")
    approve(monkeypatch, None)
    h = make(ws, monkeypatch)
    h._approval("Bash", PUSH, "It pushes to a remote.")
    assert decision(h) == ("deny", "No answer in Hivemind.")
    assert grants(ws) == []
    assert "approval_asked" not in [e.type for e in events(ws)]


def test_terminal_approval_timeout_still_asks(ws, monkeypatch):
    approvals.touch_heartbeat(ws / ".hivemind")
    approve(monkeypatch, None)
    h = make(ws, monkeypatch, chat=None)
    h._approval("Bash", PUSH, "It pushes to a remote.")
    assert decision(h)[0] == "ask"
    assert "approval_asked" in [e.type for e in events(ws)]


def test_chat_approval_with_closed_ui_denies(ws, monkeypatch):
    write_state(ws)
    h = make(ws, monkeypatch)
    h._approval("Bash", PUSH, "It pushes to a remote.")
    assert decision(h) == ("deny", "Open Hivemind to approve this.")


def test_terminal_approval_with_closed_ui_still_asks(ws, monkeypatch):
    h = make(ws, monkeypatch, chat=None)
    h._approval("Bash", PUSH, "It pushes to a remote.")
    assert decision(h)[0] == "ask"


def test_chat_pre_tool_use_with_closed_ui_denies_end_to_end(ws):
    write_state(ws)
    out, _ = fire(ws, "PreToolUse", env={"HIVEMIND_CHAT_ID": CHAT}, tool_name="Bash", tool_input=PUSH, tool_use_id="toolu_01")
    spec = json.loads(out)["hookSpecificOutput"]
    assert spec["permissionDecision"] == "deny" and spec["permissionDecisionReason"] == "Open Hivemind to approve this."
    out, _ = fire(ws, "PreToolUse", tool_name="Bash", tool_input=PUSH, tool_use_id="toolu_01")
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "ask"


def test_user_approval_leaves_one_grant_for_the_chat(ws):
    write_state(ws)
    with Answerer(ws, "approve") as answer:
        out, _ = fire(ws, "PreToolUse", env={"HIVEMIND_CHAT_ID": CHAT}, tool_name="Bash", tool_input=PUSH, tool_use_id="toolu_01")
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "allow"
    assert len(answer.seen) == 1
    expected = f"{CHAT}-{hook_mod.grant_key('toolu_01', 'Bash', PUSH)}"
    assert grants(ws) == [expected]


@pytest.mark.parametrize("shift,honoured", [(0, True), (5, False), (3600, False)])
def test_a_grant_dated_in_the_future_is_not_honoured(ws, shift, honoured):
    from types import SimpleNamespace

    from hivemind.agent.requests import Requests

    write_state(ws)
    with Answerer(ws, "approve"):
        fire(ws, "PreToolUse", env={"HIVEMIND_CHAT_ID": CHAT}, tool_name="Bash", tool_input=PUSH, tool_use_id="toolu_01")
    path = ws / ".hivemind" / "chat" / "grants" / grants(ws)[0]
    stamp = time.time() + shift
    os.utime(path, (stamp, stamp))
    owner = SimpleNamespace(session=SimpleNamespace(root=ws, chat_id=CHAT))
    assert Requests._consume_grant(owner, "toolu_01", "Bash", PUSH) is honoured
    assert grants(ws) == []


def test_user_approval_in_a_terminal_session_leaves_no_grant(ws):
    with Answerer(ws, "approve"):
        out, _ = fire(ws, "PreToolUse", tool_name="Bash", tool_input=PUSH, tool_use_id="toolu_01")
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "allow"
    assert grants(ws) == []


def test_user_rejection_leaves_no_grant(ws):
    write_state(ws)
    with Answerer(ws, "reject"):
        out, _ = fire(ws, "PreToolUse", env={"HIVEMIND_CHAT_ID": CHAT}, tool_name="Bash", tool_input=PUSH, tool_use_id="toolu_01")
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert grants(ws) == []


def test_auto_approve_and_remembered_leave_no_grant(ws, monkeypatch):
    write_state(ws)
    approvals.set_auto(True, 1)
    try:
        h = make(ws, monkeypatch)
        h._approval("Bash", PUSH, "It pushes to a remote.")
        assert decision(h)[0] == "allow"
    finally:
        approvals.set_auto(False)
    approvals.remember(ws / ".hivemind", "Bash", PUSH["command"])
    h = make(ws, monkeypatch)
    h._approval("Bash", PUSH, "It pushes to a remote.")
    assert decision(h) == ("allow", "Always allowed by the user in Hivemind.")
    assert grants(ws) == []


@pytest.mark.parametrize("tool_use_id", [None, "", 7, ["toolu_01"]])
def test_no_usable_tool_use_id_writes_no_grant(ws, monkeypatch, tool_use_id):
    write_state(ws)
    approvals.touch_heartbeat(ws / ".hivemind")
    approve(monkeypatch, "approve")
    h = make(ws, monkeypatch, tool_use_id=tool_use_id)
    h._approval("Bash", PUSH, "It pushes to a remote.")
    assert decision(h)[0] == "allow"
    assert grants(ws) == []


def test_a_repeated_approval_keeps_the_existing_grant(ws, monkeypatch):
    write_state(ws)
    approvals.touch_heartbeat(ws / ".hivemind")
    approve(monkeypatch, "approve")
    for _ in range(2):
        make(ws, monkeypatch)._approval("Bash", PUSH, "It pushes to a remote.")
    assert len(grants(ws)) == 1


def test_grant_key_is_stable_and_specific():
    a = hook_mod.grant_key("toolu_01", "Edit", {"file_path": "a.txt", "old_string": "x", "new_string": "y"})
    assert a == hook_mod.grant_key("toolu_01", "Edit", {"new_string": "y", "old_string": "x", "file_path": "a.txt"})
    assert len(a) == 32 and all(c in "0123456789abcdef" for c in a)
    assert a != hook_mod.grant_key("toolu_02", "Edit", {"file_path": "a.txt", "old_string": "x", "new_string": "y"})
    assert a != hook_mod.grant_key("toolu_01", "Write", {"file_path": "a.txt", "old_string": "x", "new_string": "y"})
    assert a != hook_mod.grant_key("toolu_01", "Edit", {"file_path": "a.txt", "old_string": "x", "new_string": "z"})
    assert hook_mod.grant_key("t", "Bash", {"command": "a"}) != hook_mod.grant_key("t", "Bash", {"command": "b"})
    assert hook_mod.grant_key("t", "Bash", {"command": "caf\u00e9 \ud83d\ude00"})


def test_a_grant_write_error_is_logged_and_the_hook_still_finishes(ws, monkeypatch):
    write_state(ws)
    approvals.touch_heartbeat(ws / ".hivemind")
    approve(monkeypatch, "approve")
    (ws / ".hivemind" / "chat" / "grants").write_text("not a folder", encoding="utf-8")
    h = make(ws, monkeypatch)
    h._approval("Bash", PUSH, "It pushes to a remote.")
    assert decision(h)[0] == "allow"
    assert (ws / ".hivemind" / "hook-errors.log").read_text(encoding="utf-8").strip()


def test_a_grant_write_error_in_a_real_run_still_exits_clean_and_allows(ws):
    write_state(ws)
    (ws / ".hivemind" / "chat" / "grants").write_text("not a folder", encoding="utf-8")
    with Answerer(ws, "approve"):
        out, took = fire(ws, "PreToolUse", env={"HIVEMIND_CHAT_ID": CHAT}, tool_name="Bash", tool_input=PUSH, tool_use_id="toolu_01")
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "allow"
    assert took < 5 * float(os.environ.get("HIVEMIND_PERF_SLACK", "1.0")) + 5


def test_subagent_start_records_the_agent_type(ws, monkeypatch):
    monkeypatch.setenv("HIVEMIND_NO_WATCH", "1")
    fire(ws, "SubagentStart", agent_type="dev", agent_id="a1b2c3d4")
    rt = json.loads((ws / ".hivemind" / "runtime.json").read_text(encoding="utf-8"))
    assert rt["agent_types"] == {"a1b2c3d4": "dev"}


def test_subagent_types_are_capped_at_fifty(ws, monkeypatch):
    monkeypatch.setenv("HIVEMIND_NO_WATCH", "1")
    for i in range(52):
        hook_mod.Hook(ws, {"hook_event_name": "SubagentStart", "cwd": str(ws), "session_id": SID, "agent_type": "dev", "agent_id": f"agent{i:03d}"}).run()
    rt = json.loads((ws / ".hivemind" / "runtime.json").read_text(encoding="utf-8"))
    assert len(rt["agent_types"]) == 50 and "agent000" not in rt["agent_types"] and "agent051" in rt["agent_types"]
    assert len(rt["agent_titles"]) == 50


class Spy:
    def __init__(self, monkeypatch, result=None, error: Exception | None = None) -> None:
        self.calls: list[dict] = []
        self.result = result
        self.error = error
        spy = self

        def check(policy, data):
            spy.calls.append(data)
            if spy.error:
                raise spy.error
            return spy.result

        monkeypatch.setattr(Policy, "check", check)


def decide(ws: Path, tool: str, tin: dict, agent: str = "manager", mode: str | None = "default") -> tuple[str, str, dict]:
    return hook_mod.instant_decision(ws, ws / ".hivemind", agent, tool, tin, mode)


def test_instant_decision_denies_what_policy_denies(ws):
    kind, reason, extra = decide(ws, "Bash", {"command": "claude -p hi"})
    assert kind == "deny" and reason and extra == {}


def test_instant_decision_denies_a_plain_policy_reason(ws, monkeypatch):
    Spy(monkeypatch, result="Hivemind: nope.")
    assert decide(ws, "Bash", {"command": "ls"}) == ("deny", "Hivemind: nope.", {})


def test_instant_decision_fails_closed_when_policy_crashes(ws, monkeypatch):
    Spy(monkeypatch, error=RuntimeError("boom"))
    assert decide(ws, "Bash", {"command": "ls"}) == ("deny", hook_mod.POLICY_FAILED_REASON, {})
    assert "boom" in (ws / ".hivemind" / "hook-errors.log").read_text(encoding="utf-8")


def test_instant_decision_too_large(ws):
    approvals.touch_heartbeat(ws / ".hivemind")
    kind, reason, extra = decide(ws, "Write", {"file_path": str(ws / "notes.txt"), "content": "x" * (hook_mod.APPROVAL_CONTENT_LIMIT + 1)})
    assert kind == "too_large" and "too large" in reason and extra == {}


def test_instant_decision_auto_approve(ws):
    approvals.set_auto(True, 1)
    try:
        assert decide(ws, "Bash", {"command": "ls -la"}) == ("auto", "Auto-approve is on in Hivemind.", {"auto": True})
    finally:
        approvals.set_auto(False)


def test_instant_decision_remembered(ws):
    approvals.remember(ws / ".hivemind", "Bash", "ls -la")
    assert decide(ws, "Bash", {"command": "ls -la"}) == ("remembered", "Always allowed by the user in Hivemind.", {"remembered": True})


def test_instant_decision_gelato_hold_for_auto_and_remembered(ws):
    tin = {"command": GELATO_CANCEL}
    approvals.set_auto(True, 1)
    try:
        assert decide(ws, "Bash", tin)[0::2] == ("gelato_hold", {"auto": True})
    finally:
        approvals.set_auto(False)
    approvals.remember(ws / ".hivemind", "Bash", GELATO_CANCEL)
    assert decide(ws, "Bash", tin)[0::2] == ("gelato_hold", {"remembered": True})


def test_instant_decision_asks_the_user_when_the_ui_is_open(ws):
    approvals.touch_heartbeat(ws / ".hivemind")
    kind, reason, extra = decide(ws, "Bash", {"command": "ls -la"})
    assert (kind, reason, extra) == ("ask_user", hook_mod.ASK_REASON, {})
    assert decide(ws, "Bash", {"command": GELATO_CANCEL})[0] == "ask_user"


def test_instant_decision_no_ui(ws):
    assert decide(ws, "Bash", {"command": "ls -la"}) == ("no_ui", "Open Hivemind to approve this.", {})
    assert decide(ws, "Bash", {"command": GELATO_CANCEL})[0] == "no_ui"


def test_instant_decision_passes_the_subagent_type_to_policy(ws, monkeypatch):
    spy = Spy(monkeypatch)
    decide(ws, "Bash", {"command": "ls"}, agent="dev")
    decide(ws, "Bash", {"command": "ls"}, agent="manager")
    assert spy.calls[0]["agent_type"] == "dev" and spy.calls[0]["hook_event_name"] == "PermissionRequest"
    assert spy.calls[0]["cwd"] == str(ws) and spy.calls[0]["tool_input"] == {"command": "ls"}
    assert "agent_type" not in spy.calls[1]


@pytest.mark.parametrize("mode", ["auto", "bypassPermissions"])
def test_instant_decision_steps_aside_in_full_control_before_any_check(ws, monkeypatch, mode):
    spy = Spy(monkeypatch, result="Hivemind: nope.")
    approvals.set_auto(True, 1)
    try:
        for tool, tin in [("Bash", {"command": "claude -p hi"}), ("Bash", {"command": GELATO_CANCEL}), ("Bash", {"command": "ls"})]:
            assert decide(ws, tool, tin, mode=mode) == ("full_control", mode, {})
    finally:
        approvals.set_auto(False)
    assert spy.calls == [] and approvals.pending(ws / ".hivemind") == []


@pytest.mark.parametrize("mode", ["default", "plan", "acceptEdits", "dontAsk", None, "AUTO", 1])
def test_instant_decision_checks_policy_in_other_modes(ws, monkeypatch, mode):
    spy = Spy(monkeypatch)
    assert decide(ws, "Bash", {"command": "ls"}, mode=mode)[0] != "full_control"
    assert len(spy.calls) == 1


def test_approval_still_uses_the_shared_shortcuts_for_a_terminal_session(ws, monkeypatch):
    approvals.set_auto(True, 1)
    try:
        h = make(ws, monkeypatch, chat=None)
        h._approval("Bash", PUSH, "It pushes to a remote.")
        assert decision(h) == ("allow", "Auto-approve is on in Hivemind.")
        h = make(ws, monkeypatch, chat=None)
        h._approval("Bash", {"command": GELATO_CANCEL}, "gelato", gelato=True)
        assert h.output is None
    finally:
        approvals.set_auto(False)
    h = make(ws, monkeypatch, chat=None)
    h._approval("Write", {"file_path": "a.txt", "content": "x" * (hook_mod.APPROVAL_CONTENT_LIMIT + 1)}, "big")
    assert decision(h)[0] == "deny" and "too large" in decision(h)[1]


TERM = "b1b2c3d4e5f6"
SDK_CHAT = {"HIVEMIND_CHAT_ID": CHAT, **SDK}


def recorded_calls(ws: Path) -> list[dict]:
    from fixtures.fake_sdk import load

    calls = []
    for row in load("hooks"):
        tap = row.get("tap")
        if tap and tap["event"] != "PermissionRequest":
            calls.append({**tap["input"], "cwd": str(ws)})
    return calls


def denied_call(ws: Path, sid: str) -> dict:
    return {"hook_event_name": "PreToolUse", "session_id": sid, "cwd": str(ws), "tool_name": "Bash", "tool_input": {"command": "claude -p hi"}, "tool_use_id": "toolu_9"}


def replay(ws: Path, env: dict, calls: list[dict]) -> list[str]:
    outputs = []
    for call in calls:
        rc, out, _ = run_hook(call, ws, env=env)
        assert rc == 0
        outputs.append(out)
    return outputs


def trace(ws: Path) -> dict:
    hm = ws / ".hivemind"

    def rows(name: str) -> list[dict]:
        path = hm / name
        lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
        return [{k: v for k, v in json.loads(line).items() if k != "ts"} for line in lines if line.strip()]

    session = json.loads((hm / "session.json").read_text(encoding="utf-8")) if (hm / "session.json").exists() else None
    return {"events": rows("events.jsonl"), "security": rows("security.jsonl"),
            "session": {k: v for k, v in (session or {}).items() if k != "ts"}, "client": (hm / "client-session.json").exists()}


def test_recorded_sdk_hook_calls_reach_the_activity_log_as_the_manager(ws):
    calls = recorded_calls(ws)
    sid = calls[0]["session_id"]
    write_state(ws, session_id=sid)
    outputs = replay(ws, SDK_CHAT, calls)
    seen = events(ws)
    assert {"session_start", "prompt", "route", "tool_use", "stop"} <= {e.type for e in seen}
    assert all(e.agent == "manager" and "client" not in e.model_dump(exclude_none=True) for e in seen)
    assert '"client"' not in (ws / ".hivemind" / "events.jsonl").read_text(encoding="utf-8")
    session = json.loads((ws / ".hivemind" / "session.json").read_text(encoding="utf-8"))
    assert session["session_id"] == sid and not (ws / ".hivemind" / "client-session.json").exists()
    prompt = next(json.loads(o) for c, o in zip(calls, outputs, strict=True) if c["hook_event_name"] == "UserPromptSubmit" and o)
    assert "[Hivemind routing]" in prompt["hookSpecificOutput"]["additionalContext"]


def test_chat_and_terminal_sessions_leave_the_same_events_security_entries_and_hook_output(ws, tmp_path):
    import shutil

    twin = Path(shutil.copytree(ws, tmp_path / "twin"))
    calls = recorded_calls(ws)
    sid = calls[0]["session_id"]
    write_state(ws, session_id=sid)

    def sequence(root: Path) -> list[dict]:
        return [{**c, "cwd": str(root)} for c in calls[:-1]] + [denied_call(root, sid), {**calls[-1], "cwd": str(root)}]

    chat_out = replay(ws, SDK_CHAT, sequence(ws))
    term_out = replay(twin, {"HIVEMIND_TERM_ID": TERM}, sequence(twin))
    assert [json.loads(o) if o else None for o in chat_out] == [json.loads(o) if o else None for o in term_out]
    chat, term = trace(ws), trace(twin)
    assert chat == term
    assert chat["security"] and chat["security"][0]["kind"] == "blocked" and any(e["type"] == "blocked" for e in chat["events"])


def test_a_nested_process_with_the_inherited_chat_id_never_overwrites_session_json(ws):
    write_state(ws)
    fire(ws, "SessionStart", env=SDK_CHAT, source="startup")
    path = ws / ".hivemind" / "session.json"
    before = path.read_text(encoding="utf-8")
    payload = {"hook_event_name": "SessionStart", "cwd": str(ws), "session_id": OTHER_SID, "transcript_path": TRANSCRIPT, "source": "startup"}
    rc, _, _ = run_hook(payload, ws, env=SDK_CHAT)
    assert rc == 0
    assert path.read_text(encoding="utf-8") == before
    client = json.loads((ws / ".hivemind" / "client-session.json").read_text(encoding="utf-8"))
    assert client["session_id"] == OTHER_SID and client["client"] == "zed/sdk"
    assert json.loads(before)["session_id"] == SID
