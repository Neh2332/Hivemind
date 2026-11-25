from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from hivemind.gen.agents import generate
from hivemind.paths import WorkspacePaths, claude_home
from hivemind.registry import load_defaults, register
from hivemind.store.files import load_json, load_team, read_text, save_json, save_team, write_text
from hivemind.store.models import Team
from hivemind.templates import number_workers, template_agents

HOOK_COMMAND = "hivemind-hook"
HOOK_EVENTS = [
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "Notification",
    "PermissionRequest",
    "SubagentStart",
    "SubagentStop",
    "Stop",
    "StopFailure",
    "PreCompact",
    "SessionEnd",
]

_GIT_DENY = [
    "git push", "git merge", "git rebase", "git reset --hard", "git filter-branch", "git filter-repo",
    "git fetch", "git pull", "git checkout main", "git checkout master", "git switch main", "git switch master",
    "git remote add", "git remote set-url", "git update-ref",
]
_NET_DENY_BASH = ["curl", "curl.exe", "wget", "wget.exe", "ssh", "scp", "sftp", "certutil", "certutil.exe", "nc", "ncat", "telnet", "bitsadmin"]
_NET_DENY_PS = ["Invoke-WebRequest", "Invoke-RestMethod", "Start-BitsTransfer", "curl", "wget", "certutil", "ssh", "scp"]
_INSTALL_DENY = [
    "npm install", "npm i", "npm ci", "pnpm add", "pnpm install", "yarn add", "bun add", "npx", "pip install",
    "pip3 install", "python -m pip install", "uv add", "uv pip install", "poetry add", "cargo add", "cargo install",
    "go get", "gem install", "brew install", "winget install", "choco install", "scoop install",
]

LEGACY_RULES = (
    [f"Bash({c} *)" for c in _GIT_DENY]
    + [f"PowerShell({c} *)" for c in _GIT_DENY]
    + [f"Bash({c} *)" for c in _NET_DENY_BASH]
    + [f"PowerShell({c} *)" for c in _NET_DENY_PS]
    + [f"Bash({c} *)" for c in _INSTALL_DENY]
    + [f"PowerShell({c} *)" for c in _INSTALL_DENY]
    + [
        "Read(./.env)",
        "Read(./.env.*)",
        "Read(**/.env)",
        "Read(**/.env.*)",
        "Read(**/*.pem)",
        "Read(**/*.key)",
        "Read(**/*.p12)",
        "Read(**/*.pfx)",
        "Read(**/id_rsa*)",
        "Read(**/id_ed25519*)",
        "Read(**/.npmrc)",
        "Read(**/.netrc)",
        "Edit(./.claude/**)",
        "Edit(./CLAUDE.md)",
        "Edit(./.hivemind/team.yaml)",
        "Edit(./.hivemind/state.json)",
        "Edit(./.hivemind/policy.json)",
        "Edit(./.hivemind/security.jsonl)",
        "Edit(./.hivemind/events.jsonl)",
        "Edit(./.hivemind/refs/**)",
    ]
)

LEGACY_RULE_SET = set(LEGACY_RULES)
HOOK_TIMEOUTS = {"PreToolUse": 600, "PermissionRequest": 600}

ALLOW_RULES = [
    "Bash(hm task *)",
    "Bash(hm msg *)",
    "Bash(hm mem *)",
    "Bash(hivemind task *)",
    "Bash(hivemind msg *)",
    "Bash(hivemind mem *)",
    "PowerShell(hm task *)",
    "PowerShell(hm msg *)",
    "PowerShell(hm mem *)",
    "Bash(hm worker *)",
    "Bash(hivemind worker *)",
    "PowerShell(hm worker *)",
    "Edit(./.hivemind/tasks/**)",
    "Edit(./.hivemind/plans/**)",
    "Edit(./.hivemind/channels/**)",
    "Edit(./.hivemind/memory/**)",
    "Edit(./.hivemind/research/**)",
]
SERENA_READ_TOOLS = ("initial_instructions", "get_symbols_overview", "find_symbol", "find_referencing_symbols", "find_implementations",
                     "find_declaration", "get_diagnostics_for_file", "list_memories", "read_memory")
PLAYWRIGHT_READ_TOOLS = ("navigate", "navigate_back", "snapshot", "take_screenshot", "console_messages", "network_requests", "tabs",
                         "wait_for", "resize", "click", "hover", "type", "press_key", "select_option", "fill_form", "handle_dialog", "close")
TOOL_ALLOW_RULES = [*(f"mcp__serena__{t}" for t in SERENA_READ_TOOLS), "mcp__context7",
                    *(f"mcp__playwright__browser_{t}" for t in PLAYWRIGHT_READ_TOOLS), "Bash(bd *)", "PowerShell(bd *)"]
