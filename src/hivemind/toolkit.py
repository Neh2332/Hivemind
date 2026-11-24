from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path

from hivemind import paths

IS_WINDOWS = os.name == "nt"
IS_MAC = sys.platform == "darwin"
SETUP_URL = "https://code.claude.com/docs/en/setup"
VERSION_TIMEOUT = 10
TOGGLES = ("serena", "context7", "playwright", "beads", "bmad", "gelato")
OPTIONAL = ("gelato",)
TOGGLES_VERSION = 2
GELATO_APIS = "gelato-connect-apis"
GELATO_HINT = "Install the Gelato Connect skills: run /plugin in the Claude terminal, or see the Gelato station's Skills view."
PONYTAIL_KEY = "ponytail@ponytail"

TOOLS = [
    {"id": "git", "label": "Git", "purpose": "Version control for your code.", "exe": "git", "version_exe": "git"},
    {"id": "claude", "label": "Claude Code", "purpose": "The coding agent in the Claude tab.", "exe": "claude", "version_exe": "claude"},
    {"id": "uv", "label": "uv / uvx", "purpose": "Runs Python tools such as Serena.", "exe": "uvx", "version_exe": "uv"},
    {"id": "node", "label": "Node / npx", "purpose": "Runs JavaScript tools such as Context7, Playwright and BMAD.", "exe": "npx",
     "version_exe": "node"},
    {"id": "gh", "label": "GitHub CLI", "purpose": "Pull requests and checks from GitHub.", "exe": "gh", "version_exe": "gh"},
    {"id": "serena", "label": "Serena", "purpose": "Lets Claude find code by symbol instead of reading whole files.", "runner": "uvx"},
    {"id": "context7", "label": "Context7", "purpose": "Gives Claude current docs for the libraries you use.", "runner": "npx"},
    {"id": "playwright", "label": "Playwright", "purpose": "Lets Claude open pages in a browser and check them.", "runner": "npx"},
    {"id": "ponytail", "label": "Ponytail", "purpose": "Rules that keep Claude's changes small and reviewed."},
    {"id": "beads", "label": "Beads", "purpose": "The task queue (bd) Claude works through."},
    {"id": "bmad", "label": "BMAD", "purpose": "Planning skills: brief, PRD, architecture, stories."},
    {"id": "gelato", "label": "Gelato", "purpose": "Drive the Gelato Connect skills from a Hivemind section."},
]
TOOL_BY_ID = {t["id"]: t for t in TOOLS}
RUNNER_NAMES = {"uvx": "uv", "npx": "Node"}

WINGET = {"git": "Git.Git", "uv": "astral-sh.uv", "node": "OpenJS.NodeJS.LTS", "gh": "GitHub.cli"}
BREW = {"git": "git", "uv": "uv", "node": "node", "gh": "gh"}
SHELL_INSTALLS = {
    "ponytail": [["claude", "plugin", "marketplace", "add", "DietrichGebert/ponytail"], ["claude", "plugin", "install", PONYTAIL_KEY]],
    "beads": [["npm", "install", "-g", "@beads/bd"]],
    "bmad": [["npx", "-y", "bmad-method@6", "install", "--yes", "--modules", "bmm", "--tools", "claude-code"]],
}

INSTRUCTIONS = {
    "serena": "Serena: prefer Serena's symbol tools (find_symbol, find_referencing_symbols, get_symbols_overview) over reading whole files.",
    "context7": "Context7: check a library's current API with Context7 before using it.",
    "playwright": "Playwright: after a UI change, open it with the Playwright tools and check it works.",
    "beads": ("Beads: Beads (`bd`) is this project's backlog. Run `bd ready` when starting work, claim with `bd update <id> --claim`, "
              "close with `bd close <id> -r \"<reason>\"`, and add found work with `bd create`. A Hivemind task is how the team carries out one backlog item."),
    "ponytail": ("Ponytail: follow Ponytail (smallest complete diff, a `shortcut:` comment that names the limit of any shortcut, "
                 "the ponytail-review skill before a pull request)."),
    "bmad": "BMAD: for a new feature, plan it with the BMAD skills before building.",
    "gelato": ("Gelato station: Hivemind types requests that start with \"Hivemind Gelato station\". "
               "Follow .hivemind/gelato/contract.md for them and never run a Gelato commit or delete without a confirmed draft."),
}
INSTRUCTION_ORDER = ("serena", "context7", "playwright", "beads", "ponytail", "bmad", "gelato")

_VERSIONS: dict[tuple[str, int], str] = {}


def _settings_file(root: Path) -> Path:
    return Path(root) / ".hivemind" / "toolkit.json"


def raw_settings(root: Path) -> dict:
    try:
        data = json.loads(_settings_file(root).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _stored_toggles(data: dict) -> dict:
    stored = dict(data["enabled"]) if isinstance(data.get("enabled"), dict) else {}
    if data.get("toggles_version") != TOGGLES_VERSION:
        stored.pop("gelato", None)
    return stored


def load_settings(root: Path) -> dict:
    data = raw_settings(root)
    stored = _stored_toggles(data)
    enabled = {t: stored[t] if isinstance(stored.get(t), bool) else True for t in TOGGLES}
    return {**data, "enabled": enabled}


def save_settings(root: Path, data: dict) -> None:
    from hivemind import atomicio

    atomicio.write_json(_settings_file(root), data)


def set_enabled(root: Path, tool_id: str, enabled: bool) -> None:
    if tool_id not in TOGGLES:
        raise ValueError(f"{tool_id} has no on/off switch.")
    data = raw_settings(root)
    stored = _stored_toggles(data)
    stored[tool_id] = bool(enabled)
    save_settings(root, {**data, "enabled": stored, "toggles_version": TOGGLES_VERSION})


def provisioned_at(root: Path) -> float | None:
    at = (load_settings(root).get("provisioned") or {}).get("at")
    try:
        return datetime.fromisoformat(str(at)).timestamp()
    except ValueError:
        return None


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="milliseconds")


