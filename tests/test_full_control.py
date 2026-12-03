from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from test_hook_policy import GELATO_CANCEL, _confirm_cancel

from hivemind import approvals, policy, trust
from hivemind import hook as hook_mod
from hivemind.paths import WorkspacePaths, global_home
from hivemind.policy import Policy
from hivemind.store.files import load_team, read_events

MISSING = object()
FULL = ["auto", "bypassPermissions"]
OTHER = [MISSING, "default", "plan", "dontAsk"]
ODD = [None, "", "manual", "AUTO", "Auto", " auto", "bypasspermissions", "bypass", 1, True, ["auto"], {"mode": "auto"}]
AGENTS = [{}, {"agent_type": "dev", "agent_id": "a1b2c3d4"}]
DEV = {"agent_type": "dev"}
NAMES = ["claude_p", "skip_permissions", "exec_mcp", "trust_on", "auto_approve_on", "login_read", "auto_approve_write"]
STOP_TEXT = "the user stopped this run"


def login() -> str:
    return str(Path(os.environ["CLAUDE_CONFIG_DIR"]) / ".credentials.json")


def case(name: str) -> tuple[str, dict, str | None]:
    return {
        "claude_p": ("Bash", {"command": "claude -p hi"}, None),
        "skip_permissions": ("Bash", {"command": "claude --dangerously-skip-permissions"}, None),
        "exec_mcp": ("mcp__serena__execute_shell_command", {"command": "dir"}, None),
        "trust_on": ("Bash", {"command": "hm trust on"}, trust.USER_ONLY),
        "auto_approve_on": ("Bash", {"command": "hm auto-approve on"}, trust.CONTROL_ONLY),
        "login_read": ("Read", {"file_path": login()}, None),
        "auto_approve_write": ("Write", {"file_path": str(global_home() / "auto-approve.json"), "content": '{"until": 9999999999}'}, trust.CONTROL_ONLY),
    }[name]


def hook(ws: Path, payload: dict, timeout: int = 30) -> tuple[str, dict]:
    proc = subprocess.run([sys.executable, "-m", "hivemind.hook"], input=json.dumps(payload).encode("utf-8"), capture_output=True, cwd=str(ws), timeout=timeout)
    assert proc.returncode == 0
    raw = proc.stdout.decode("utf-8")
    return raw, (json.loads(raw).get("hookSpecificOutput", {}) if raw.strip() else {})


def payload(ws: Path, event: str, tool: str, tin: dict, mode=MISSING, **extra) -> dict:
    data = {"hook_event_name": event, "cwd": str(ws), "tool_name": tool, "tool_input": tin, "session_id": "fc", **extra}
    if mode is not MISSING:
        data["permission_mode"] = mode
    return data


def pre(ws: Path, tool: str, tin: dict, mode=MISSING, **extra) -> tuple[str, dict]:
    return hook(ws, payload(ws, "PreToolUse", tool, tin, mode, **extra))


def perm(ws: Path, tool: str, tin: dict, mode=MISSING, **extra) -> tuple[str, dict]:
    return hook(ws, payload(ws, "PermissionRequest", tool, tin, mode, **extra))


def stepped_aside(ws: Path, raw: str) -> None:
    assert raw.strip() == ""
    assert approvals.pending(ws / ".hivemind") == []


def events(ws: Path) -> list:
    return read_events(WorkspacePaths(ws).events).events


def of_type(ws: Path, kind: str) -> list:
    return [e for e in events(ws) if e.type == kind]


def security_lines(ws: Path) -> list[dict]:
    path = ws / ".hivemind" / "security.jsonl"
    return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines() if x.strip()] if path.is_file() else []


def set_state(ws: Path, **fields) -> None:
    path = ws / ".hivemind" / "state.json"
    state = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    state.update(fields)
    path.write_text(json.dumps(state), encoding="utf-8")


