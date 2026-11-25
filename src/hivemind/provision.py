from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass, field
from pathlib import Path

from hivemind import paths, toolkit

IS_WINDOWS = os.name == "nt"
SERENA_ARGS = ["-p", "3.13", "--from", "git+https://github.com/oraios/serena", "serena", "start-mcp-server", "--context", "claude-code",
               "--agent-interface", "tools"]
NPX_SERVERS = {"context7": ["-y", "@upstash/context7-mcp"], "playwright": ["-y", "@playwright/mcp@0.0.86", "--isolated"]}


@dataclass
class ProvisionReport:
    changes: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    mcp_changed: bool = False


def mcp_path(root: Path) -> Path:
    return Path(root) / ".hivemind" / "mcp.json"


def mcp_config(root: Path) -> dict:
    enabled = toolkit.load_settings(root)["enabled"]
    servers: dict = {}
    uvx = paths.safe_which("uvx") if enabled["serena"] else None
    if uvx:
        servers["serena"] = {"type": "stdio", "command": uvx,
                             "args": [*SERENA_ARGS, "--project", str(root), "--open-web-dashboard", "False"]}
    npx = paths.safe_which("npx")
    for name, args in NPX_SERVERS.items():
        if npx and enabled[name]:
            servers[name] = ({"type": "stdio", "command": "cmd", "args": ["/c", "npx", *args]} if IS_WINDOWS
                             else {"type": "stdio", "command": npx, "args": args})
    return {"mcpServers": servers}


def mcp_text(root: Path) -> str:
    data = mcp_config(root)
    return json.dumps(data, indent=2, sort_keys=True) + "\n" if data["mcpServers"] else ""


def _write_mcp(root: Path, text: str) -> str:
    from hivemind import atomicio

    path = mcp_path(root)
    try:
        old = path.read_text(encoding="utf-8") if path.exists() else ""
    except OSError:
        old = None
    if old == text:
        return ""
    if not text:
        path.unlink()
        return "removed .hivemind/mcp.json (no MCP servers are on)"
    atomicio.write_text(path, text)
    return "wrote .hivemind/mcp.json (" + ", ".join(sorted(json.loads(text)["mcpServers"])) + ")"


def _beads(root: Path, report: ProvisionReport, enabled: dict) -> None:
    from hivemind import beads

    if not enabled["beads"] or (root / ".beads").exists() or not beads.bd_exe():
        return
    if not (root / ".git").exists():
        report.warnings.append("Beads was not set up here because this folder is not a git repository (bd init would create one).")
        return
    res = beads.init(root)
    if res.ok:
        report.changes.append("set up Beads in stealth mode (bd init --quiet --stealth)")
    else:
        report.warnings.append(f"bd init failed: {res.error}")


def _manager_section(root: Path) -> bool:
    from hivemind.gen.manager import write_manager_section
    from hivemind.store.files import load_team

    wp = paths.WorkspacePaths(root)
    if not wp.team.exists():
        return False
    return write_manager_section(wp, load_team(wp))


def _step(report: ProvisionReport, label: str, fn) -> None:
    try:
        fn()
    except Exception as exc:
        report.warnings.append(f"{label}: {exc}")


def ensure(root: Path) -> ProvisionReport:
    report = ProvisionReport()
    try:
        root = Path(root)
        settings = toolkit.load_settings(root)
        text = mcp_text(root)

        def mcp() -> None:
            change = _write_mcp(root, text)
            if change:
                report.changes.append(change)
                report.mcp_changed = True

        def exclude() -> None:
            from hivemind import gitexclude

            if gitexclude.ensure(root):
                report.changes.append("hid the tool folders from git in .git/info/exclude")

        def section() -> None:
            if _manager_section(root):
                report.changes.append("updated the Engineering tools part of CLAUDE.local.md")

        def allow() -> None:
            from hivemind.init import ensure_tool_settings

            if ensure_tool_settings(root):
                report.changes.append("allowed the tool commands in .claude/settings.local.json")

        def provisioned() -> None:
            path = mcp_path(root)
            current = path.read_text(encoding="utf-8") if path.exists() else ""
            digest = hashlib.sha1(current.encode("utf-8")).hexdigest() if current else ""
            fresh = toolkit.raw_settings(root)
            if (fresh.get("provisioned") or {}).get("mcp_hash") != digest:
                toolkit.save_settings(root, {**fresh, "provisioned": {"mcp_hash": digest, "at": toolkit.now_iso()}})

        _step(report, "MCP servers", mcp)
        _step(report, "Beads", lambda: _beads(root, report, settings["enabled"]))
        _step(report, "Git exclude", exclude)
        _step(report, "CLAUDE.local.md", section)
        _step(report, "Claude settings", allow)
        _step(report, "toolkit.json", provisioned)
    except Exception as exc:
        report.warnings.append(f"Provisioning failed: {exc}")
    return report
