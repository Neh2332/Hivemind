from __future__ import annotations

import json

import pytest
from test_permission_request import Answerer, run_hook

from hivemind.hook import GITHUB_REASON
from hivemind.policy import Approve, Policy, github_related


def pre(ws, tool: str, tin: dict) -> dict:
    return {"hook_event_name": "PreToolUse", "cwd": str(ws), "tool_name": tool, "tool_input": tin}


@pytest.mark.parametrize(
    "tool, tin, expected",
    [
        ("Bash", {"command": "git push origin main"}, True),
        ("Bash", {"command": "git pull --rebase"}, True),
        ("Bash", {"command": "git fetch origin"}, True),
        ("Bash", {"command": "git clone https://example.com/x.git"}, True),
        ("Bash", {"command": "git remote add origin git@host:x.git"}, True),
        ("Bash", {"command": "gh pr create --fill"}, True),
        ("PowerShell", {"command": "gh.exe run list"}, True),
        ("Bash", {"command": "curl https://api.github.com/repos/a/b"}, True),
        ("Bash", {"command": "cat ~/.config/gh/hosts.yml"}, True),
        ("Bash", {"command": "echo $GITHUB_TOKEN"}, True),
        ("WebFetch", {"url": "https://github.com/a/b"}, True),
        ("WebFetch", {"url": "https://raw.githubusercontent.com/a/b/main/x"}, True),
        ("WebSearch", {"query": "github actions cache"}, True),
        ("mcp__github__create_issue", {}, True),
        ("Write", {"file_path": "C:/proj/.github/workflows/ci.yml"}, True),
        ("Bash", {"command": "pip install requests"}, False),
        ("Bash", {"command": "git status"}, False),
        ("Bash", {"command": "git commit -m fix"}, False),
        ("Bash", {"command": "git checkout -b feature"}, False),
        ("Bash", {"command": "git merge dev"}, False),
        ("Bash", {"command": "curl https://example.com/x"}, False),
        ("Bash", {"command": "echo ghost"}, False),
        ("Bash", {"command": "ls gh-notes"}, False),
        ("WebFetch", {"url": "https://docs.python.org/3/"}, False),
        ("WebSearch", {"query": "python dataclasses"}, False),
        ("Write", {"file_path": "C:/proj/src/app.py"}, False),
        ("Edit", {"file_path": "C:/proj/.claude/settings.local.json"}, False),
    ],
)
def test_github_related_classifier(tool, tin, expected):
    assert github_related(tool, tin) is expected


def test_policy_still_flags_the_actions_it_always_did(ws):
    for cmd in ("pip install requests", "git push origin main", "curl https://example.com/x"):
        assert isinstance(Policy(ws).check(pre(ws, "Bash", {"command": cmd})), Approve), cmd


def test_non_github_rule_hits_no_longer_open_a_popup(ws):
    with Answerer(ws, "reject") as answer:
        for cmd in ("pip install requests", "curl https://example.com/x"):
            rc, out = run_hook(pre(ws, "Bash", {"command": cmd}), ws)
            assert rc == 0 and out == "", cmd
    assert answer.seen == []


def test_non_github_file_and_web_rules_do_not_open_a_popup(ws):
    with Answerer(ws, "reject") as answer:
        rc, out = run_hook(pre(ws, "Write", {"file_path": str(ws / "run.cmd"), "content": "echo hi"}), ws)
        assert rc == 0 and out == ""
        rc, out = run_hook(pre(ws, "WebFetch", {"url": "https://example.com/page"}), ws)
        assert rc == 0 and out == ""
    assert answer.seen == []


def test_github_actions_still_ask(ws):
    with Answerer(ws, "reject") as answer:
        rc, out = run_hook(pre(ws, "Bash", {"command": "git push origin main"}), ws)
        decision = json.loads(out)["hookSpecificOutput"]
        assert decision["permissionDecision"] == "deny"
        rc, out = run_hook(pre(ws, "Bash", {"command": "gh pr create --fill"}), ws)
        assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert [e["tool"] for e in answer.seen] == ["Bash", "Bash"]
    assert "pushes" in answer.seen[0]["reason"] or "push" in answer.seen[0]["reason"].lower()