def runtime(ws: Path) -> dict:
    return json.loads((ws / ".hivemind" / "runtime.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("extra", AGENTS)
@pytest.mark.parametrize("mode", FULL)
@pytest.mark.parametrize("name", NAMES)
def test_full_control_steps_aside_and_labels(ws, name, mode, extra):
    tool, tin, detail = case(name)
    raw, _ = pre(ws, tool, tin, mode, **extra)
    stepped_aside(ws, raw)
    labelled = of_type(ws, "full_control")
    assert len(labelled) == 1
    assert labelled[0].extra["permission_mode"] == mode
    assert labelled[0].agent == (extra.get("agent_type") or "manager")
    assert labelled[0].detail and (detail is None or labelled[0].detail == detail)
    assert not of_type(ws, "blocked")
    lines = [x for x in security_lines(ws) if x["kind"] == "full_control"]
    assert len(lines) == 1 and lines[0]["status"] == "logged"


@pytest.mark.parametrize("mode", FULL)
def test_full_control_does_not_label_an_approve_reason(ws, mode):
    raw, _ = pre(ws, "Read", {"file_path": str(ws / ".env")}, mode)
    stepped_aside(ws, raw)
    assert not of_type(ws, "full_control")


@pytest.mark.parametrize("mode", FULL)
def test_full_control_github_steps_aside_even_with_auto_approve(ws, mode):
    approvals.touch_heartbeat(ws / ".hivemind")
    raw, _ = pre(ws, "Bash", {"command": "gh pr create --fill"}, mode)
    stepped_aside(ws, raw)
    assert len(of_type(ws, "full_control")) == 1
    approvals.set_auto(True, 1)
    raw, _ = pre(ws, "Bash", {"command": "gh pr create --fill"}, mode)
    stepped_aside(ws, raw)
    assert not of_type(ws, "approved")


@pytest.mark.parametrize("mode", FULL)
def test_full_control_gelato_steps_aside_and_marks_used(ws, mode):
    raw, _ = pre(ws, "Bash", {"command": GELATO_CANCEL}, mode)
    stepped_aside(ws, raw)
    assert "Gelato Connect" in of_type(ws, "full_control")[0].detail
    used = _confirm_cancel(ws)
    raw, _ = pre(ws, "Bash", {"command": GELATO_CANCEL}, mode)
    stepped_aside(ws, raw)
    assert used.is_file()


@pytest.mark.parametrize("tool", ["AskUserQuestion", "ExitPlanMode"])
@pytest.mark.parametrize("mode", FULL)
def test_full_control_interactive_tools_step_aside(ws, tool, mode):
    raw, _ = pre(ws, tool, {}, mode)
    stepped_aside(ws, raw)


@pytest.mark.parametrize("mode", FULL)
def test_full_control_delegation_still_records_the_start(ws, mode):
    raw, _ = pre(ws, "Agent", {"subagent_type": "dev", "description": "Dev: fix x", "prompt": "task 26: fix x"}, mode)
    stepped_aside(ws, raw)
    delegates = of_type(ws, "delegate")
    assert delegates and delegates[0].extra["target"] == "dev"
    rt = runtime(ws)
    assert rt["agent_task"]["dev"] == 26
    assert rt["pending_titles"][-1]["title"] and rt["pending_titles"][-1]["type"] == "dev"


@pytest.mark.parametrize("mode", FULL)
def test_full_control_plain_command_records_tool_start_only(ws, mode):
    raw, _ = pre(ws, "Bash", {"command": "echo hi"}, mode)
    stepped_aside(ws, raw)
    assert of_type(ws, "tool_start")
    assert not of_type(ws, "full_control")


@pytest.mark.parametrize("mode", FULL)
def test_full_control_beats_mod_mode_locks(ws, mode):
    trust.set_trusted(ws, True)
    raw, _ = pre(ws, "Bash", {"command": "hm auto-approve on"}, mode)
    stepped_aside(ws, raw)
    assert of_type(ws, "full_control")[0].detail == trust.CONTROL_ONLY


def test_full_control_policy_crash_gives_no_decision(ws, monkeypatch):
    def boom(self, data):
        raise RuntimeError("policy crash")

    monkeypatch.setattr("hivemind.policy.Policy.check", boom)
    h = hook_mod.Hook(ws, payload(ws, "PreToolUse", "Bash", {"command": "claude -p hi"}, "auto"))
    h.on_PreToolUse()
    assert h.output is None
    assert (ws / ".hivemind" / "hook-errors.log").is_file()


@pytest.mark.parametrize("mode", OTHER)
@pytest.mark.parametrize("name", NAMES[:6])
def test_other_modes_keep_the_old_denies(ws, name, mode):
    tool, tin, _ = case(name)
    _, out = pre(ws, tool, tin, mode)
    assert out.get("permissionDecision") == "deny"
    assert name != "trust_on" or out["permissionDecisionReason"] == trust.USER_ONLY
    assert name != "auto_approve_on" or out["permissionDecisionReason"] == policy.HM_SUB_REASON
    assert not of_type(ws, "full_control")


@pytest.mark.parametrize("mode", OTHER)
def test_other_modes_still_ask_about_github(ws, mode):
    _, out = pre(ws, "Bash", {"command": "gh pr create --fill"}, mode)
    assert out.get("permissionDecision") == "ask"


@pytest.mark.parametrize("mode", FULL)
def test_full_control_permission_request_steps_aside(ws, mode):
    approvals.touch_heartbeat(ws / ".hivemind")
    raw, _ = perm(ws, "Bash", {"command": "npm install left-pad"}, mode)
    stepped_aside(ws, raw)
    assert of_type(ws, "attention")
    asked = of_type(ws, "full_control")
    assert len(asked) == 1 and asked[0].extra["permission_mode"] == mode and asked[0].extra["asked"] is True
    assert [x for x in security_lines(ws) if x["kind"] == "full_control"]


@pytest.mark.parametrize("mode", FULL)
def test_full_control_permission_request_ignores_auto_approve(ws, mode):
    approvals.touch_heartbeat(ws / ".hivemind")
    approvals.set_auto(True, 1)
    raw, _ = perm(ws, "Bash", {"command": "npm install left-pad"}, mode)
    stepped_aside(ws, raw)
    assert not of_type(ws, "approved")


@pytest.mark.parametrize("mode", OTHER)
def test_other_modes_keep_auto_approve_on_permission_request(ws, mode):
    approvals.touch_heartbeat(ws / ".hivemind")
    approvals.set_auto(True, 1)
    _, out = perm(ws, "Bash", {"command": "npm install left-pad"}, mode)
    assert out["decision"] == {"behavior": "allow"}
    assert not of_type(ws, "full_control")


@pytest.mark.parametrize("mode", FULL)
def test_full_control_interactive_permission_request_keeps_approval_asked(ws, mode):
    perm(ws, "AskUserQuestion", {}, mode)
    assert of_type(ws, "approval_asked")
    assert not of_type(ws, "full_control")


@pytest.mark.parametrize("mode", FULL)
def test_stop_still_denies_in_full_control(ws, mode):
    set_state(ws, stopped=True)
    _, out = pre(ws, "Bash", {"command": "echo hi"}, mode)
    assert out["permissionDecision"] == "deny" and STOP_TEXT in out["permissionDecisionReason"]
    assert of_type(ws, "blocked")
    assert not of_type(ws, "full_control")


@pytest.mark.parametrize("mode", FULL)
def test_stop_agent_still_denies_in_full_control(ws, mode):
    set_state(ws, stopped_agents={"a1b2c3d4": time.time()})
    _, out = pre(ws, "Bash", {"command": "echo hi"}, mode, agent_id="a1b2c3d4")
    assert out["permissionDecision"] == "deny" and "stopped this agent" in out["permissionDecisionReason"]


@pytest.mark.parametrize("mode", FULL)
def test_pause_workspace_denies_delegation_in_full_control(ws, mode):
    set_state(ws, paused=True)
    _, out = pre(ws, "Agent", {"subagent_type": "dev", "description": "d", "prompt": "p"}, mode)
    assert out["permissionDecision"] == "deny" and "workspace is paused" in out["permissionDecisionReason"]
    raw, _ = pre(ws, "Bash", {"command": "echo hi"}, mode)
    stepped_aside(ws, raw)


@pytest.mark.parametrize("mode", FULL)
def test_pause_agent_denies_in_full_control(ws, mode):
    set_state(ws, agents={"dev": {"paused": True}})
    _, out = pre(ws, "Bash", {"command": "echo hi"}, mode, **DEV)
    assert out["permissionDecision"] == "deny" and "is paused by the user" in out["permissionDecisionReason"]


@pytest.mark.parametrize("mode", FULL)
def test_full_control_mode_value_is_exact(mode):
    assert hook_mod.Hook(Path("."), {"permission_mode": mode}).full_control() == mode


@pytest.mark.parametrize("value", ODD, ids=repr)
def test_full_control_rejects_odd_values(value):
    assert hook_mod.Hook(Path("."), {"permission_mode": value}).full_control() == ""


def test_full_control_needs_the_field():
    assert hook_mod.Hook(Path("."), {}).full_control() == ""


def test_stop_holds_in_mod_mode_and_full_control(ws):
    trust.set_trusted(ws, True)
    set_state(ws, stopped=True)
    _, out = pre(ws, "Bash", {"command": "echo hi"}, "auto")
    assert out["permissionDecision"] == "deny"


def test_user_hold_matches_check(ws):
    agent = {**DEV, "agent_id": "a1b2c3d4"}
    states = [
        ({"stopped": True}, payload(ws, "PreToolUse", "Bash", {"command": "echo hi"})),
        ({"stopped_agents": {"a1b2c3d4": time.time()}}, payload(ws, "PreToolUse", "Bash", {"command": "echo hi"}, **agent)),
        ({"paused": True}, payload(ws, "PreToolUse", "Agent", {"subagent_type": "dev", "prompt": "p"})),
        ({"agents": {"dev": {"paused": True}}}, payload(ws, "PreToolUse", "Bash", {"command": "echo hi"}, **DEV)),
        ({"agents": {"dev": {"paused": True}}}, payload(ws, "PreToolUse", "Agent", {"subagent_type": "dev-deep", "prompt": "p"})),
    ]
    for state, data in states:
        set_state(ws, stopped=False, stopped_agents={}, paused=False, agents={})
        set_state(ws, **state)
        held = Policy(ws).user_hold(data)
        assert held and held == Policy(ws).check(data)
    set_state(ws, stopped=False, stopped_agents={}, paused=False, agents={})
    for tool, tin in (("Bash", {"command": "echo hi"}), ("Agent", {"subagent_type": "dev", "prompt": "p"}), ("Read", {"file_path": str(ws / "a.txt")})):
        assert Policy(ws).user_hold(payload(ws, "PreToolUse", tool, tin)) is None


def test_generated_text_says_hivemind_blocks_nothing_in_full_control(ws):
    from hivemind.gen.manager import manager_section

    assert "blocks nothing" in (ws / ".claude" / "agents" / "dev.md").read_text(encoding="utf-8")
    section = manager_section(load_team(WorkspacePaths(ws)), str(ws))
    assert "blocks nothing" in section and "Approve or Reject" in section
