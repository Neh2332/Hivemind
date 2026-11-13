from __future__ import annotations

import random
import time
from pathlib import Path

from hivemind.paths import WorkspacePaths
from hivemind.store.files import (
    append_task_log,
    create_task,
    load_tasks,
    load_team,
    save_task,
    save_team,
    send_message,
    write_event,
)
from hivemind.templates import template_agents

FILES = ["app/push.ts", "app/api/client.ts", "src/auth/session.py", "README.md", "app/screens/Home.tsx", "tests/test_push.py"]
COMMANDS = ["npm test -- --silent", "pytest -q", "git status", "npx tsc --noEmit", "ruff check ."]
TITLES = ["Push notifications", "Token refresh", "Dark mode", "Offline cache", "Onboarding copy", "Crash on resume"]
QUESTIONS = [
    "Should the token refresh live in the API client or a hook?",
    "Plan step 4 doesn't say which error code to return on expiry. Can you confirm 401?",
    "Tests pass locally. Ready for review.",
    "I found a race in the cache invalidation; see Log line 3.",
]


def ensure_team(paths: WorkspacePaths) -> None:
    team = load_team(paths)
    if not team.agents:
        team.agents = template_agents("software")
        save_team(paths, team)


def step(paths: WorkspacePaths, rng: random.Random) -> str:
    team = load_team(paths)
    if not team.agents:
        return "no agents"
    tasks, _ = load_tasks(paths)
    if len(tasks) < 3 or rng.random() < 0.05:
        a = rng.choice(team.agents)
        t = create_task(paths, rng.choice(TITLES), assignee=a.variant("deep" if "deep" in a.tiers else a.tiers[0]),
                        goal="Mock goal written by hm mock.", criteria="- Works\n- Tested")
        write_event(paths, {"type": "prompt", "agent": "manager", "task": t.id, "detail": f"new task: {t.title}"})
        return f"created task {t.id}"
    task = rng.choice([t for t in tasks if t.status != "done"] or tasks)
    agent = rng.choice(team.agents)
    tier = rng.choice(agent.tiers)
    variant = agent.variant(tier)
    roll = rng.random()
    if roll < 0.35:
        tool = rng.choice(["Read", "Grep", "Glob"])
        write_event(paths, {"type": "tool_use", "agent": variant, "task": task.id, "tool": tool, "detail": rng.choice(FILES)})
    elif roll < 0.6:
        f = rng.choice(FILES)
        write_event(paths, {"type": "file_edit", "agent": variant, "task": task.id, "tool": "Edit", "detail": f})
        append_task_log(task, f"{agent.id}: status: editing {f}")
        save_task(task)
    elif roll < 0.72:
        write_event(paths, {"type": "tool_use", "agent": variant, "task": task.id, "tool": "Bash", "detail": rng.choice(COMMANDS)})
    elif roll < 0.82:
        targets = [t for t in agent.talks_to if t != "manager"] or ["manager"]
        to = rng.choice(targets)
        send_message(paths, agent.id, to, rng.choice(QUESTIONS), task.id)
        write_event(paths, {"type": "message", "agent": agent.variant("chat") if "chat" in agent.tiers else variant, "task": task.id, "detail": f"{agent.id} -> {to}", "sender": agent.id, "recipient": to})
    elif roll < 0.88:
        write_event(paths, {"type": "subagent_start", "agent": variant, "task": task.id})
    elif roll < 0.93:
        write_event(paths, {"type": "subagent_stop", "agent": variant, "task": task.id, "detail": "finished step"})
    elif roll < 0.96:
        write_event(paths, {"type": "memory", "agent": variant, "task": task.id, "tool": "Bash", "detail": "hm mem search \"push\""})
    else:
        order = ["backlog", "planning", "plan_review", "in_progress", "in_review", "needs_approval"]
        if task.status in order and task.status != "needs_approval":
            task.status = order[order.index(task.status) + 1]  # type: ignore[assignment]
            if task.status == "plan_review":
                task.plan_review = "PASS"
            if task.status == "needs_approval":
                task.review = "PASS"
                task.sections["Review"] = "PASS. Mock review."
                task.sections["Summary"] = "Mock summary of what changed and why."
            append_task_log(task, f"{agent.id}: status: {task.status}")
            save_task(task)
            write_event(paths, {"type": "status", "agent": variant, "task": task.id, "detail": task.status})
        elif rng.random() < 0.3:
            append_task_log(task, f"{agent.id}: ! needs you: confirm the API version to target")
            save_task(task)
            write_event(paths, {"type": "attention", "agent": variant, "task": task.id, "detail": "needs you"})
    return "ok"


def run(root: Path, interval: float = 1.0, count: int | None = None, seed: int | None = None) -> None:
    paths = WorkspacePaths(root)
    ensure_team(paths)
    rng = random.Random(seed)
    n = 0
    while count is None or n < count:
        step(paths, rng)
        n += 1
        if count is None or n < count:
            time.sleep(interval)
