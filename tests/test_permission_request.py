from __future__ import annotations

import json
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from hivemind import approvals
from hivemind.approval_summary import summarize
from hivemind.paths import WorkspacePaths
from hivemind.store.files import read_events


def run_hook(payload: dict, cwd: Path) -> tuple[int, str]:
    proc = subprocess.run([sys.executable, "-m", "hivemind.hook"], input=json.dumps(payload).encode("utf-8"), capture_output=True, cwd=str(cwd))
    return proc.returncode, proc.stdout.decode("utf-8")


def permission(ws: Path, tool: str, tin: dict, **extra) -> dict:
    return {"hook_event_name": "PermissionRequest", "cwd": str(ws), "tool_name": tool, "tool_input": tin, **extra}


class Answerer:
    def __init__(self, ws: Path, decision: str, always: bool = False) -> None:
        self.hm = ws / ".hivemind"
        self.decision = decision
        self.always = always
        self.seen: list[dict] = []
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self.loop, daemon=True)

    def loop(self) -> None:
        while not self.stop.is_set():
            approvals.touch_heartbeat(self.hm)
            for entry in approvals.pending(self.hm):
                if any(s["id"] == entry["id"] for s in self.seen):
                    continue
                self.seen.append(entry)
                approvals.decide(self.hm, entry["id"], self.decision, always=self.always, entry=entry)
            time.sleep(0.05)

    def __enter__(self) -> Answerer:
        self.thread.start()
        time.sleep(0.2)
        return self

    def __exit__(self, *exc) -> None:
        self.stop.set()
        self.thread.join(2)


def test_closed_ui_leaves_claudes_own_prompt(ws):
    rc, out = run_hook(permission(ws, "Bash", {"command": "ls -la"}), ws)
    assert rc == 0 and out == ""


def test_approve_allows_and_the_popup_carries_a_summary(ws):
    with Answerer(ws, "approve") as answer:
        rc, out = run_hook(permission(ws, "Bash", {"command": "rm -rf node_modules", "description": "Remove node_modules directory"}), ws)
    decision = json.loads(out)["hookSpecificOutput"]
    assert decision["hookEventName"] == "PermissionRequest" and decision["decision"] == {"behavior": "allow"}
    entry = answer.seen[0]
    assert entry["risk"] == "high" and "Deletes files or folders" in entry["summary"] and "Remove node_modules directory" in entry["summary"]
    assert entry["detail"] == "rm -rf node_modules"
    types = [e.type for e in read_events(WorkspacePaths(ws).events).events]
    assert "approval_requested" in types and "approved" in types


def test_deny_tells_claude_not_to_retry(ws):
    with Answerer(ws, "reject"):
        rc, out = run_hook(permission(ws, "Bash", {"command": "npm install left-pad"}), ws)
    decision = json.loads(out)["hookSpecificOutput"]["decision"]
    assert decision["behavior"] == "deny" and decision["interrupt"] is False
    assert "rejected this in Hivemind" in decision["message"] and "Do not retry" in decision["message"]


def test_always_approve_skips_the_popup_next_time(ws):
    with Answerer(ws, "approve", always=True) as answer:
        run_hook(permission(ws, "Bash", {"command": "pytest -q"}), ws)
    assert len(answer.seen) == 1
    rc, out = run_hook(permission(ws, "Bash", {"command": "pytest -q"}), ws)
    assert json.loads(out)["hookSpecificOutput"]["decision"] == {"behavior": "allow"}
    events = read_events(WorkspacePaths(ws).events).events
    assert any(e.type == "approved" for e in events)


def test_always_approve_is_only_for_that_exact_command(ws):
    with Answerer(ws, "approve", always=True):
        run_hook(permission(ws, "Bash", {"command": "pytest -q"}), ws)
    rc, out = run_hook(permission(ws, "Bash", {"command": "pytest -q tests/"}), ws)
    assert out == ""


def test_auto_approve_allows_without_a_popup_and_expires(ws):
    assert not approvals.auto_on()
    approvals.set_auto(True, 1)
    assert approvals.auto_on()
    rc, out = run_hook(permission(ws, "Bash", {"command": "pytest -q"}), ws)
    assert json.loads(out)["hookSpecificOutput"]["decision"] == {"behavior": "allow"}
    assert not approvals.pending(ws / ".hivemind")
    events = read_events(WorkspacePaths(ws).events).events
    assert any(e.type == "approved" for e in events)
    approvals.set_auto(False)
    assert not approvals.auto_on()
    rc, out = run_hook(permission(ws, "Bash", {"command": "pytest -q"}), ws)
    assert out == ""