def test_github_actions_can_be_approved(ws):
    with Answerer(ws, "approve") as answer:
        rc, out = run_hook(pre(ws, "Bash", {"command": "gh run list"}), ws)
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "allow"
    assert len(answer.seen) == 1


def test_hard_blocks_still_deny_without_a_popup(ws):
    flag = "--dangerously-" + "skip-permissions"
    with Answerer(ws, "approve") as answer:
        rc, out = run_hook(pre(ws, "Bash", {"command": f"claude {flag}"}), ws)
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert answer.seen == []


def test_claudes_own_prompts_still_reach_the_popup_for_non_github_actions(ws):
    payload = {"hook_event_name": "PermissionRequest", "cwd": str(ws), "tool_name": "Bash", "tool_input": {"command": "pip install requests"}}
    with Answerer(ws, "approve") as answer:
        rc, out = run_hook(payload, ws)
    assert json.loads(out)["hookSpecificOutput"]["decision"] == {"behavior": "allow"}
    assert len(answer.seen) == 1


def test_manager_webfetch_to_github_pops_up(ws):
    payload = pre(ws, "WebFetch", {"url": "https://github.com/a/b"})
    assert Policy(ws).check(payload) is None
    with Answerer(ws, "reject") as answer:
        rc, out = run_hook(payload, ws)
    spec = json.loads(out)["hookSpecificOutput"]
    assert spec["permissionDecision"] == "deny" and "rejected" in spec["permissionDecisionReason"]
    assert len(answer.seen) == 1 and answer.seen[0]["reason"] == GITHUB_REASON
    with Answerer(ws, "approve"):
        rc, out = run_hook(payload, ws)
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "allow"


def test_github_workflow_write_pops_up(ws):
    payload = pre(ws, "Write", {"file_path": str(ws / ".github" / "workflows" / "ci.yml"), "content": "on: push\n"})
    with Answerer(ws, "reject"):
        rc, out = run_hook(payload, ws)
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "deny"
    with Answerer(ws, "approve"):
        rc, out = run_hook(payload, ws)
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "allow"


def test_github_mcp_tool_pops_up(ws):
    with Answerer(ws, "reject") as answer:
        rc, out = run_hook(pre(ws, "mcp__github__create_issue", {"title": "x"}), ws)
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert [e["tool"] for e in answer.seen] == ["mcp__github__create_issue"]


def test_reading_github_files_does_not_pop_up(ws):
    ci = str(ws / ".github" / "workflows" / "ci.yml")
    with Answerer(ws, "reject") as answer:
        for tool, tin in (("Read", {"file_path": ci}), ("Grep", {"pattern": "on", "path": ci}), ("Glob", {"pattern": "*.yml", "path": ci})):
            rc, out = run_hook(pre(ws, tool, tin), ws)
            assert rc == 0 and out == "", tool
    assert answer.seen == []


def test_read_only_shell_mention_of_github_does_not_pop_up(ws):
    with Answerer(ws, "reject") as answer:
        rc, out = run_hook(pre(ws, "Bash", {"command": "grep -r github.com src"}), ws)
    assert rc == 0 and out == ""
    assert answer.seen == []


def test_websearch_mentioning_github_does_not_pop_up(ws):
    with Answerer(ws, "reject") as answer:
        rc, out = run_hook(pre(ws, "WebSearch", {"query": "github actions cache"}), ws)
    assert rc == 0 and out == ""
    assert answer.seen == []


def test_hard_deny_is_not_turned_into_a_popup(ws):
    with Answerer(ws, "approve") as answer:
        rc, out = run_hook(pre(ws, "Bash", {"command": "echo github.com > .hivemind/approvals/x.json"}), ws)
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert answer.seen == []
