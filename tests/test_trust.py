from __future__ import annotations

import io
import json
import sys
import types

import pytest
from conftest import run_hook
from test_policy_control_lock import (
    API_SPELLINGS,
    APPROVE_OR_VARIABLE_CLI,
    BACKTICK,
    CD_CHAINS,
    CLI_SPELLINGS,
    ESCAPED_SPACE,
    MUST_ALLOW,
    MUST_ALLOW_PS,
    OBFUSCATED,
    TARGETS,
    absolute_obfuscated,
    file_alias,
    file_spellings,
    home_writes,
)

from hivemind import approvals, trust
from hivemind import hook as hook_mod
from hivemind.paths import WorkspacePaths, global_home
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


def control_targets() -> list[str]:
    home = global_home()
    return [str(home / "auto-approve.json"), str(trust.trusted_file()), str(home / "approvals" / "other-ws-1a2b3c4d" / "always.json")]


def test_trusted_agent_cannot_write_control_files(ws):
    trust.set_trusted(ws, True)
    before = trust.trusted_file().read_text(encoding="utf-8")
    for target in control_targets():
        for tool, tin in (("Write", {"file_path": target, "content": "{}"}), ("Edit", {"file_path": target, "old_string": "a", "new_string": "b"}),
                          ("Bash", {"command": f'echo x > "{target}"'}), ("PowerShell", {"command": f'Set-Content "{target}" x'})):
            assert pre(ws, tool, tin).get("permissionDecision") == "deny", (tool, target)
    assert trust.trusted_file().read_text(encoding="utf-8") == before
    assert not approvals.auto_on()


def test_trusted_agent_cannot_turn_on_auto_approve_or_trust(ws):
    trust.set_trusted(ws, True)
    for cmd in ("hm auto-approve on --hours 72", "hm trust on", "hivemind.exe trust on", "python -m hivemind auto-approve on",
                'python -c "from hivemind import approvals; approvals.set_auto(True, 72)"',
                'python -c "from hivemind import trust; trust.set_trusted(None, True)"'):
        out = pre(ws, "Bash", {"command": cmd})
        assert out.get("permissionDecision") == "deny", cmd
    assert not approvals.auto_on()


def test_trusted_agent_may_still_turn_things_off_and_use_other_locks(ws):
    trust.set_trusted(ws, True)
    for cmd in ("hm trust off", "hm auto-approve off", LOCKED_CMD, "echo x > other.json"):
        assert pre(ws, "Bash", {"command": cmd}).get("permissionDecision") != "deny", cmd


def test_touches_control_matrix():
    home = global_home()
    for tool, tin in (("Write", {"file_path": str(home / "auto-approve.json")}), ("NotebookEdit", {"notebook_path": str(home / "approvals" / "a" / "always.json")}),
                      ("Bash", {"command": "echo x > $HIVEMIND_HOME/auto-approve.json"}), ("Bash", {"command": "HM trust ON"}),
                      ("PowerShell", {"command": "Set-Content " + str(home / "approvals").upper() + "\\x.json x"})):
        assert trust.touches_control(tool, tin), (tool, tin)
    for tool, tin in (("Write", {"file_path": str(home.parent / "elsewhere.json")}), ("Bash", {"command": "hm trust off"}),
                      ("Bash", {"command": "hm auto-approve off"}), ("Bash", {"command": "echo x > settings.json"}),
                      ("Read", {"file_path": str(home / "auto-approve.json")})):
        assert not trust.touches_control(tool, tin), (tool, tin)


def test_policy_crash_still_denies_control_calls_when_trusted(ws, monkeypatch):
    def boom(self, data):
        raise RuntimeError("boom")

    def run(tool: str, tin: dict) -> str:
        out = io.StringIO()
        payload = {"hook_event_name": "PreToolUse", "cwd": str(ws), "tool_name": tool, "tool_input": tin}
        monkeypatch.setattr(sys, "stdin", types.SimpleNamespace(buffer=io.BytesIO(json.dumps(payload).encode("utf-8"))))
        monkeypatch.setattr(sys, "stdout", out)
        with pytest.raises(SystemExit) as done:
            hook_mod.main()
        assert done.value.code == 0
        return out.getvalue()

    trust.set_trusted(ws, True)
    monkeypatch.setattr("hivemind.policy.Policy.check", boom)
    denied = json.loads(run("Bash", {"command": "hm auto-approve on"}))["hookSpecificOutput"]
    assert denied["permissionDecision"] == "deny" and denied["permissionDecisionReason"] == trust.CONTROL_ONLY
    assert run("Bash", {"command": "echo x > other.json"}).strip() == ""