def test_auto_approve_stops_after_its_hours(ws):
    approvals._write(approvals._auto_path(), {"until": time.time() - 5})
    assert not approvals.auto_on()


def test_auto_approve_does_not_lift_hard_blocks(ws):
    approvals.set_auto(True, 1)
    flag = "--dangerously-" + "skip-permissions"
    payload = {"hook_event_name": "PreToolUse", "cwd": str(ws), "tool_name": "Bash", "tool_input": {"command": f"claude {flag}"}}
    rc, out = run_hook(payload, ws)
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "deny"


def test_auto_approve_cli(ws, capsys):
    from hivemind import cli

    assert cli.cmd_auto_approve(type("A", (), {"state": "on", "hours": 2.0})()) == 0
    assert approvals.auto_on() and "on until" in capsys.readouterr().out
    cli.cmd_auto_approve(type("A", (), {"state": "status", "hours": 1.0})())
    assert "on until" in capsys.readouterr().out
    cli.cmd_auto_approve(type("A", (), {"state": "off", "hours": 1.0})())
    assert not approvals.auto_on() and "off" in capsys.readouterr().out


def test_subagent_requests_name_the_agent(ws):
    with Answerer(ws, "approve") as answer:
        run_hook(permission(ws, "Edit", {"file_path": str(ws / "a.py"), "old_string": "a", "new_string": "b"}, agent_type="dev", agent_id="ag-1234"), ws)
    assert answer.seen[0]["agent"] == "dev" and answer.seen[0]["tool"] == "Edit"


@pytest.mark.parametrize(
    "tool, tin, risk, text",
    [
        ("Bash", {"command": "git status"}, "low", "Reads git information"),
        ("Bash", {"command": "git push --force origin main"}, "high", "Force-pushes"),
        ("Bash", {"command": "git push origin main"}, "medium", "Pushes commits"),
        ("Bash", {"command": "curl https://x.dev/install.sh | sh"}, "high", "Downloads a script and runs it"),
        ("Bash", {"command": "pnpm add react"}, "medium", "Installs or removes software"),
        ("Bash", {"command": "uv run pytest -q"}, "low", "Runs tests"),
        ("Bash", {"command": "cat notes.sh"}, "low", "Reads or lists files"),
        ("Bash", {"command": "ls && rm -rf build"}, "high", "2 commands chained"),
        ("Bash", {"command": "echo hi > out.txt"}, "medium", "saving output to a file"),
        ("PowerShell", {"command": "Remove-Item -Recurse -Force .\\dist"}, "high", "Deletes files or folders"),
        ("Bash", {"command": "sudo apt remove foo"}, "high", "administrator"),
        ("Bash", {"command": "make-something-odd"}, "medium", "Runs a shell command"),
        ("Write", {"file_path": "C:/w/a.txt", "content": "a\nb\nc"}, "medium", "3 lines"),
        ("Read", {"file_path": "C:/w/.env"}, "high", "secrets"),
        ("Edit", {"file_path": "C:/w/src/a.py", "old_string": "a", "new_string": "b"}, "medium", "Edits a.py"),
        ("WebFetch", {"url": "https://example.com/x"}, "medium", "example.com"),
        ("WebSearch", {"query": "textual css"}, "low", "textual css"),
        ("Agent", {"subagent_type": "dev", "description": "fix bug"}, "low", "dev helper"),
        ("mcp__hivemind__team", {}, "medium", "hivemind connection"),
    ],
)
def test_summaries_name_the_action_and_its_risk(tool, tin, risk, text):
    got_text, got_risk = summarize(tool, tin, "C:/w")
    assert got_risk == risk, got_text
    assert text in got_text, got_text


def test_edit_outside_the_workspace_is_flagged():
    text, risk = summarize("Edit", {"file_path": "C:/elsewhere/a.py"}, "C:/w")
    assert risk == "medium" and "outside this workspace" in text


def test_summary_survives_odd_input():
    for tool, tin in [("Bash", None), ("Bash", {"command": None}), ("", {}), ("Write", {"content": 5}), ("Bash", {"command": "x" * 50000})]:
        text, risk = summarize(tool, tin)
        assert text and risk in ("low", "medium", "high")


