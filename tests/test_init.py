from __future__ import annotations

import json
import re

import pytest
from conftest import git

from hivemind.init import HOOK_EVENTS, LEGACY_RULES, init_workspace
from hivemind.paths import WorkspacePaths
from hivemind.registry import load_registry


def test_init_creates_layout(ws):
    p = WorkspacePaths(ws)
    for d in (p.plans, p.memory_archive, p.memory_log, p.channels, p.tasks, p.research, p.refs):
        assert d.is_dir()
    assert (p.memory / "codemap.md").exists() and (p.memory / "handoff.md").exists()
    assert not (ws / ".gitignore").exists() and not (ws / ".gitattributes").exists()
    assert not (ws / "CLAUDE.md").exists() and not (ws / ".claude" / "settings.json").exists()
    assert (ws / "CLAUDE.local.md").exists() and (ws / ".claude" / "settings.local.json").exists()
    exclude = (ws / ".git" / "info" / "exclude").read_text(encoding="utf-8")
    assert "/.hivemind/" in exclude and "/CLAUDE.local.md" in exclude and "/.claude/agents/dev.md" in exclude
    assert git_status(ws) == ""
    assert [e.path for e in load_registry()] == [str(ws.resolve())]


def test_ws_fixture_equals_a_real_init(ws, git_isolated, tmp_path):
    fresh = tmp_path / "fresh"
    fresh.mkdir()
    git(fresh, "init", "-q", "-b", "main")
    (fresh / "README.md").write_text("hello\n", encoding="utf-8")
    init_workspace(fresh, template="software", register_ws=False)

    def snapshot(root):
        out = {}
        for path in sorted(root.rglob("*")):
            rel = path.relative_to(root)
            if ".git" in rel.parts or not path.is_file():
                continue
            text = path.read_bytes().decode("utf-8", errors="replace")
            for form in (str(root.resolve()).replace("\\", "\\\\"), str(root.resolve()), root.resolve().as_posix()):
                text = text.replace(form, "<root>")
            if rel.as_posix() == ".hivemind/policy.json":
                data = json.loads(text)
                data.pop("other_workspaces")
                text = json.dumps(data)
            out[rel.as_posix()] = re.sub(r"hash:[0-9a-f]{12}", "hash:X", text)
        return out

    assert snapshot(ws) == snapshot(fresh)


def test_init_twice_is_noop(ws):
    report = init_workspace(ws, template="software")
    assert report.changes == []


def git_status(root) -> str:
    import subprocess

    return subprocess.run(["git", "-C", str(root), "status", "--porcelain", "--untracked-files=all"], capture_output=True, text=True, check=True).stdout


def test_hooks_and_deny_rules_merged_without_clobbering(repo):
    settings = repo / ".claude" / "settings.local.json"
    settings.parent.mkdir(parents=True)
    existing = {
        "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "other-tool"}]}]},
        "permissions": {"deny": ["Bash(rm -rf *)"]},
        "enabledPlugins": {"claude-mem@thedotmack": True},
    }
    settings.write_text(json.dumps(existing), encoding="utf-8")
    init_workspace(repo)
    data = json.loads(settings.read_text(encoding="utf-8"))
    stop_cmds = [h["command"] for e in data["hooks"]["Stop"] for h in e["hooks"]]
    assert "other-tool" in stop_cmds and "hivemind-hook" in stop_cmds
    assert "StopFailure" in HOOK_EVENTS
    for ev in HOOK_EVENTS:
        assert any("hivemind-hook" in h["command"] for e in data["hooks"][ev] for h in e["hooks"])
    assert data["permissions"]["deny"] == ["Bash(rm -rf *)"]
    assert "ask" not in data["permissions"]
    pre = [h for e in data["hooks"]["PreToolUse"] for h in e["hooks"] if h["command"] == "hivemind-hook"]
    assert pre[0]["timeout"] == 600
    perm = [h for e in data["hooks"]["PermissionRequest"] for h in e["hooks"] if h["command"] == "hivemind-hook"]
    assert perm[0]["timeout"] == 600
    assert data["enabledPlugins"] == {"claude-mem@thedotmack": True}
    assert data["effortLevel"] == "high"
    assert data["env"]["CLAUDE_CODE_AUTO_COMPACT_WINDOW"] == "300000"
    assert "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE" not in data["env"]
    init_workspace(repo)
    again = json.loads(settings.read_text(encoding="utf-8"))
    assert again == data


