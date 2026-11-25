from __future__ import annotations

import json
import subprocess

import pytest

from hivemind import paths, provision, toolkit
from hivemind.init import TOOL_ALLOW_RULES


@pytest.fixture
def tools(monkeypatch):
    real = paths.safe_which
    found = {"uvx": "C:/tools/uvx.exe", "npx": "C:/tools/npx.cmd"}
    monkeypatch.setattr(paths, "safe_which", lambda n: found.get(n) if n in ("uvx", "npx") else real(n))
    return found


def mcp(root) -> dict:
    return json.loads((root / ".hivemind" / "mcp.json").read_text(encoding="utf-8"))


def test_mcp_json_on_windows(ws, tools, monkeypatch):
    monkeypatch.setattr(provision, "IS_WINDOWS", True)
    report = provision.ensure(ws)
    assert report.mcp_changed and report.warnings == []
    assert mcp(ws) == {"mcpServers": {
        "serena": {"type": "stdio", "command": "C:/tools/uvx.exe",
                   "args": ["-p", "3.13", "--from", "git+https://github.com/oraios/serena", "serena", "start-mcp-server", "--context",
                            "claude-code", "--agent-interface", "tools", "--project", str(ws), "--open-web-dashboard", "False"]},
        "context7": {"type": "stdio", "command": "cmd", "args": ["/c", "npx", "-y", "@upstash/context7-mcp"]},
        "playwright": {"type": "stdio", "command": "cmd", "args": ["/c", "npx", "-y", "@playwright/mcp@0.0.86", "--isolated"]},
    }}
    text = (ws / ".hivemind" / "mcp.json").read_text(encoding="utf-8")
    assert text == json.dumps(mcp(ws), indent=2, sort_keys=True) + "\n"


def test_mcp_json_on_posix(ws, tools, monkeypatch):
    monkeypatch.setattr(provision, "IS_WINDOWS", False)
    provision.ensure(ws)
    servers = mcp(ws)["mcpServers"]
    assert servers["context7"] == {"type": "stdio", "command": "C:/tools/npx.cmd", "args": ["-y", "@upstash/context7-mcp"]}
    assert servers["playwright"] == {"type": "stdio", "command": "C:/tools/npx.cmd", "args": ["-y", "@playwright/mcp@0.0.86", "--isolated"]}


def test_only_enabled_servers_with_a_runner(ws, tools, monkeypatch):
    tools["uvx"] = None
    provision.ensure(ws)
    assert set(mcp(ws)["mcpServers"]) == {"context7", "playwright"}
    toolkit.set_enabled(ws, "context7", False)
    assert set(mcp(ws)["mcpServers"]) == {"context7", "playwright"}
    report = provision.ensure(ws)
    assert report.mcp_changed and set(mcp(ws)["mcpServers"]) == {"playwright"}
    toolkit.set_enabled(ws, "playwright", False)
    report = provision.ensure(ws)
    assert report.mcp_changed and not (ws / ".hivemind" / "mcp.json").exists()
    assert any("removed .hivemind/mcp.json" in c for c in report.changes)
    assert not provision.ensure(ws).mcp_changed


def test_ensure_twice_changes_nothing(ws, tools):
    first = provision.ensure(ws)
    assert first.changes
    files = [ws / ".hivemind" / "mcp.json", ws / ".hivemind" / "toolkit.json", ws / "CLAUDE.local.md", ws / ".claude" / "settings.local.json",
             ws / ".git" / "info" / "exclude"]
    before = {p: p.stat().st_mtime_ns for p in files}
    second = provision.ensure(ws)
    assert second.changes == [] and second.warnings == [] and not second.mcp_changed
    assert {p: p.stat().st_mtime_ns for p in files} == before


def test_shared_files_stay_byte_identical(ws, tools):
    shared = {
        ws / "CLAUDE.md": b"# Mine\r\nKeep me.\n",
        ws / ".mcp.json": b'{"mcpServers": {"mine": {"command": "x"}}}',
        ws / ".claude" / "settings.json": b'{"permissions": {"allow": ["Bash(npm test)"]}}',
    }
    for p, data in shared.items():
        p.write_bytes(data)
    provision.ensure(ws)
    for p, data in shared.items():
        assert p.read_bytes() == data, p
    assert not (ws / ".gitignore").exists() and not (ws / ".gitattributes").exists()