OLD_TOOL_RULES = ("mcp__serena", "mcp__playwright")
TOOL_ENV = {"MCP_TIMEOUT": "60000"}
ALLOW_RULES += TOOL_ALLOW_RULES

LEGACY_GITIGNORE_LINES = [
    ".hivemind/events.jsonl",
    ".hivemind/archive/",
    ".hivemind/index.db",
    ".hivemind/wt/",
    ".hivemind/refs/",
    ".hivemind/state.json",
    ".hivemind/runtime.json",
    ".hivemind/session.json",
    ".hivemind/taskstate.json",
    ".hivemind/security.jsonl",
    ".hivemind/hook-errors.log",
    ".hivemind/compactions/",
    ".hivemind/quarantine/",
    ".hivemind/policy.json",
    ".hivemind/ui-heartbeat",
    ".hivemind/approvals/",
    ".claude/settings.local.json",
]

MEMORY_FILES = {
    "vision.md": "# Vision\n\nWhat this workspace is for and what good looks like.\n",
    "conventions.md": "# Conventions\n\nCoding and writing conventions agents must follow (naming, structure, testing, style).\n",
    "decisions.md": "# Decisions\n\nOne entry per decision: date, decision, why, alternatives rejected. Old entries move to archive/ intact.\n",
    "codemap.md": "# Code map\n\nOne line per module: path, what it does, key files. Agents check this before searching and update it when they add or move modules.\n",
    "handoff.md": "# Handoff\n\nWritten by the manager at the end of each session: open tasks, decisions, next steps.\n",
}


@dataclass
class InitReport:
    root: Path
    changes: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    @property
    def changed(self) -> bool:
        return bool(self.changes)


def _effort_value(effort: str) -> str:
    return effort if effort in ("low", "medium", "high", "xhigh") else "high"


def _strip_ours(settings: dict, compact_pct: int, effort: str) -> int:
    removed = 0
    hooks = settings.get("hooks")
    if isinstance(hooks, dict):
        for event in list(hooks):
            entries = hooks.get(event)
            if not isinstance(entries, list):
                continue
            kept_entries = []
            for entry in entries:
                if not isinstance(entry, dict):
                    kept_entries.append(entry)
                    continue
                inner = entry.get("hooks", [])
                kept = [h for h in inner if not (isinstance(h, dict) and HOOK_COMMAND in str(h.get("command", "")))]
                removed += len(inner) - len(kept)
                if kept:
                    entry["hooks"] = kept
                    kept_entries.append(entry)
                elif not inner:
                    kept_entries.append(entry)
            if kept_entries:
                hooks[event] = kept_entries
            else:
                hooks.pop(event)
        if not hooks:
            settings.pop("hooks")
    perms = settings.get("permissions")
    if isinstance(perms, dict):
        for key in ("allow", "deny", "ask"):
            rules = perms.get(key)
            if isinstance(rules, list):
                drop = set(ALLOW_RULES) | LEGACY_RULE_SET | set(OLD_TOOL_RULES)
                kept = [r for r in rules if r not in drop]
                removed += len(rules) - len(kept)
                if kept:
                    perms[key] = kept
                else:
                    perms.pop(key)
        if not perms:
            settings.pop("permissions")
    env = settings.get("env")
    if isinstance(env, dict):
        for k, v in (("CLAUDE_AUTOCOMPACT_PCT_OVERRIDE", str(compact_pct)), ("PYTHONUTF8", "1"), *TOOL_ENV.items()):
            if env.get(k) == v:
                env.pop(k)
                removed += 1
        if not env:
            settings.pop("env")
    if settings.get("model") in ("opus", "sonnet"):
        settings.pop("model")
        removed += 1
    if settings.get("effortLevel") == _effort_value(effort):
        settings.pop("effortLevel")
        removed += 1
    return removed


def _move_shared_settings(paths: WorkspacePaths, report: InitReport, compact_pct: int, effort: str) -> None:
    shared = paths.claude_settings
    if not shared.exists():
        return
    settings = load_json(shared, {})
    if not isinstance(settings, dict):
        return
    raw = json.dumps(settings, sort_keys=True)
    if HOOK_COMMAND not in raw:
        return
    removed = _strip_ours(settings, compact_pct, effort)
    if not removed:
        return
    if settings:
        save_json(shared, settings)
        report.changes.append("moved Hivemind's hooks and settings from .claude/settings.json to .claude/settings.local.json")
    else:
        shared.unlink()
        report.changes.append("moved Hivemind's hooks and settings to .claude/settings.local.json (.claude/settings.json only had Hivemind's, so it was deleted)")


def _remove_legacy_lines(path: Path, lines: list[str]) -> str:
    if not path.exists():
        return ""
    text = read_text(path)
    if "# Hivemind" not in {ln.strip() for ln in text.splitlines()}:
        return ""
    drop = set(lines) | {"# Hivemind"}
    kept = [ln for ln in text.splitlines() if ln.strip() not in drop]
    rest = "\n".join(kept).strip()
    if not rest:
        path.unlink()
        return "deleted"
    write_text(path, rest + "\n")
    return "removed"


