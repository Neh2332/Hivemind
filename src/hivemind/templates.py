from __future__ import annotations

import re

from hivemind.store.models import Agent

AGENT_TEMPLATES: dict[str, dict] = {
    "Developer": dict(
        id="dev", name="Worker", role="developer", color="blue",
        purpose="Implements features and fixes bugs in the codebase.",
        persona="Pragmatic senior engineer. Writes tests first. Prefers small, readable changes.",
        tiers=["chat", "work", "deep"], tools=["Read", "Grep", "Glob", "Edit", "Write", "Bash"],
        paths=["."], talks_to=["reviewer", "manager"],
    ),
    "Reviewer/QA": dict(
        id="reviewer", name="Worker", role="reviewer", color="green",
        purpose="Reviews plans and diffs against acceptance criteria, runs tests, and catches regressions and injection consequences.",
        persona="Careful, specific, and fair. Explains every FAIL with a concrete fix.",
        tiers=["chat", "work", "deep"], tools=["Read", "Grep", "Glob", "Bash"],
        paths=["."], talks_to=["dev", "manager"],
    ),
    "Researcher": dict(
        id="researcher", name="Worker", role="researcher", color="purple",
        purpose="Researches libraries, APIs and approaches, and writes cited research notes.",
        persona="Curious and skeptical. Prefers primary sources and checks versions.",
        tiers=["chat", "work", "deep"], tools=["Read", "Grep", "Glob", "Write", "Bash"],
        paths=["."], talks_to=["manager"],
    ),
    "Designer": dict(
        id="designer", name="Worker", role="designer", color="pink",
        purpose="Designs UI flows, component structure and copy, and reviews UX of changes.",
        persona="Clear and user-focused. Thinks about empty, error and loading states.",
        tiers=["chat", "work", "deep"], tools=["Read", "Grep", "Glob", "Edit", "Write"],
        paths=["."], talks_to=["dev", "manager"],
    ),
    "Release manager": dict(
        id="release", name="Worker", role="release", color="orange",
        purpose="Prepares releases: changelogs, version bumps, release checklists and notes.",
        persona="Methodical. Leaves nothing implicit.",
        tiers=["chat", "work"], tools=["Read", "Grep", "Glob", "Edit", "Write", "Bash"],
        paths=["."], talks_to=["reviewer", "manager"],
    ),
    "Analyst": dict(
        id="analyst", name="Worker", role="analyst", color="cyan",
        purpose="Analyzes data, documents and requirements and turns them into clear findings.",
        persona="Precise. States assumptions and confidence.",
        tiers=["chat", "work", "deep"], tools=["Read", "Grep", "Glob", "Write", "Bash"],
        paths=["."], talks_to=["writer", "manager"],
    ),
    "Writer": dict(
        id="writer", name="Worker", role="writer", color="yellow",
        purpose="Writes and edits documents, emails, reports and docs in plain language.",
        persona="Plain, direct prose. Matches the reader's register.",
        tiers=["chat", "work"], tools=["Read", "Grep", "Glob", "Edit", "Write"],
        paths=["."], talks_to=["analyst", "reviewer", "manager"],
    ),
    "Planner": dict(
        id="planner", name="Worker", role="planner", color="green",
        purpose="Plans schedules, projects and personal goals, and keeps checklists current.",
        persona="Organized and realistic about time.",
        tiers=["chat", "work", "deep"], tools=["Read", "Grep", "Glob", "Edit", "Write"],
        paths=["."], talks_to=["researcher", "manager"],
    ),
}

WORKSPACE_TEMPLATES: dict[str, list[str]] = {
    "blank": [],
    "software": ["Developer", "Reviewer/QA", "Researcher"],
    "work": ["Analyst", "Writer", "Reviewer/QA"],
    "personal": ["Researcher", "Planner"],
}


LEGACY_NAMES = {"Devon", "Riley", "Rae", "Dana", "Remy", "Ari", "Wren", "Pat"}
WORKER_RE = re.compile(r"^Worker (\d+)$")


def next_worker_name(names) -> str:
    used = {int(m.group(1)) for n in names if (m := WORKER_RE.match(n))}
    n = 1
    while n in used:
        n += 1
    return f"Worker {n}"


def number_workers(agents: list[Agent]) -> list[str]:
    renamed = []
    for a in agents:
        if a.name in LEGACY_NAMES or a.name == "Worker":
            new = next_worker_name([x.name for x in agents])
            renamed.append(f"{a.name} -> {new}")
            a.name = new
    return renamed


def agent_from_template(name: str, existing: set[str] | None = None) -> Agent:
    data = dict(AGENT_TEMPLATES[name])
    data["name"] = next_worker_name(existing or set())
    return Agent.model_validate(data)


def template_agents(template: str) -> list[Agent]:
    names = WORKSPACE_TEMPLATES.get(template, [])
    agents: list[Agent] = []
    for n in names:
        agents.append(agent_from_template(n, {a.name for a in agents}))
    ids = {a.id for a in agents} | {"manager"}
    for a in agents:
        a.talks_to = [t for t in a.talks_to if t in ids]
        if "manager" not in a.talks_to:
            a.talks_to.append("manager")
    return agents
