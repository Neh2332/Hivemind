from __future__ import annotations

import json
import os
import re
from pathlib import Path

MAX_BYTES = 16 * 1024
MAX_ENTRIES = 500
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$")

PLUGINS_FILE_MAX_BYTES = 256 * 1024


def _b(name: str, description: str, opens: str, *aliases: str) -> dict:
    return {"name": name, "description": description, "hint": "", "source": "built-in", "aliases": list(aliases), "opens": opens}


BUILTIN = (
    _b("add-dir", "Add a working directory for file access", "dialog"),
    _b("advisor", "Enable or disable the advisor tool", "output"),
    _b("agents", "Print a reminder about managing subagents", "output"),
    _b("artifacts", "List your artifacts and attach, open or copy one", "output"),
    _b("auto-mode-setup", "Draft autoMode.environment entries from your project", "output"),
    _b("autocompact", "Set the auto-compact window", "output"),
    _b("autofix-pr", "Watch the branch's PR in a cloud session and push CI fixes", "output"),
    _b("background", "Detach this session to run as a background agent", "output", "bg"),
    _b("branch", "Branch the conversation at this point", "output"),
    _b("btw", "Ask a side question without adding it to the conversation", "dialog"),
    _b("bug", "Report a bug or share your conversation", "output", "share"),
    _b("cd", "Move this session to a new working directory", "output"),
    _b("chrome", "Configure Claude in Chrome settings", "dialog"),
    _b("clear", "Start a new conversation with empty context", "output", "reset", "new"),
    _b("code-review", "Review the current diff, a PR, a branch or a path", "turn", "review"),
    _b("color", "Set the prompt bar color for this session", "dialog"),
    _b("compact", "Summarize the conversation to free context", "output"),
    _b("config", "Open the settings", "dialog", "settings"),
    _b("context", "Show how much context is used", "output"),
    _b("copy", "Copy the last assistant response", "dialog"),
    _b("desktop", "Continue this session in the Claude Code Desktop app", "output", "app"),
    _b("diff", "Review the changes in your working tree", "dialog"),
    _b("doctor", "Check the Claude Code installation", "turn", "checkup"),
    _b("effort", "Set the model effort level", "dialog"),
    _b("exit", "Exit the CLI", "output", "quit"),
    _b("export", "Export the conversation as plain text", "dialog"),
    _b("fast", "Toggle fast mode", "dialog"),
    _b("feedback", "Send product feedback about Claude Code", "output"),
    _b("focus", "Toggle the focus view", "output"),
    _b("fork", "Copy this conversation into a new background session", "output"),
    _b("goal", "Set a goal Claude keeps working toward", "turn"),
    _b("heapdump", "Write a heap snapshot and memory breakdown", "output"),
    _b("help", "Show help and the available commands", "dialog"),
    _b("hooks", "View the configured hooks", "dialog"),
    _b("ide", "Manage IDE integrations and show status", "dialog"),
    _b("import", "Bring configuration from Codex, Gemini CLI or Cursor", "output"),
    _b("init", "Initialize the project with a CLAUDE.md guide", "turn"),
    _b("insights", "Generate an HTML report on your recent sessions", "output"),
    _b("install-github-app", "Install the Claude GitHub App for a repository", "dialog"),
    _b("install-slack-app", "Install the Claude Slack app", "dialog"),
    _b("keybindings", "Open your keyboard shortcuts file", "dialog"),
    _b("list-agents", "List the agents and sessions Claude can message", "output", "peers"),
    _b("login", "Sign in to your Anthropic account", "dialog"),
    _b("logout", "Sign out from your Anthropic account", "dialog"),
    _b("loop", "Run a prompt on a recurring interval", "turn", "proactive"),
    _b("mcp", "Manage MCP server connections", "dialog"),
    _b("memory", "Edit the memory files", "dialog"),
    _b("mobile", "Show a QR code to download the Claude mobile app", "dialog", "ios", "android"),
    _b("model", "Switch the model", "dialog"),
    _b("output-style", "List output styles or switch to one", "dialog"),
    _b("passes", "Share a free week of Claude Code with friends", "dialog"),
    _b("permissions", "Manage allow, ask and deny rules", "dialog", "allowed-tools"),
    _b("plan", "Enter plan mode", "output"),
    _b("plugin", "Manage plugins", "dialog"),
    _b("powerup", "Learn Claude Code features through short lessons", "output"),
    _b("privacy-settings", "View and update your privacy settings", "dialog"),
    _b("radio", "Open Claude FM lo-fi radio in your browser", "output"),
    _b("rate-limit-options", "Show ways to keep working after a usage limit", "dialog"),
    _b("recap", "Summarize this session in one line", "output"),
    _b("release-notes", "View the changelog", "output"),
    _b("reload-plugins", "Reload the active plugins", "output"),
    _b("reload-skills", "Re-scan the skill and command folders", "output"),
    _b("remote-control", "Make this session available for Remote Control", "dialog", "rc"),
    _b("remote-env", "Choose the default cloud environment", "output"),
    _b("rename", "Rename this session", "output"),
    _b("restart", "Restart Claude Code and resume this session", "output", "update"),
    _b("resume", "Resume a conversation by ID or name", "dialog", "continue"),
    _b("rewind", "Rewind the conversation or the code to an earlier point", "dialog", "checkpoint", "undo"),
    _b("sandbox", "Toggle sandbox mode", "dialog"),
    _b("schedule", "Create, update, list or run scheduled tasks", "dialog", "routines"),
    _b("scroll-speed", "Adjust mouse wheel scroll speed", "dialog"),
    _b("security-review", "Check the branch's changes for security issues", "turn"),
    _b("setup-bedrock", "Configure Amazon Bedrock authentication", "output"),
    _b("setup-vertex", "Configure Google Cloud authentication", "output"),
    _b("skill-doctor", "Show what each skill costs in context", "output"),
    _b("skills", "List the available skills", "dialog"),
    _b("status", "Show version, model, account and connectivity", "dialog"),
    _b("statusline", "Configure the status line", "dialog"),
    _b("stickers", "Check sticker availability", "output"),
    _b("stop", "Stop the attached background session", "output"),
    _b("subtask", "Spawn a forked background subagent", "output"),
    _b("tasks", "View and manage background work", "dialog", "bashes"),
    _b("team-onboarding", "Generate a team onboarding guide", "output"),
    _b("teleport", "Pull a cloud session into this terminal", "output", "tp"),
    _b("terminal-setup", "Install a Shift+Enter keybinding for newlines", "dialog"),
    _b("theme", "Change the color theme", "dialog"),
    _b("tui", "Set the terminal UI renderer", "dialog"),
    _b("ultrareview", "Run a deep multi-agent review in a cloud sandbox", "output"),
    _b("upgrade", "Open the upgrade page", "output"),
    _b("usage", "Show session cost, plan limits and activity", "dialog", "cost", "stats"),
    _b("usage-credits", "Configure usage credits", "output"),
    _b("voice", "Toggle voice dictation", "dialog"),
    _b("web-setup", "Connect your GitHub account for cloud sessions", "output"),
    _b("workflows", "Open the workflow progress view", "dialog"),
    _b("batch", "Run a change across many files in parallel", "turn"),
    _b("claude-api", "Build and migrate apps on the Claude API", "turn"),
    _b("claude-in-chrome", "Drive your Chrome browser", "turn"),
    _b("dataviz", "Create charts and dashboards", "turn"),
    _b("debug", "Debug a problem", "turn"),
    _b("deep-research", "Research a question in depth", "turn"),
    _b("design", "Create a visual design", "turn"),
    _b("design-sync", "Sync a design system", "turn"),
    _b("design-login", "Authorize design-system access", "output"),
    _b("fewer-permission-prompts", "Add an allowlist to reduce permission prompts", "turn"),
    _b("plugin-authoring", "Load the reference for writing a mod", "turn"),
    _b("run", "Launch the project's app and drive it", "turn"),
    _b("run-skill-generator", "Generate a project run skill", "turn"),
    _b("simplify", "Clean up the changed code", "turn"),
    _b("slides", "Create a slide deck", "turn"),
    _b("update-config", "Change Claude Code settings", "turn"),
    _b("verify", "Verify a change works", "turn"),
    _b("workflow-authoring", "Load the reference for writing a workflow", "turn"),
    _b("artifact-capabilities", "Load the artifact capabilities reference", "turn"),
    _b("artifact-diagramming", "Load diagramming guidance for artifacts", "turn"),
)