def _plugins() -> dict:
    try:
        data = json.loads((paths.claude_home() / "plugins" / "installed_plugins.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    plugins = data.get("plugins") if isinstance(data, dict) else None
    return plugins if isinstance(plugins, dict) else {}


def _plugin_version(entry) -> str:
    first = entry[0] if isinstance(entry, list) and entry else entry
    return str(first.get("version") or "") if isinstance(first, dict) else ""


def version(exe: str | None) -> str:
    if not exe:
        return ""
    try:
        key = (exe, os.stat(exe).st_mtime_ns)
    except OSError:
        return ""
    if key in _VERSIONS:
        return _VERSIONS[key]
    argv = [sys.executable, exe, "--version"] if exe.lower().endswith(".py") else [exe, "--version"]
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=VERSION_TIMEOUT,
                              stdin=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        lines = (proc.stdout or proc.stderr or "").strip().splitlines()
        first = lines[0].strip() if lines else ""
    except (OSError, subprocess.TimeoutExpired):
        first = ""
    m = re.search(r"\d+\.\d+[\w.+-]*", first)
    text = m.group(0) if m else first[:60]
    _VERSIONS[key] = text
    return text


def install_argv(tool_id: str) -> list[str] | None:
    if IS_WINDOWS and tool_id in WINGET:
        return ["winget", "install", "--id", WINGET[tool_id], "-e"]
    if IS_MAC and tool_id in BREW:
        return ["brew", "install", BREW[tool_id]]
    steps = SHELL_INSTALLS.get(tool_id)
    if not steps:
        return None
    if IS_WINDOWS:
        joined: list[str] = []
        for step in steps:
            joined += (["&&"] if joined else []) + step
        return [paths.comspec(), "/c", *joined]
    return ["/bin/sh", "-c", " && ".join(" ".join(step) for step in steps)]


def hint(tool_id: str) -> str:
    if tool_id == "claude":
        return f"Get it from {SETUP_URL}"
    if tool_id == "gelato":
        return GELATO_HINT
    if tool_id in ("serena", "context7", "playwright"):
        return f"Needs {RUNNER_NAMES[TOOL_BY_ID[tool_id]['runner']]}. It downloads on first use."
    if install_argv(tool_id):
        return "Not installed. Press Install."
    return "Not installed."


def _row(tool: dict, state: str, ver: str, detail: str, enabled: dict) -> dict:
    tid = tool["id"]
    toggle = tid in TOGGLES
    on = enabled.get(tid, True) if toggle else None
    if toggle and not on:
        state = "off"
    return {"id": tid, "label": tool["label"], "purpose": tool["purpose"], "state": state, "version": ver, "detail": detail,
            "installable": install_argv(tid) is not None, "toggle": toggle, "enabled": on, "optional": tid in OPTIONAL}


def status(root: Path, gh_signed_in: bool | None = None, versions: bool = True) -> list[dict]:
    from hivemind import beads

    root = Path(root)
    enabled = load_settings(root)["enabled"]
    found = {name: paths.safe_which(name) for name in ("git", "claude", "uvx", "npx", "gh")}
    rows = []
    for tool in TOOLS:
        tid = tool["id"]
        ver, detail = "", ""
        if "exe" in tool:
            exe = found[tool["exe"]]
            state = "ready" if exe else "missing"
            if exe and versions:
                ver = version(paths.safe_which(tool["version_exe"]) or exe)
            if tid == "gh" and exe and gh_signed_in is False:
                state, detail = "needs sign-in", "Sign in to GitHub to see pull requests and checks."
        elif "runner" in tool:
            state = "ready" if found[tool["runner"]] else "missing"
        elif tid == "ponytail":
            entry = _plugins().get(PONYTAIL_KEY)
            state, ver = ("ready", _plugin_version(entry)) if entry is not None else ("missing", "")
        elif tid == "gelato":
            entry = next((e for k, e in _plugins().items() if k.partition("@")[0] == GELATO_APIS), None)
            state, ver = ("ready", _plugin_version(entry)) if entry is not None else ("missing", "")
        elif tid == "beads":
            exe = beads.bd_exe()
            state = "ready" if exe else "missing"
            if exe and versions:
                ver = version(exe)
            if exe and not (root / ".beads").is_dir():
                detail = "Not set up here yet."
        else:
            state = "ready" if (root / "_bmad").is_dir() else "missing"
        if state == "missing":
            detail = hint(tid)
        rows.append(_row(tool, state, ver, detail, enabled))
    return rows


def summary(rows: list[dict]) -> dict:
    return {"ready": sum(1 for r in rows if r["state"] == "ready"),
            "missing": sum(1 for r in rows if r["state"] in ("missing", "needs sign-in") and r["id"] not in OPTIONAL)}


def instructions(root: Path) -> str:
    rows = {r["id"]: r for r in status(root, versions=False)}
    return "\n".join(f"- {INSTRUCTIONS[t]}" for t in INSTRUCTION_ORDER if rows[t]["state"] == "ready")