class SettingsUnreadable(ValueError):
    pass


def _read_settings(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        text = path.read_text(encoding="utf-8-sig")
    except OSError as exc:
        raise SettingsUnreadable(f"Could not read {path}: {exc}. Hivemind did not change it.") from None
    if not text.strip():
        return {}
    try:
        data = json.loads(text)
    except ValueError as exc:
        raise SettingsUnreadable(f"{path} is not valid JSON ({exc}). Fix or remove it, then try again. Hivemind did not change it.") from None
    if not isinstance(data, dict):
        raise SettingsUnreadable(f"{path} must hold a JSON object. Fix or remove it, then try again. Hivemind did not change it.")
    return data


def _merge_settings(paths: WorkspacePaths, report: InitReport, compact_pct: int, effort: str, model: str = "opus",
                    settings: dict | None = None) -> None:
    if settings is None:
        settings = _read_settings(paths.claude_settings_local)
    before = json.dumps(settings, sort_keys=True)
    hooks = settings.setdefault("hooks", {})
    for event in HOOK_EVENTS:
        entries = hooks.setdefault(event, [])
        timeout = HOOK_TIMEOUTS.get(event, 10)
        ours = [
            h for entry in entries if isinstance(entry, dict)
            for h in entry.get("hooks", []) if isinstance(h, dict) and HOOK_COMMAND in str(h.get("command", ""))
        ]
        if not ours:
            entries.append({"hooks": [{"type": "command", "command": HOOK_COMMAND, "timeout": timeout}]})
        for h in ours:
            if h.get("timeout") != timeout:
                h["timeout"] = timeout
    perms = settings.setdefault("permissions", {})
    removed = 0
    for key in ("deny", "ask"):
        rules = perms.get(key)
        if isinstance(rules, list):
            kept = [r for r in rules if r not in LEGACY_RULE_SET]
            removed += len(rules) - len(kept)
            if kept:
                perms[key] = kept
            else:
                perms.pop(key, None)
    if removed:
        report.changes.append(f"removed {removed} old Hivemind permission rule(s); Hivemind now asks you to Approve or Reject instead")
    allow = perms.setdefault("allow", [])
    allow[:] = [r for r in allow if r not in OLD_TOOL_RULES]
    for rule in ALLOW_RULES:
        if rule not in allow:
            allow.append(rule)
    env = settings.setdefault("env", {})
    env.setdefault("CLAUDE_AUTOCOMPACT_PCT_OVERRIDE", str(compact_pct))
    env.setdefault("PYTHONUTF8", "1")
    for k, v in TOOL_ENV.items():
        env.setdefault(k, v)
    settings.setdefault("model", model)
    settings.setdefault("effortLevel", _effort_value(effort))
    if json.dumps(settings, sort_keys=True) != before:
        save_json(paths.claude_settings_local, settings)
        report.changes.append("updated .claude/settings.local.json (hooks, effort, compaction)")


def ensure_tool_settings(root: Path) -> bool:
    paths = WorkspacePaths(root)
    settings = _read_settings(paths.claude_settings_local)
    before = json.dumps(settings, sort_keys=True)
    allow = settings.setdefault("permissions", {}).setdefault("allow", [])
    allow[:] = [r for r in allow if r not in OLD_TOOL_RULES]
    allow += [r for r in TOOL_ALLOW_RULES if r not in allow]
    env = settings.setdefault("env", {})
    for k, v in TOOL_ENV.items():
        env.setdefault(k, v)
    if json.dumps(settings, sort_keys=True) == before:
        return False
    save_json(paths.claude_settings_local, settings)
    return True


def claude_mem_installed() -> bool:
    home = claude_home()
    for rel in ("plugins/installed_plugins.json", "plugins/known_marketplaces.json", "settings.json"):
        p = home / rel
        try:
            if p.exists() and "claude-mem" in read_text(p):
                return True
        except OSError:
            continue
    return (Path.home() / ".claude-mem").exists()


def init_workspace(
    root: Path,
    template: str = "blank",
    name: str | None = None,
    icon: str | None = None,
    color: str | None = None,
    register_ws: bool = True,
) -> InitReport:
    root = root.resolve()
    root.mkdir(parents=True, exist_ok=True)
    paths = WorkspacePaths(root)
    settings = _read_settings(paths.claude_settings_local)
    report = InitReport(root)
    defaults = load_defaults()
    for d in (paths.hm, paths.tasks, paths.plans, paths.channels, paths.memory, paths.memory_log, paths.memory_archive,
              paths.research, paths.refs, paths.compactions, paths.worktrees, paths.archive, paths.agents_dir):
        if not d.exists():
            d.mkdir(parents=True, exist_ok=True)
            report.changes.append(f"created {d.relative_to(root).as_posix()}/")
    for fname, content in MEMORY_FILES.items():
        p = paths.memory / fname
        if not p.exists():
            write_text(p, content)
            report.changes.append(f"created .hivemind/memory/{fname}")
    first = not paths.team.exists()
    if first:
        team = Team(memory=defaults.memory, sound=defaults.sound, agents=template_agents(template))
        team.effort = {"chat": defaults.effort, "work": defaults.effort, "deep": defaults.effort}
        save_team(paths, team)
        report.changes.append(f"created .hivemind/team.yaml (template: {template})")
    team = load_team(paths)
    renamed = number_workers(team.agents)
    if renamed:
        save_team(paths, team)
        report.changes.append("renamed agents to numbered workers: " + ", ".join(renamed))
    if not paths.state.exists():
        save_json(paths.state, {"paused": False, "stopped": False, "agents": {}, "blocked_tasks": {}})
    for legacy, lines in ((".gitignore", LEGACY_GITIGNORE_LINES), (".gitattributes", ["* text=auto eol=lf"])):
        outcome = _remove_legacy_lines(root / legacy, lines)
        if outcome:
            report.changes.append(f"{outcome} Hivemind's lines in {legacy} (Hivemind now hides its files locally instead)")
    _merge_settings(paths, report, defaults.compact_pct, team.manager.effort, team.manager.model, settings=settings)
    _move_shared_settings(paths, report, defaults.compact_pct, team.manager.effort)
    before_md = read_text(paths.claude_local_md) if paths.claude_local_md.exists() else None
    gen = generate(paths, team, force=first)
    if gen.modified:
        report.warnings.append(
            "Generated agent files were edited by hand and were NOT overwritten: " + ", ".join(gen.modified)
            + ". Run `hm agents regen --force` to overwrite them."
        )
    if gen.written or gen.removed:
        report.changes.append(f"generated {len(gen.written)} agent file(s), removed {len(gen.removed)}")
    after_md = read_text(paths.claude_local_md) if paths.claude_local_md.exists() else None
    if before_md != after_md:
        report.changes.append("wrote the Hivemind manager section in CLAUDE.local.md")
    from hivemind.gen.manager import remove_shared_section

    moved = remove_shared_section(paths)
    if moved:
        report.changes.append("moved the Hivemind manager section out of CLAUDE.md" + (" (it was the only thing in it, so CLAUDE.md was deleted)" if moved == "deleted" else ""))
    from hivemind import gitexclude

    if gitexclude.ensure(root):
        report.changes.append("hid Hivemind's files from git in .git/info/exclude (local only, never committed)")
    if team.memory == "native" and claude_mem_installed():
        report.warnings.append(
            "claude-mem is installed. In native memory mode it still runs and uses separately metered background "
            "usage (Agent SDK) while enabled. To disable it for this project only: "
            "`claude plugin disable claude-mem --scope local` (run in this folder)."
        )
    cm = Path.home() / ".claude-mem"
    try:
        cm.resolve().relative_to(root)
        report.warnings.append("~/.claude-mem is inside this repository. Move the workspace so memory data is not committed.")
    except ValueError:
        pass
    from hivemind.gitexclude import enclosing_repo

    outer = enclosing_repo(root)
    if outer:
        report.warnings.append(
            f"This folder is inside another git repository ({outer}). Claude and git commands run here act on that repository. "
            "Hivemind's Git tab ignores it; give this workspace its own repository (Git tab > Initialize) or move it out."
        )
    if register_ws:
        from hivemind.registry import find_entry, update

        existing = find_entry(root)
        if existing is None:
            register(root, name=name, template=template, icon=icon, color=color)
            report.changes.append("registered the workspace in ~/.hivemind/workspaces.yaml")
        else:
            changes = {}
            if existing.archived:
                changes["archived"] = False
            if name and name.strip() and name.strip() != existing.name:
                changes["name"] = name.strip()
            if icon and icon != existing.icon:
                changes["icon"] = icon
            if color and color != existing.color:
                changes["color"] = color
            if changes:
                update(existing.slug, **changes)
                report.changes.append("restored the workspace in the Lobby" if "archived" in changes else "updated the workspace's name, icon or color")
    return report


def set_manager_model(root: Path, model: str) -> None:
    if model not in ("opus", "sonnet"):
        raise ValueError("the manager runs on opus or sonnet")
    paths = WorkspacePaths(root)
    settings = _read_settings(paths.claude_settings_local)
    team = load_team(paths)
    team.manager.model = model
    save_team(paths, team)
    settings["model"] = model
    save_json(paths.claude_settings_local, settings)
    generate(paths, team, force=False)
