from __future__ import annotations

import os
import re
from pathlib import Path

MAX_BYTES = 16 * 1024
MAX_ENTRIES = 500
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$")

BUILTIN = [
    ("add-dir", "Add a working directory for file access"),
    ("background", "Move this session to a background service"),
    ("branch", "Branch the conversation at this point"),
    ("btw", "Ask a side question without adding it to the conversation"),
    ("clear", "Clear the conversation history"),
    ("compact", "Summarize the conversation to free context"),
    ("config", "Open the settings"),
    ("context", "Show how much context is used"),
    ("copy", "Copy the last response"),
    ("effort", "Set the model effort level"),
    ("export", "Export the conversation"),
    ("fork", "Fork the conversation into a new session"),
    ("goal", "Set a goal Claude keeps working toward"),
    ("help", "Show help and the available commands"),
    ("hooks", "View the configured hooks"),
    ("loops", "Manage recurring prompts"),
    ("mcp", "Manage MCP servers"),
    ("memory", "Edit the memory files"),
    ("model", "Change the model"),
    ("permissions", "View and edit permission rules"),
    ("plan", "Enter plan mode"),
    ("plugin", "Manage plugins"),
    ("recap", "Summarize what happened in this session"),
    ("release-notes", "Show the release notes"),
    ("reload-plugins", "Reload the installed plugins"),
    ("reload-skills", "Reload the installed skills"),
    ("rename", "Rename this session"),
    ("rewind", "Rewind the conversation or the code to an earlier point"),
    ("skills", "List the available skills"),
    ("status", "Show version, model and account status"),
    ("tasks", "Show background tasks"),
    ("usage", "Show plan usage and limits"),
]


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


def list_commands(root: Path, home: Path) -> tuple[list[dict], bool]:
    merged = {n: {"name": n, "description": d, "hint": "", "source": "built-in"} for n, d in BUILTIN}
    sources = [
        (home / "commands", False, "user"),
        (home / "skills", True, "user skill"),
        (root / ".claude" / "commands", False, "project"),
        (root / ".claude" / "skills", True, "project skill"),
    ]
    for base, skills, source in sources:
        for e in _scan(base, skills, source):
            merged[e["name"]] = e
    rows = [merged[n] for n in sorted(merged)]
    return rows[:MAX_ENTRIES], len(rows) > MAX_ENTRIES