def denied(ws, tool: str, tin: dict) -> bool:
    return pre(ws, tool, tin).get("permissionDecision") == "deny"


def test_trusted_agent_cannot_write_control_files_by_windows_spellings(ws):
    trust.set_trusted(ws, True)
    for target in TARGETS:
        for fp in file_spellings(global_home(), target):
            assert denied(ws, "Write", {"file_path": fp, "content": "x"}), fp
    assert denied(ws, "Edit", {"file_path": str(global_home() / "auto-approve.json") + ".", "old_string": "a", "new_string": "b"})
    assert not approvals.auto_on()


def test_control_file_denied_without_mod_mode_too(ws):
    for fp in file_spellings(global_home(), "auto-approve.json"):
        assert denied(ws, "Write", {"file_path": fp, "content": "x"}), fp


def test_relative_control_file_path_uses_the_payload_cwd(ws):
    global_home().mkdir(parents=True, exist_ok=True)
    tin = {"file_path": "auto-approve.json", "content": "x"}
    assert trust.touches_control("Write", tin, str(global_home()))
    assert trust.touches_control("Write", {**tin, "cwd": str(global_home())})
    assert not trust.touches_control("Write", tin, str(ws))


def test_trusted_agent_cannot_obfuscate_shell_writes_to_control_files(ws):
    trust.set_trusted(ws, True)
    cases = OBFUSCATED + absolute_obfuscated(global_home())
    for tool, cmd in cases:
        assert denied(ws, tool, {"command": cmd}), cmd
    assert not approvals.auto_on()


def test_trusted_agent_cannot_reach_control_through_cli_or_api_spellings(ws):
    trust.set_trusted(ws, True)
    for cmd in CLI_SPELLINGS + API_SPELLINGS:
        assert denied(ws, "Bash", {"command": cmd}), cmd
    assert not approvals.auto_on()


def test_trusted_agent_cannot_use_backticks_or_variable_spellings(ws):
    trust.set_trusted(ws, True)
    for tool, tin in BACKTICK + APPROVE_OR_VARIABLE_CLI:
        assert denied(ws, tool, {"command": tin}), tin
    assert not approvals.auto_on()


def test_trusted_agent_cannot_write_inside_the_home_folder(ws):
    trust.set_trusted(ws, True)
    for tool, cmd in home_writes(global_home()):
        assert denied(ws, tool, {"command": cmd}), cmd


