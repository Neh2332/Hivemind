from __future__ import annotations

import json
import re
from pathlib import Path

FIXED = {
    "intern": "Intern",
    "ask": "Helper",
    "ask-quick": "Helper",
    "architect": "Architect",
    "watcher": "Watcher",
    "statusline-setup": "Setup Helper",
    "claude-code-guide": "Docs Guide",
}
TYPE_TITLES = {
    "explore": "Explorer",
    "plan": "Planner",
    "general-purpose": "Assistant",
    "fork": "Assistant",
}
ROLE_RULES: list[tuple[str, re.Pattern]] = [(title, re.compile(pattern, re.I)) for title, pattern in [
    ("Security Reviewer", r"\b(?:security|vulnerab\w*|threat model|secrets? scan|pen ?test|audit (?:the )?(?:auth|security))\b"),
    ("Test Engineer", r"\b(?:tests?|test suite|unit tests?|e2e|coverage|pytest|jest|vitest|spec files?)\b"),
    ("Docs Writer", r"\b(?:readme|docs?|documentation|changelog|guide|tutorial|docstrings?|write[- ]?up)\b"),
    ("DevOps Engineer", r"\b(?:deploy\w*|ci/cd|ci pipeline|github actions|workflow file|docker\w*|kubernetes|terraform|infra\w*|release script)\b"),
    ("Front-end Developer", r"\b(?:ui|ux|css|styles?|styling|button|colou?r|layout|front[- ]?end|component|page|screen|modal|navbar|header|footer|"
                            r"theme|font|icon|animation|responsive|tailwind|react|vue|svelte|html)\b"),
    ("Back-end Developer", r"\b(?:api|endpoint|server|back[- ]?end|database|db|query|queries|schema|migration|auth\w*|webhook|cache|queue|sql)\b"),
    ("Debugger", r"\b(?:bug|error|exception|crash\w*|fail\w*|broken|traceback|debug\w*|regression|not working|doesn'?t work)\b"),
    ("Code Reviewer", r"\b(?:review\w*|code review|check the (?:diff|changes)|look over)\b"),
    ("Architect", r"\b(?:architect\w*|design|trade-?offs?|approach|strategy)\b"),
    ("Planner", r"\b(?:plan|planning|break (?:it )?down|roadmap|steps)\b"),
    ("Researcher", r"\b(?:research|investigate|compare|evaluate|look up|best practices?|how (?:does|do|to))\b"),
    ("Explorer", r"\b(?:find|search|locate|look for|where(?:'s| is| are)?|explore|which files?|list (?:all|the)|map (?:out )?the)\b"),
    ("Refactorer", r"\b(?:refactor\w*|clean ?up|simplify|rename)\b"),
    ("Developer", r"\b(?:implement|add|create|build|write|update|change|make|wire|hook up)\b"),
]]
ROLE_PREFIX_RE = re.compile(r"^\s*([A-Z][\w+.#-]*(?:[ -][A-Z][\w+.#-]*){0,3})\s*[:\-–]\s+\S")
ROLE_WORDS = ("developer", "engineer", "writer", "reviewer", "designer", "researcher", "explorer", "planner", "architect", "debugger",
              "tester", "analyst", "specialist", "expert", "helper", "assistant", "intern", "manager", "auditor", "finder", "scout")


def _worker_role(root: Path | None, agent_type: str) -> str:
    if root is None or not re.match(r"^w-[a-z0-9-]{1,40}-[0-9a-f]{4}$", agent_type):
        return ""
    try:
        data = json.loads((root / ".hivemind" / "workers" / f"{agent_type}.json").read_text(encoding="utf-8"))
        return str(data.get("role") or "")[:40]
    except Exception:
        return ""


def _team_role(root: Path | None, agent_type: str) -> str:
    if root is None:
        return ""
    base = re.sub(r"-(chat|deep)$", "", agent_type)
    try:
        policy = json.loads((root / ".hivemind" / "policy.json").read_text(encoding="utf-8"))
    except Exception:
        return ""
    info = (policy.get("agents") or {}).get(base)
    if not isinstance(info, dict):
        return ""
    role = str(info.get("role") or "")
    title = {"developer": "Developer", "reviewer": "Reviewer", "researcher": "Researcher", "analyst": "Analyst", "writer": "Writer",
             "planner": "Planner", "designer": "Designer", "tester": "Test Engineer"}.get(role, role.replace("-", " ").title() or "Agent")
    if agent_type.endswith("-deep"):
        return f"{title} (planning)"
    if agent_type.endswith("-chat"):
        return f"{title} (messages)"
    return title


def from_text(text: str) -> str:
    for title, rx in ROLE_RULES:
        if rx.search(text or ""):
            return title
    return ""


def title_for(agent_type: str, description: str = "", prompt: str = "", root: Path | None = None) -> str:
    kind = (agent_type or "").strip()
    low = kind.lower()
    desc = re.sub(r"\s+", " ", description or "").strip()
    m = ROLE_PREFIX_RE.match(desc)
    if m and any(w in m.group(1).lower() for w in ROLE_WORDS) and len(m.group(1)) <= 40:
        return m.group(1)
    if low in FIXED:
        return FIXED[low]
    if low in ("explore", "plan"):
        return TYPE_TITLES[low]
    worker = _worker_role(root, kind)
    if worker:
        return worker
    found = from_text(desc) or from_text((prompt or "")[:800])
    if found:
        return found
    team = _team_role(root, kind)
    if team:
        return team
    if low in TYPE_TITLES:
        return TYPE_TITLES[low]
    return kind.replace("-", " ").replace("_", " ").title()[:40] or "Agent"