def test_settings_get_tool_rules_and_timeout(ws, tools):
    provision.ensure(ws)
    data = json.loads((ws / ".claude" / "settings.local.json").read_text(encoding="utf-8"))
    assert set(TOOL_ALLOW_RULES) <= set(data["permissions"]["allow"])
    assert data["env"]["MCP_TIMEOUT"] == "60000"


def test_beads_initialized_and_git_stays_clean(ws, tools):
    report = provision.ensure(ws)
    assert (ws / ".beads").is_dir()
    assert any("bd init" in c for c in report.changes)
    (ws / ".serena").mkdir()
    (ws / ".serena" / "cache.txt").write_text("x", encoding="utf-8")
    (ws / "_bmad").mkdir()
    (ws / "_bmad" / "core.md").write_text("x", encoding="utf-8")
    (ws / "_bmad-output").mkdir()
    (ws / "_bmad-output" / "prd.md").write_text("x", encoding="utf-8")
    skill = ws / ".claude" / "skills" / "bmad-prd"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("x", encoding="utf-8")
    (ws / ".beads" / "db.txt").write_text("x", encoding="utf-8")
    status = subprocess.run(["git", "-C", str(ws), "status", "--porcelain", "--untracked-files=all"], capture_output=True, text=True,
                            check=True).stdout
    assert status == ""


def test_beads_skipped_when_off_or_not_git(tmp_path, tools):
    from hivemind.init import init_workspace

    plain = tmp_path / "plain"
    init_workspace(plain)
    report = provision.ensure(plain)
    assert not (plain / ".beads").exists() and not (plain / ".git").exists()
    assert any("not a git repository" in w for w in report.warnings)


def test_beads_off_is_not_initialized(ws, tools):
    toolkit.set_enabled(ws, "beads", False)
    provision.ensure(ws)
    assert not (ws / ".beads").exists()


def test_manager_section_gets_tools_part(ws, tools):
    provision.ensure(ws)
    text = (ws / "CLAUDE.local.md").read_text(encoding="utf-8")
    assert "### Engineering tools" in text and "Serena" in text and "Beads (`bd`)" in text


def test_provisioned_stamp_only_on_change(ws, tools):
    provision.ensure(ws)
    first = toolkit.load_settings(ws)["provisioned"]
    assert first["mcp_hash"] and toolkit.provisioned_at(ws) is not None
    provision.ensure(ws)
    assert toolkit.load_settings(ws)["provisioned"] == first
    toolkit.set_enabled(ws, "serena", False)
    provision.ensure(ws)
    assert toolkit.load_settings(ws)["provisioned"]["mcp_hash"] != first["mcp_hash"]


def test_provision_saves_raw_settings_plus_provisioned(ws, tools):
    path = ws / ".hivemind" / "toolkit.json"
    path.unlink(missing_ok=True)
    provision.ensure(ws)
    data = json.loads(path.read_text(encoding="utf-8"))
    assert set(data) == {"provisioned"} and data["provisioned"]["mcp_hash"]
    path.write_text(json.dumps({"enabled": {"gelato": False}, "extra": 1}), encoding="utf-8")
    provision.ensure(ws)
    data = json.loads(path.read_text(encoding="utf-8"))
    assert set(data) == {"enabled", "extra", "provisioned"} and data["enabled"] == {"gelato": False}
    assert toolkit.load_settings(ws)["enabled"]["gelato"] is True


def test_switch_changed_during_ensure_survives(ws, tools, monkeypatch):
    real = provision._manager_section

    def toggle(root):
        toolkit.set_enabled(root, "beads", False)
        return real(root)

    monkeypatch.setattr(provision, "_manager_section", toggle)
    report = provision.ensure(ws)
    assert report.warnings == []
    settings = toolkit.load_settings(ws)
    assert settings["enabled"]["beads"] is False and settings["provisioned"]["mcp_hash"]


def test_ensure_never_raises(ws, tools, monkeypatch):
    (ws / ".claude" / "settings.local.json").write_text("{broken", encoding="utf-8")

    def boom(root):
        raise RuntimeError("boom")

    monkeypatch.setattr(provision, "_manager_section", boom)
    report = provision.ensure(ws)
    assert any("Claude settings" in w for w in report.warnings)
    assert any("boom" in w for w in report.warnings)
    assert (ws / ".hivemind" / "mcp.json").exists()
    monkeypatch.setattr(toolkit, "load_settings", boom)
    assert "boom" in provision.ensure(ws).warnings[0]