def test_home_shortcuts_in_file_paths_count_as_control_files(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    monkeypatch.delenv("HIVEMIND_HOME", raising=False)
    for fp in ("~/.hivemind/auto-approve.json", "$HOME/.hivemind/auto-approve.json", "%USERPROFILE%\\.hivemind\\auto-approve.json",
               "$env:USERPROFILE\\.hivemind\\trusted.json"):
        assert trust.touches_control("Write", {"file_path": fp}), fp


def test_trusted_agent_cannot_use_the_short_alias(ws):
    trust.set_trusted(ws, True)
    alias = file_alias(global_home())
    if not alias:
        pytest.skip("8.3 names are off on this volume")
    assert denied(ws, "Bash", {"command": f'echo x > "{global_home().as_posix()}/{alias}"'})
    assert denied(ws, "Write", {"file_path": str(global_home() / alias), "content": "x"})


def test_trusted_agent_cannot_reach_the_api_through_more_spellings(ws):
    trust.set_trusted(ws, True)
    for cmd in ('python -c "import hivemind.cli as c; c.main([\'auto-approve\', \'on\'])"', 'python -c "import hivemind"'):
        assert denied(ws, "Bash", {"command": cmd}), cmd


def test_trusted_agent_keeps_ordinary_commands(ws):
    trust.set_trusted(ws, True)
    for cmd in (*MUST_ALLOW, "hm trust off", "hm auto-approve off", "hm trust status"):
        assert not denied(ws, "Bash", {"command": cmd}), cmd
    for cmd in MUST_ALLOW_PS:
        assert not denied(ws, "PowerShell", {"command": cmd}), cmd


def test_trusted_agent_cannot_cd_into_the_home_or_hide_a_redirect_target(ws):
    trust.set_trusted(ws, True)
    for tool, cmd in CD_CHAINS + [("Bash", c) for c in ESCAPED_SPACE]:
        assert denied(ws, tool, {"command": cmd}), cmd


def test_control_command_matrix():
    for cmd in CLI_SPELLINGS + API_SPELLINGS + ["echo x > ~/.hivemind/auto-approve''.json", "echo x > $HIVEMIND_HOME/a"]:
        assert trust.control_command(cmd), cmd
    for path in ("\\\\srv\\share\\auto-approve.json", "//srv/share/x/approvals/y/always.json", "\\\\srv\\share\\trusted.json::$DATA"):
        assert trust.touches_control("Write", {"file_path": path}), path
    for cmd in MUST_ALLOW + ["hm trust off", "hm auto-approve off", "hm trust status", "hm task new 'x' --goal 'trust on'", "rm -rf ~/.hivemind-old"]:
        assert not trust.control_command(cmd), cmd


def test_policy_crash_denies_a_control_file_write_when_trusted(ws, monkeypatch):
    def boom(self, data):
        raise RuntimeError("boom")

    trust.set_trusted(ws, True)
    monkeypatch.setattr("hivemind.policy.Policy.check", boom)
    payload = {"hook_event_name": "PreToolUse", "cwd": str(ws), "tool_name": "Write", "tool_input": {"file_path": str(global_home() / "auto-approve.json") + "::$DATA"}}
    out = io.StringIO()
    monkeypatch.setattr(sys, "stdin", types.SimpleNamespace(buffer=io.BytesIO(json.dumps(payload).encode("utf-8"))))
    monkeypatch.setattr(sys, "stdout", out)
    with pytest.raises(SystemExit):
        hook_mod.main()
    assert json.loads(out.getvalue())["hookSpecificOutput"]["permissionDecisionReason"] == trust.CONTROL_ONLY


@pytest.mark.parametrize("tool", ["mcp__serena__create_text_file", "mcp__plugin_x_serena__create_text_file", "mcp__serena__replace_content"])
@pytest.mark.parametrize("key", ["relative_path", "file_path", "path"])
def test_mcp_writers_touch_mod_mode_and_control_files(tool, key):
    name = "trusted" + ".json"
    assert trust.touches_trust(tool, {key: f".hivemind/{name}"})
    assert trust.touches_control(tool, {key: f"{global_home()}/{name}"})
    assert trust.touches_control(tool, {key: ".hivemind/accounts.json"})
    assert not trust.touches_trust(tool, {key: "src/app.py"})
    assert not trust.touches_control(tool, {key: "src/app.py"})


def test_playwright_filename_touches_mod_mode_and_control_files():
    name = "trusted" + ".json"
    assert trust.touches_trust("mcp__playwright__browser_evaluate", {"filename": f".hivemind/{name}"})
    assert trust.touches_control("mcp__playwright__browser_take_screenshot", {"filename": f"{global_home()}/{name}"})
    assert not trust.touches_trust("mcp__playwright__browser_snapshot", {"filename": "shots/a.png"})


def test_mcp_path_keys_beyond_the_first_are_checked_for_control_files():
    name = "trusted" + ".json"
    assert trust.touches_trust("mcp__filesystem__move_file", {"source": "a.json", "destination": f".hivemind/{name}"})
    assert trust.touches_control("mcp__filesystem__write_many", {"paths": ["a.json", f"{global_home()}/{name}"]})


def test_control_files_match_by_name_under_a_hivemind_folder(tmp_path):
    for name in trust.CONTROL_FILES:
        assert trust.control_file(str(tmp_path / ".hivemind" / name))
    assert not trust.control_file(str(tmp_path / "src" / trust.CONTROL_FILES[0]))


def test_mcp_readers_and_pathless_tools_do_not_touch_control_files():
    name = "trusted" + ".json"
    assert not trust.touches_trust("mcp__serena__read_file", {"relative_path": f".hivemind/{name}"})
    assert not trust.touches_trust("mcp__serena__find_symbol", {"relative_path": f".hivemind/{name}"})
    assert not trust.touches_trust("mcp__context7__query-docs", {"query": name})
    assert not trust.touches_control("mcp__serena__read_file", {"relative_path": f"{global_home()}/{name}"})