def test_old_compact_percent_becomes_the_300k_window(repo):
    settings = repo / ".claude" / "settings.local.json"
    settings.parent.mkdir(parents=True)
    settings.write_text(json.dumps({"env": {"CLAUDE_AUTOCOMPACT_PCT_OVERRIDE": "30", "MY_VAR": "x"}}), encoding="utf-8")
    init_workspace(repo)
    env = json.loads(settings.read_text(encoding="utf-8"))["env"]
    assert env["CLAUDE_CODE_AUTO_COMPACT_WINDOW"] == "300000" and env["MY_VAR"] == "x"
    assert "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE" not in env


def test_old_hivemind_rules_are_removed(repo):
    settings = repo / ".claude" / "settings.local.json"
    settings.parent.mkdir(parents=True)
    old = {"deny": ["Bash(git push *)", "Bash(curl *)", "Bash(rm -rf *)"], "ask": ["PowerShell(Invoke-WebRequest *)", "Bash(my-own *)"]}
    settings.write_text(json.dumps({"permissions": old}), encoding="utf-8")
    report = init_workspace(repo)
    data = json.loads(settings.read_text(encoding="utf-8"))
    assert data["permissions"]["deny"] == ["Bash(rm -rf *)"]
    assert data["permissions"]["ask"] == ["Bash(my-own *)"]
    assert any("old Hivemind permission rule" in c for c in report.changes)


