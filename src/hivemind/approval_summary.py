from __future__ import annotations

import os
import re
from urllib.parse import urlparse

LOW, MEDIUM, HIGH = "low", "medium", "high"
RANK = {LOW: 0, MEDIUM: 1, HIGH: 2}
MAX_COMMAND_SCAN = 4000

SEGMENT_RE = re.compile(r"\s*(?:&&|\|\||;|\||\r?\n)\s*")
ASSIGN_RE = re.compile(r"^(?:\w+=\S*\s+)+")
REDIRECT_RE = re.compile(r"(?<![<\d&-])>>?\s*[^\s&|>]")

SENSITIVE_PATH_RE = re.compile(
    r"(^|[\\/])(\.env(\.[\w-]+)?|\.npmrc|\.netrc|id_rsa[\w.]*|id_ed25519[\w.]*|\.ssh|\.aws|\.git|\.claude|credentials[\w.]*)([\\/]|$)"
    r"|\.(pem|key|p12|pfx)$|(^|[\\/])(CLAUDE(\.local)?\.md|settings(\.local)?\.json)$",
    re.I,
)

SHELL_RULES: list[tuple[re.Pattern, str, str]] = [
    (re.compile(r"\b(curl|wget|iwr|invoke-webrequest|invoke-restmethod|irm)\b.*(\|\s*(sh|bash|zsh|iex|invoke-expression|powershell|pwsh)\b)|\biex\s*\(", re.I), "Downloads a script and runs it straight away", HIGH),
    (re.compile(r"\bgit\s+push\b.*(\s--force\b|\s-f\b|--force-with-lease)", re.I), "Force-pushes to a remote, which can overwrite other people's commits", HIGH),
    (re.compile(r"\bgit\s+(reset\s+--hard|clean\s+-\w*f|checkout\s+--\s|restore\s+\.|filter-branch|filter-repo|update-ref)", re.I), "Throws away uncommitted work or rewrites git history", HIGH),
    (re.compile(r"\b(rm|rmdir|rd|del|erase)\b[^|;&]*\s(-\w*r\w*|-\w*f\w*|/s|/q)\b|\bremove-item\b[^|;&]*-recurse", re.I), "Deletes files or folders, including everything inside them", HIGH),
    (re.compile(r"\b(sudo|runas|set-executionpolicy|diskpart|format-volume|mkfs|dd\s+if=|reg\s+(add|delete)|netsh|schtasks|sc\s+(create|delete)|chmod\s+(-\w+\s+)?[0-7]*777|icacls|takeown)\b", re.I), "Changes system settings or needs administrator rights", HIGH),
    (re.compile(r"\b(ssh|scp|sftp|rsync|ftp|telnet|nc|ncat)\b", re.I), "Connects to another machine", HIGH),
    (re.compile(r"\bgit\s+push\b", re.I), "Pushes commits to a remote repository", MEDIUM),
    (re.compile(r"\bgit\s+commit\b", re.I), "Creates a git commit", MEDIUM),
    (re.compile(r"\bgit\s+(pull|fetch|clone|merge|rebase|checkout|switch|branch\s+-[dD]|worktree|cherry-pick|revert|stash|tag)\b", re.I), "Changes git branches or exchanges code with a remote", MEDIUM),
    (re.compile(r"\bgit\s+(status|diff|log|show|branch|remote|rev-parse|ls-files|blame|describe)\b", re.I), "Reads git information without changing anything", LOW),
    (re.compile(r"\bgh\s+(pr|issue|repo|release|workflow|run|api)\b", re.I), "Uses the GitHub CLI, which talks to GitHub", MEDIUM),
    (re.compile(r"\b(curl|wget|iwr|invoke-webrequest|invoke-restmethod|irm|start-bitstransfer|certutil|bitsadmin)\b", re.I), "Makes a network request", MEDIUM),
    (re.compile(r"\b(rm|rmdir|rd|del|erase|remove-item|unlink)\b", re.I), "Deletes files", MEDIUM),
    (re.compile(r"\b(npm|pnpm|yarn|bun)\s+(install|i|add|ci|update|upgrade|remove|uninstall)\b|\b(pip3?|python\s+-m\s+pip|uv\s+pip)\s+(install|uninstall)\b|\buv\s+(add|remove|sync)\b|\bpoetry\s+(add|install|remove)\b|\bcargo\s+(add|install)\b|\bgo\s+(get|install)\b|\bgem\s+install\b|\b(winget|choco|scoop|brew|apt|apt-get)\s+(install|uninstall|upgrade|remove)\b", re.I), "Installs or removes software packages", MEDIUM),
    (re.compile(r"\b(docker|podman|kubectl|helm|terraform)\b", re.I), "Runs container or infrastructure commands", MEDIUM),
    (re.compile(r"\bnpx\b|\bpnpm\s+dlx\b|\byarn\s+dlx\b|\buvx\b", re.I), "Downloads and runs a package", MEDIUM),
    (re.compile(r"\b(pytest|vitest|jest|mocha|ruff|eslint|prettier|tsc|mypy|pyright|cargo\s+(test|check|clippy|fmt)|go\s+(test|vet)|(npm|pnpm|yarn)\s+(run\s+)?(test|lint|typecheck|check)|make\s+(test|check|lint)|hm-dev\s+check)\b", re.I), "Runs tests or code checks", LOW),
    (re.compile(r"(?<![\w.\\/-])(python3?|py|node|deno|bun|ruby|php|java|dotnet|uv\s+run|pnpm\s+run|npm\s+run|yarn\s+run|cargo\s+run|go\s+run|powershell|pwsh|bash|sh|cmd)(?![\w.-])", re.I), "Runs a script or program", MEDIUM),
    (re.compile(r"\b(mkdir|md|new-item|touch|cp|copy|copy-item|mv|move|move-item|ren|rename|rename-item|set-content|add-content|out-file|tee)\b", re.I), "Creates, copies, moves or writes files", LOW),
    (re.compile(r"\b(ls|dir|cat|type|head|tail|grep|rg|find|findstr|pwd|cd|echo|where|which|wc|stat|tree|get-childitem|get-content|select-string|get-item|test-path|resolve-path|get-location|set-location)\b", re.I), "Reads or lists files without changing anything", LOW),
]


