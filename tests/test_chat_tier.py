from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest
from conftest import run_hook

from hivemind.policy import CHAT_WRITE_REASON, LOCKED_REASON, Approve, Policy

CHAT = "backend-chat"


def write(ws: Path, fp: str, agent: str = CHAT) -> dict:
    return {"hook_event_name": "PreToolUse", "cwd": str(ws), "tool_name": "Write", "tool_input": {"file_path": fp, "content": "hi"},
            "agent_type": agent}


def bash(ws: Path, cmd: str, agent: str = "backend") -> dict:
    return {"hook_event_name": "PreToolUse", "cwd": str(ws), "tool_name": "Bash", "tool_input": {"command": cmd}, "agent_type": agent}


def denied_targets(ws: Path) -> list[str]:
    return [
        "CLAUDE.md",
        ".claude/settings.local.json",
        str(ws.parent / "elsewhere" / "x.md"),
        "\\\\server\\share\\x.md",
        ".hivemind/channels/../tasks/0001-x.md",
        ".hivemind/channels/sub/x.md",
        ".hivemind/channels/x.md.",
        ".hivemind/channels/x.md:ads",
        ".hivemind/channels/",
    ]


@pytest.mark.parametrize("index", range(9))
def test_chat_tier_writes_outside_channels_are_denied(ws, index):
    target = denied_targets(ws)[index]
    assert Policy(ws).check(write(ws, target)) == CHAT_WRITE_REASON
    rc, out, _ = run_hook(write(ws, target), ws)
    assert rc == 0
    spec = json.loads(out)["hookSpecificOutput"]
    assert spec["permissionDecision"] == "deny"
    assert spec["permissionDecisionReason"] == CHAT_WRITE_REASON


def test_chat_tier_cannot_write_through_a_link_in_channels(ws):
    (ws / "src").mkdir(exist_ok=True)
    link = ws / ".hivemind" / "channels" / "link"
    link.parent.mkdir(parents=True, exist_ok=True)
    try:
        if os.name == "nt":
            import _winapi

            _winapi.CreateJunction(str(ws / "src"), str(link))
        else:
            os.symlink(ws / "src", link)
    except (OSError, subprocess.SubprocessError):
        pytest.skip("cannot create a link here")
    assert Policy(ws).check(write(ws, ".hivemind/channels/link/x.md")) == CHAT_WRITE_REASON


def test_chat_tier_may_write_a_channel_file(ws):
    assert Policy(ws).check(write(ws, ".hivemind/channels/a--b.md")) is None
    assert Policy(ws).check(write(ws, str(ws / ".hivemind" / "channels" / "a--b.md"))) is None


def test_locks_folder_is_locked_for_agents(ws):
    p = Policy(ws)
    assert p.check(write(ws, ".hivemind/locks/tasks.lock", agent="backend")) == LOCKED_REASON
    assert p.check(bash(ws, "rm .hivemind/locks/tasks.lock")) == LOCKED_REASON
    assert p.check(bash(ws, "cat .hivemind/locks/tasks.lock")) is None
    why = p.check(bash(ws, "cd .hivemind/locks"))
    assert why and not isinstance(why, Approve)


def test_security_resolutions_file_is_protected(ws):
    why = Policy(ws).check(write(ws, ".hivemind/security-resolved.json", agent="backend"))
    assert isinstance(why, Approve)
    why = Policy(ws).check(bash(ws, "echo {} > .hivemind/security-resolved.json"))
    assert why