def test_old_shared_files_are_moved_to_local(repo):
    import subprocess

    (repo / ".claude").mkdir()
    shared = {
        "hooks": {
            "PreToolUse": [{"hooks": [{"type": "command", "command": "hivemind-hook", "timeout": 600}]}],
            "Stop": [{"hooks": [{"type": "command", "command": "hivemind-hook"}, {"type": "command", "command": "other-tool"}]}],
        },
        "permissions": {"allow": ["Bash(hm task *)", "Bash(npm test)"], "deny": ["Bash(git push *)"]},
        "env": {"CLAUDE_AUTOCOMPACT_PCT_OVERRIDE": "30", "PYTHONUTF8": "1", "MY_VAR": "x"},
        "model": "opus",
        "effortLevel": "high",
    }
    (repo / ".claude" / "settings.json").write_text(json.dumps(shared), encoding="utf-8")
    (repo / "CLAUDE.md").write_text("# My project\n\nKeep this.\n\n<!-- hivemind:manager:start (GENERATED) -->\nold\n<!-- hivemind:manager:end -->\n", encoding="utf-8")
    (repo / ".gitignore").write_text("node_modules/\n# Hivemind\n.hivemind/events.jsonl\n.hivemind/wt/\n", encoding="utf-8")
    (repo / ".gitattributes").write_text("# Hivemind\n* text=auto eol=lf\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "project files"], check=True)
    report = init_workspace(repo)
    data = json.loads((repo / ".claude" / "settings.json").read_text(encoding="utf-8"))
    assert data == {"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "other-tool"}]}]},
                    "permissions": {"allow": ["Bash(npm test)"]}, "env": {"MY_VAR": "x"}}
    local = json.loads((repo / ".claude" / "settings.local.json").read_text(encoding="utf-8"))
    assert "hivemind-hook" in json.dumps(local["hooks"])
    assert (repo / "CLAUDE.md").read_text(encoding="utf-8") == "# My project\n\nKeep this.\n"
    assert "## Hivemind manager" in (repo / "CLAUDE.local.md").read_text(encoding="utf-8")
    assert (repo / ".gitignore").read_text(encoding="utf-8") == "node_modules/\n"
    assert not (repo / ".gitattributes").exists()
    assert any("settings.local.json" in c for c in report.changes)
    changed = sorted(line[3:] for line in git_status(repo).splitlines())
    assert changed == [".claude/settings.json", ".gitattributes", ".gitignore", "CLAUDE.md"]
    assert init_workspace(repo).changes == []


def test_files_hidden_after_git_init_from_the_git_tab(tmp_path):
    from hivemind import gitclient

    folder = tmp_path / "later"
    init_workspace(folder)
    assert not (folder / ".git").exists()
    assert gitclient.init(folder).ok
    assert gitclient.status(folder).changes == []


def test_init_does_not_create_git_repo(tmp_path):
    folder = tmp_path / "plain"
    init_workspace(folder)
    assert not (folder / ".git").exists()


def test_legacy_rule_list_covers_old_installs():
    joined = " ".join(LEGACY_RULES)
    for needle in ("PowerShell(Invoke-WebRequest *)", "PowerShell(Invoke-RestMethod *)", "Bash(curl *)", "Bash(wget *)",
                   "Bash(git push *)", "PowerShell(git push *)", "Read(**/.env)", "Edit(./CLAUDE.md)", "Edit(./.hivemind/team.yaml)"):
        assert needle in joined


def test_tool_rules_and_mcp_timeout_in_local_settings(ws):
    from hivemind.init import TOOL_ALLOW_RULES

    data = json.loads((ws / ".claude" / "settings.local.json").read_text(encoding="utf-8"))
    assert set(TOOL_ALLOW_RULES) <= set(data["permissions"]["allow"])
    assert data["env"]["MCP_TIMEOUT"] == "60000"


def test_tool_rules_name_serena_and_playwright_tools_one_by_one():
    from hivemind.init import TOOL_ALLOW_RULES
    from hivemind.policy import EXEC_MCP_TOOLS

    assert "mcp__serena" not in TOOL_ALLOW_RULES and "mcp__playwright" not in TOOL_ALLOW_RULES
    mcp = [r for r in TOOL_ALLOW_RULES if r.startswith(("mcp__serena", "mcp__playwright"))]
    assert "mcp__serena__find_symbol" in mcp and "mcp__playwright__browser_navigate" in mcp
    assert all(r.count("__") == 2 and r.rsplit("__", 1)[1] not in EXEC_MCP_TOOLS for r in mcp)
    assert not {"mcp__playwright__browser_evaluate", "mcp__playwright__browser_file_upload", "mcp__serena__replace_symbol_body"} & set(mcp)


def test_init_replaces_old_serena_and_playwright_prefix_rules(ws):
    from hivemind.init import TOOL_ALLOW_RULES

    settings = ws / ".claude" / "settings.local.json"
    data = json.loads(settings.read_text(encoding="utf-8"))
    data["permissions"]["allow"] += ["mcp__serena", "mcp__playwright", "Bash(npm test)"]
    settings.write_text(json.dumps(data), encoding="utf-8")
    init_workspace(ws)
    allow = json.loads(settings.read_text(encoding="utf-8"))["permissions"]["allow"]
    assert "mcp__serena" not in allow and "mcp__playwright" not in allow and "Bash(npm test)" in allow
    assert set(TOOL_ALLOW_RULES) <= set(allow)


def test_ensure_tool_settings_adds_only_tool_rules(tmp_path):
    from hivemind.init import TOOL_ALLOW_RULES, SettingsUnreadable, ensure_tool_settings

    settings = tmp_path / ".claude" / "settings.local.json"
    settings.parent.mkdir(parents=True)
    settings.write_text(json.dumps({"permissions": {"allow": ["Bash(npm test)", "mcp__serena"]}, "env": {"MCP_TIMEOUT": "90000"}}), encoding="utf-8")
    assert ensure_tool_settings(tmp_path)
    data = json.loads(settings.read_text(encoding="utf-8"))
    assert data["permissions"]["allow"] == ["Bash(npm test)", *TOOL_ALLOW_RULES]
    assert data["env"] == {"MCP_TIMEOUT": "90000"} and "hooks" not in data
    assert not ensure_tool_settings(tmp_path)
    settings.write_text(json.dumps({"permissions": {"allow": ["mcp__playwright", "Bash(npm test)", "mcp__serena", "mcp__serena__find_symbol"]}}),
                        encoding="utf-8")
    assert ensure_tool_settings(tmp_path)
    allow = json.loads(settings.read_text(encoding="utf-8"))["permissions"]["allow"]
    assert "mcp__serena" not in allow and "mcp__playwright" not in allow
    assert allow[:2] == ["Bash(npm test)", "mcp__serena__find_symbol"] and set(TOOL_ALLOW_RULES) <= set(allow)
    settings.write_text("{bad", encoding="utf-8")
    with pytest.raises(SettingsUnreadable):
        ensure_tool_settings(tmp_path)
    assert settings.read_text(encoding="utf-8") == "{bad"


def test_tool_settings_moved_out_of_shared_settings(repo):
    import subprocess

    (repo / ".claude").mkdir()
    shared = {"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "hivemind-hook"}]}]},
              "permissions": {"allow": ["mcp__serena", "Bash(bd *)", "Bash(npm test)"]}, "env": {"MCP_TIMEOUT": "60000", "MINE": "1"}}
    (repo / ".claude" / "settings.json").write_text(json.dumps(shared), encoding="utf-8")
    subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "settings"], check=True)
    init_workspace(repo)
    data = json.loads((repo / ".claude" / "settings.json").read_text(encoding="utf-8"))
    assert data == {"permissions": {"allow": ["Bash(npm test)"]}, "env": {"MINE": "1"}}


def test_exclude_hides_tool_folders(ws):
    exclude = (ws / ".git" / "info" / "exclude").read_text(encoding="utf-8")
    for pattern in ("/.serena/", "/.beads/", "/_bmad/", "/_bmad-output/", "/.claude/skills/bmad-*/"):
        assert pattern in exclude