def _clip(text: str, n: int) -> str:
    text = re.sub(r"\s+", " ", str(text or "")).strip()
    return text if len(text) <= n else text[: n - 1] + "…"


def _top(a: str, b: str) -> str:
    return a if RANK[a] >= RANK[b] else b


def shell_summary(command: str, description: str = "") -> tuple[str, str]:
    command = str(command or "")[:MAX_COMMAND_SCAN]
    segments = [s for s in SEGMENT_RE.split(command) if s.strip()]
    found: list[tuple[str, str]] = []
    whole = SHELL_RULES[0]
    if whole[0].search(command):
        found.append((whole[1], whole[2]))
    for seg in segments:
        seg = ASSIGN_RE.sub("", seg.strip())
        for pattern, phrase, risk in SHELL_RULES[1:]:
            if pattern.search(seg):
                found.append((phrase, risk))
                break
    if not found:
        phrase, risk = "Runs a shell command", MEDIUM
    else:
        phrase, risk = max(found, key=lambda f: RANK[f[1]])
        if len({p for p, _ in found}) > 1:
            others = {p for p, _ in found if p != phrase}
            phrase = f"{phrase}, and then {len(others)} other kind{'s' if len(others) != 1 else ''} of step"
    if len(segments) > 1:
        phrase += f" ({len(segments)} commands chained together)"
    if REDIRECT_RE.search(command):
        phrase += ", saving output to a file"
        risk = _top(risk, MEDIUM)
    text = phrase + "."
    desc = _clip(description, 120)
    if desc:
        text += f" Claude describes it as: \"{desc}\"."
    return text, risk


def _inside(path: str, root: str) -> bool:
    if not root or not path or not os.path.isabs(path):
        return True
    try:
        a = os.path.normcase(os.path.abspath(path))
        b = os.path.normcase(os.path.abspath(root))
        return os.path.commonpath([a, b]) == b
    except ValueError:
        return False


def file_summary(tool: str, tin: dict, root: str) -> tuple[str, str]:
    path = str(tin.get("file_path") or tin.get("notebook_path") or tin.get("path") or "")
    name = os.path.basename(path.rstrip("/\\")) or path or "a file"
    risk = LOW
    notes: list[str] = []
    if SENSITIVE_PATH_RE.search(path):
        risk = HIGH
        notes.append("this file can hold secrets or controls how Claude and Hivemind behave")
    elif not _inside(path, root):
        risk = _top(risk, MEDIUM)
        notes.append("it is outside this workspace")
    if tool == "Write":
        lines = str(tin.get("content", "")).count("\n") + 1
        text = f"Creates or overwrites {name} ({lines} line{'s' if lines != 1 else ''})"
        risk = _top(risk, MEDIUM)
    elif tool == "Edit":
        text = f"Edits {name}" + (" (every match)" if tin.get("replace_all") else "")
        risk = _top(risk, MEDIUM)
    elif tool == "MultiEdit":
        n = len([e for e in (tin.get("edits") or []) if isinstance(e, dict)])
        text = f"Makes {n} edit{'s' if n != 1 else ''} to {name}"
        risk = _top(risk, MEDIUM)
    elif tool == "NotebookEdit":
        text = f"Edits a cell in {name}"
        risk = _top(risk, MEDIUM)
    elif tool == "Read":
        text = f"Reads {name}"
    else:
        text = f"Looks for \"{_clip(tin.get('pattern', ''), 60)}\"" + (f" in {name}" if path else "")
    if notes:
        text += f"; {'; '.join(notes)}"
    return text + ".", risk


def summarize(tool: str, tin: dict | None, root: str = "") -> tuple[str, str]:
    tin = tin if isinstance(tin, dict) else {}
    tool = str(tool or "")
    if tool in ("Bash", "PowerShell"):
        return shell_summary(str(tin.get("command", "")), str(tin.get("description", "")))
    if tool in ("Read", "Edit", "Write", "MultiEdit", "NotebookEdit", "Grep", "Glob"):
        return file_summary(tool, tin, root)
    if tool == "WebFetch":
        host = urlparse(str(tin.get("url", ""))).hostname or "a web address"
        return f"Downloads a web page from {host}.", MEDIUM
    if tool == "WebSearch":
        return f"Searches the web for \"{_clip(tin.get('query', ''), 80)}\".", LOW
    if tool in ("Agent", "Task"):
        who = str(tin.get("subagent_type", "") or "a helper")
        what = _clip(tin.get("description", ""), 100)
        return f"Starts the {who} helper" + (f" to: {what}" if what else "") + ".", LOW
    if tool.startswith("mcp__"):
        parts = tool.split("__", 2)
        server = parts[1] if len(parts) > 1 else "a connected"
        name = parts[2] if len(parts) > 2 else tool
        return f"Calls the {name} tool from the {server} connection.", MEDIUM
    return f"Uses the {tool or 'unknown'} tool.", MEDIUM