def _read(path: Path, root: Path) -> str | None:
    try:
        if not path.resolve().is_relative_to(root):
            return None
        with open(path, "rb") as f:
            return f.read(MAX_BYTES).decode("utf-8", errors="replace")
    except OSError:
        return None


def _front(text: str) -> tuple[dict[str, str], str]:
    lines = text.lstrip("\ufeff").splitlines()
    if not lines or lines[0].strip() != "---":
        return {}, text
    meta: dict[str, str] = {}
    for i, line in enumerate(lines[1:], 1):
        if line.strip() == "---":
            return meta, "\n".join(lines[i + 1 :])
        key, sep, value = line.partition(":")
        if sep and key.strip():
            meta[key.strip().lower()] = value.strip().strip("\"'")
    return {}, text


def _entry(name: str, meta: dict[str, str], body: str, source: str) -> dict:
    desc = meta.get("description", "")
    if not desc:
        desc = next((ln.strip() for ln in body.splitlines() if ln.strip()), "")
    return {
        "name": name,
        "description": desc[:120],
        "hint": meta.get("argument-hint", "")[:120],
        "source": source,
        "aliases": [],
        "opens": "turn",
    }


def _scan(base: Path, skills: bool, source: str) -> list[dict]:
    try:
        root = base.resolve()
    except OSError:
        return []
    if not root.is_dir():
        return []
    out: list[dict] = []
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames.sort()
        here = Path(dirpath)
        if skills and here != root:
            dirnames.clear()
        for fn in sorted(filenames):
            if skills != (fn == "SKILL.md") or (not skills and not fn.endswith(".md")):
                continue
            if len(out) > MAX_ENTRIES:
                return out
            path = here / fn
            rel = path.relative_to(root)
            if skills and len(rel.parts) != 2:
                continue
            text = _read(path, root)
            if text is None:
                continue
            meta, body = _front(text)
            if skills:
                name = meta.get("name") or rel.parts[0]
            else:
                name = ":".join(rel.with_suffix("").parts)
            if NAME_RE.match(name):
                out.append(_entry(name, meta, body, source))
    return out


