from __future__ import annotations

import json

import pytest
from conftest import run_hook

from hivemind import trust
from hivemind.paths import WorkspacePaths
from hivemind.store.files import read_events

LOCKED_CMD = "echo x > .hivemind/locks/demo.lock"


def pre(ws, tool: str, tin: dict) -> dict:
    rc, out, _ = run_hook({"hook_event_name": "PreToolUse", "cwd": str(ws), "tool_name": tool, "tool_input": tin, "agent_type": "dev"}, ws)
    assert rc == 0
    return json.loads(out).get("hookSpecificOutput", {}) if out.strip() else {}


def test_set_and_clear(ws):
    assert not trust.is_trusted(ws)
    trust.set_trusted(ws, True)
    assert trust.is_trusted(ws)
    assert not trust.is_trusted(ws / "other")
    trust.set_trusted(ws, False)
    assert not trust.is_trusted(ws)


def test_hook_blocks_until_trusted_then_records_bypass(ws):
    assert pre(ws, "Bash", {"command": LOCKED_CMD}).get("permissionDecision") == "deny"
    trust.set_trusted(ws, True)
    assert pre(ws, "Bash", {"command": LOCKED_CMD}).get("permissionDecision") != "deny"
    assert pre(ws, "Write", {"file_path": str(ws / ".hivemind" / "state.json"), "content": "{}"}).get("permissionDecision") != "deny"
    events = read_events(WorkspacePaths(ws).events).events
    assert any(e.type == "bypassed" for e in events)


def test_agents_cannot_turn_trust_on(ws):
    for tool, tin in (("Bash", {"command": "hm trust on"}), ("PowerShell", {"command": "hivemind.exe trust on"}),
                      ("Write", {"file_path": str(trust.trusted_file()), "content": "{}"})):
        out = pre(ws, tool, tin)
        assert out.get("permissionDecision") == "deny"
        assert "Only the user" in out.get("permissionDecisionReason", "")
    assert not trust.is_trusted(ws)


def test_trusted_agent_may_turn_it_off(ws):
    trust.set_trusted(ws, True)
    assert pre(ws, "Bash", {"command": "hm trust off"}).get("permissionDecision") != "deny"


def test_cli_trust(ws, capsys, monkeypatch):
    from hivemind import cli

    def run(*argv: str) -> str:
        with pytest.raises(SystemExit) as done:
            cli.main(list(argv))
        assert done.value.code == 0
        return capsys.readouterr().out

    monkeypatch.chdir(ws)
    assert "Mod mode is on" in run("trust", "on")
    assert trust.is_trusted(ws)
    assert "Mod mode is on" in run("trust")
    assert "Mod mode is off" in run("trust", "off")
    assert not trust.is_trusted(ws)
