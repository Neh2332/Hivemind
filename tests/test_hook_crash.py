from __future__ import annotations

import io
import json
import sys
import types
from pathlib import Path

import pytest
from conftest import run_hook

from hivemind import hook as hook_mod
from hivemind.hook import POLICY_FAILED_REASON
from hivemind.policy import LOCKED_REASON, Policy


def pre(ws: Path, tool: str, tin: dict, **extra) -> dict:
    return {"hook_event_name": "PreToolUse", "cwd": str(ws), "tool_name": tool, "tool_input": tin, **extra}


def locked_write(ws: Path) -> dict:
    return pre(ws, "Write", {"file_path": str(ws / ".hivemind" / "approvals" / "x.json"), "content": "{}"})


def run_main(monkeypatch, payload: dict) -> tuple[int, str]:
    out = io.StringIO()
    monkeypatch.setattr(sys, "stdin", types.SimpleNamespace(buffer=io.BytesIO(json.dumps(payload).encode("utf-8"))))
    monkeypatch.setattr(sys, "stdout", out)
    with pytest.raises(SystemExit) as exc:
        hook_mod.main()
    return exc.value.code, out.getvalue()


def decision(out: str) -> dict:
    return json.loads(out)["hookSpecificOutput"]


def test_deny_still_prints_when_emit_raises(ws, monkeypatch):
    def boom(self, *a, **k):
        raise RuntimeError("emit broke")

    monkeypatch.setattr(hook_mod.Hook, "emit", boom)
    code, out = run_main(monkeypatch, locked_write(ws))
    assert code == 0
    assert decision(out)["permissionDecision"] == "deny"
    assert decision(out)["permissionDecisionReason"] == LOCKED_REASON


def test_non_int_agent_task_does_not_break_a_deny(ws):
    (ws / ".hivemind" / "runtime.json").write_text(json.dumps({"agent_task": {"manager": "x"}}), encoding="utf-8")
    rc, out, _ = run_hook(locked_write(ws), ws)
    assert rc == 0
    assert decision(out)["permissionDecision"] == "deny"


def test_runtime_json_list_is_ignored(ws):
    (ws / ".hivemind" / "runtime.json").write_text("[]", encoding="utf-8")
    rc, out, _ = run_hook(locked_write(ws), ws)
    assert rc == 0
    assert decision(out)["permissionDecision"] == "deny"


def test_agent_task_accepts_only_whole_numbers(ws):
    rt = ws / ".hivemind" / "runtime.json"
    h = hook_mod.Hook(ws, {})
    for table, want in (({"a": 4}, 4), ({"a": "7"}, 7), ({"a": "x"}, None), ({"a": True}, None), ({"a": 1.5}, None), ([], None)):
        rt.write_text(json.dumps({"agent_task": table}), encoding="utf-8")
        assert h.agent_task("a") == want, table


def test_policy_works_when_state_json_is_a_list(ws):
    (ws / ".hivemind" / "state.json").write_text("[]", encoding="utf-8")
    assert Policy(ws).check(pre(ws, "Read", {"file_path": str(ws / "README.md")})) is None
    assert Policy(ws).check(locked_write(ws)) == LOCKED_REASON


def test_policy_json_list_is_ignored(ws):
    (ws / ".hivemind" / "policy.json").write_text("[]", encoding="utf-8")
    assert Policy(ws).check(pre(ws, "Read", {"file_path": str(ws / "README.md")})) is None
    assert Policy(ws).check(locked_write(ws)) == LOCKED_REASON


def test_policy_check_crash_denies(ws, monkeypatch):
    def boom(self, data):
        raise RuntimeError("boom")

    monkeypatch.setattr("hivemind.policy.Policy.check", boom)
    code, out = run_main(monkeypatch, pre(ws, "Read", {"file_path": str(ws / "README.md")}))
    assert code == 0
    assert decision(out)["permissionDecision"] == "deny"
    assert decision(out)["permissionDecisionReason"] == POLICY_FAILED_REASON
    assert "boom" in (ws / ".hivemind" / "hook-errors.log").read_text(encoding="utf-8")


def test_github_check_crash_denies(ws, monkeypatch):
    def boom(tool, tin):
        raise RuntimeError("gh boom")

    monkeypatch.setattr("hivemind.policy.github_related", boom)
    code, out = run_main(monkeypatch, pre(ws, "Read", {"file_path": str(ws / "README.md")}))
    assert code == 0
    assert decision(out)["permissionDecisionReason"] == POLICY_FAILED_REASON


def test_policy_init_crash_denies(ws, monkeypatch):
    def boom(self, root):
        raise RuntimeError("init boom")

    monkeypatch.setattr("hivemind.policy.Policy.__init__", boom)
    code, out = run_main(monkeypatch, pre(ws, "Read", {"file_path": str(ws / "README.md")}))
    assert code == 0
    assert decision(out)["permissionDecisionReason"] == POLICY_FAILED_REASON
    assert "init boom" in (ws / ".hivemind" / "hook-errors.log").read_text(encoding="utf-8")


def test_non_dict_payload_prints_nothing(ws, monkeypatch):
    out = io.StringIO()
    monkeypatch.setattr(sys, "stdin", types.SimpleNamespace(buffer=io.BytesIO(b"[1, 2]")))
    monkeypatch.setattr(sys, "stdout", out)
    with pytest.raises(SystemExit) as exc:
        hook_mod.main()
    assert exc.value.code == 0 and out.getvalue() == ""