def _plugin_roots(home: Path) -> list[tuple[str, Path]]:
    try:
        with open(home / "plugins" / "installed_plugins.json", "rb") as f:
            data = json.loads(f.read(PLUGINS_FILE_MAX_BYTES))
        plugins = data["plugins"].items()
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        return []
    out: list[tuple[str, Path]] = []
    for key, installs in plugins:
        name = str(key).split("@")[0]
        for install in installs if isinstance(installs, list) else [installs]:
            path = install.get("installPath") if isinstance(install, dict) else None
            if NAME_RE.match(name) and isinstance(path, str):
                if path.startswith(("\\\\", "//")) or not os.path.isabs(path):
                    continue
                try:
                    out.append((name, Path(path).resolve()))
                except OSError:
                    continue
    return out


def _plugin_entries(home: Path) -> list[dict]:
    out: list[dict] = []
    for plugin, base in _plugin_roots(home):
        for sub, skills in (("commands", False), ("skills", True)):
            try:
                inside = (base / sub).resolve().is_relative_to(base)
            except OSError:
                inside = False
            if not inside:
                continue
            for e in _scan(base / sub, skills, "plugin"):
                e["name"] = f"{plugin}:{e['name']}"
                if NAME_RE.match(e["name"]):
                    out.append(e)
        if len(out) > MAX_ENTRIES:
            break
    return out


def list_commands(root: Path, home: Path) -> tuple[list[dict], bool]:
    merged = {b["name"]: dict(b) for b in BUILTIN}
    for e in _plugin_entries(home):
        merged[e["name"]] = e
    sources = [
        (home / "commands", False, "user"),
        (home / "skills", True, "user skill"),
        (root / ".claude" / "commands", False, "project"),
        (root / ".claude" / "skills", True, "project skill"),
    ]
    for base, skills, source in sources:
        for e in _scan(base, skills, source):
            merged[e["name"]] = e
    builtin = {b["name"] for b in BUILTIN}
    others = [merged[n] for n in sorted(merged) if n not in builtin]
    capped = others[:MAX_ENTRIES - len(builtin)]
    rows = sorted([merged[n] for n in builtin] + capped, key=lambda r: r["name"])
    return rows, len(others) > len(capped)


def merge_init(rows: list[dict], names) -> tuple[list[dict], bool]:
    if not isinstance(names, list):
        return rows, False
    known = {n for r in rows for n in (r["name"], *r["aliases"])}
    extra: list[dict] = []
    for raw in names:
        name = raw.lstrip("/") if isinstance(raw, str) else ""
        if NAME_RE.match(name) and name not in known:
            known.add(name)
            extra.append({"name": name, "description": "", "hint": "", "source": "claude", "aliases": [], "opens": "turn"})
    room = max(MAX_ENTRIES - len(rows), 0)
    merged = sorted(rows + extra[:room], key=lambda r: r["name"])
    return merged, len(extra) > room