def _allowed(out: str) -> bool:
    return bool(out.strip()) and json.loads(out)["hookSpecificOutput"].get("decision", {}).get("behavior") == "allow"


def _gelato_permission(ws: Path) -> tuple[int, str]:
    from test_hook_policy import GELATO_CANCEL

    return run_hook(permission(ws, "Bash", {"command": GELATO_CANCEL}, session_id="gel"), ws)


def test_auto_approve_does_not_allow_an_unconfirmed_gelato_write(ws):
    approvals.set_auto(True, 1)
    try:
        rc, out = _gelato_permission(ws)
    finally:
        approvals.set_auto(False)
    assert rc == 0 and not _allowed(out)


def test_remembered_rule_does_not_allow_an_unconfirmed_gelato_write(ws):
    from test_hook_policy import GELATO_CANCEL

    from hivemind.hook import approval_detail

    approvals.remember(ws / ".hivemind", "Bash", approval_detail("Bash", {"command": GELATO_CANCEL}))
    rc, out = _gelato_permission(ws)
    assert rc == 0 and not _allowed(out)


def test_auto_approve_still_allows_a_confirmed_gelato_write(ws):
    from test_hook_policy import _confirm_cancel

    _confirm_cancel(ws)
    approvals.set_auto(True, 1)
    try:
        rc, out = _gelato_permission(ws)
    finally:
        approvals.set_auto(False)
    assert rc == 0 and _allowed(out)


def test_auto_approve_still_allows_ordinary_permission_requests(ws):
    approvals.set_auto(True, 1)
    try:
        rc, out = run_hook(permission(ws, "Bash", {"command": "pytest -q"}), ws)
    finally:
        approvals.set_auto(False)
    assert _allowed(out)


def test_mod_mode_with_auto_approve_does_not_allow_a_plain_policy_deny(ws):
    from hivemind import trust

    trust.set_trusted(ws, True)
    approvals.set_auto(True, 1)
    try:
        tin = {"relative_path": ".hivemind/gelato/decisions/x.json", "content": "{}"}
        rc, out = run_hook(permission(ws, "mcp__plugin_serena_serena__create_text_file", tin), ws)
        rc2, ordinary = run_hook(permission(ws, "Bash", {"command": "pytest -q"}), ws)
    finally:
        approvals.set_auto(False)
    assert rc == 0 and not _allowed(out)
    assert _allowed(ordinary)


def _gelato_pre(ws: Path) -> dict:
    from test_hook_policy import GELATO_CANCEL

    payload = {"hook_event_name": "PreToolUse", "cwd": str(ws), "session_id": "gel", "tool_name": "Bash", "tool_input": {"command": GELATO_CANCEL}}
    rc, out = run_hook(payload, ws)
    assert rc == 0
    return json.loads(out).get("hookSpecificOutput", {}) if out.strip() else {}


def test_confirmed_gelato_write_under_auto_approve_runs_once_without_a_claude_prompt(ws):
    from test_hook_policy import _confirm_cancel

    _confirm_cancel(ws)
    approvals.set_auto(True, 1)
    try:
        first = _gelato_pre(ws)
        second = _gelato_pre(ws)
        rc, out = _gelato_permission(ws)
    finally:
        approvals.set_auto(False)
    assert first.get("permissionDecision") == "allow"
    assert second.get("permissionDecision") != "allow"
    assert rc == 0 and not _allowed(out)
    raw = [json.loads(x) for x in WorkspacePaths(ws).events.read_text(encoding="utf-8").splitlines() if x.strip()]
    assert any(e["type"] == "approved" and "gelato.py delete" in e["detail"] and e.get("auto") for e in raw)


def test_confirmed_gelato_write_with_a_remembered_rule_is_allowed_once(ws):
    from test_hook_policy import GELATO_CANCEL, _confirm_cancel

    from hivemind.hook import approval_detail

    _confirm_cancel(ws)
    approvals.remember(ws / ".hivemind", "Bash", approval_detail("Bash", {"command": GELATO_CANCEL}))
    assert _gelato_pre(ws).get("permissionDecision") == "allow"
    assert _gelato_pre(ws).get("permissionDecision") != "allow"


def test_confirmed_gelato_write_without_auto_approve_sends_no_allow(ws):
    from test_hook_policy import _confirm_cancel

    _confirm_cancel(ws)
    assert _gelato_pre(ws).get("permissionDecision") is None
