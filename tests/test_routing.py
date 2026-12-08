from __future__ import annotations

import json
import subprocess
import sys
import time

import pytest
from conftest import click_ready

from hivemind.routing import LEVELS, Thresholds, classify, instructions, record_correction, set_enabled, thresholds

CORPUS = [
    ("simple", "yes"),
    ("simple", "go ahead"),
    ("simple", "thanks!"),
    ("simple", "lgtm"),
    ("simple", "2"),
    ("simple", "What does the Board tab show?"),
    ("simple", "where is the config file?"),
    ("simple", "Which branch am I on?"),
    ("simple", "is the dev server running?"),
    ("simple", "Change the color of the submit button to blue"),
    ("simple", "make the header text bold"),
    ("simple", "Fix the typo in the README title"),
    ("simple", "rename getUser to fetchUser in api.ts"),
    ("simple", "bump the version to 1.2.0"),
    ("simple", "Update the placeholder text in the search box to 'Search tasks'"),
    ("simple", "run the tests and tell me if they pass"),
    ("simple", "show me the last commit message"),
    ("simple", "format main.py"),
    ("simple", "what's the difference between let and const?"),
    ("simple", "list the open tasks"),
    ("simple", "change the padding on the login card to 16px"),
    ("simple", "add a comma after the second item in the list in notes.md"),
    ("moderate", "Fix the bug where the login form crashes when the email field is empty"),
    ("moderate", "Add a dark mode toggle to the settings page"),
    ("moderate", "Write tests for the date parsing helpers in utils/dates.py"),
    ("moderate", "The upload endpoint returns a 500 error for files over 10MB, can you find out why and fix it?"),
    ("moderate", "How does the session token get refreshed in this app?"),
    ("moderate", "Add pagination to the users endpoint and update the frontend list to use it"),
    ("moderate", "Create a CLI command that exports all tasks to CSV"),
    ("moderate", "Why is the dashboard re-rendering every second?"),
    ("moderate", "update src/api/users.ts and src/pages/users.tsx so the list shows the user's role"),
    ("moderate", "Add input validation to the signup form and show the errors under each field"),
    ("moderate", "The CI job fails on Windows with a path error, fix it"),
    ("moderate", "Summarize what changed in the last five commits and whether anything looks risky"),
    ("complex", "Plan the migration from REST to GraphQL for the whole app"),
    ("complex", "Design the architecture for real-time collaboration with conflict resolution"),
    ("complex", "Refactor the authentication system to support OAuth and SSO, then migrate existing users"),
    ("complex", "Investigate the root cause of the memory leak in the worker pool and propose a fix with trade-offs"),
    ("complex", "Do a security review of the API and fix any vulnerabilities you find"),
    ("complex", "Build a new billing feature: Stripe integration, invoices table, webhook endpoint, admin page, and tests"),
    ("complex", "We need to scale the app to 10x users. Look at the database schema, caching and the job queue and make a plan"),
    ("complex", "1. Add a projects table\n2. Add CRUD endpoints\n3. Add the projects page\n4. Add permissions\n5. Write e2e tests"),
    ("complex", "Rewrite the payment module from scratch with proper error handling, retries and idempotency"),
    ("complex", "Compare the approaches for offline sync (CRDTs vs operational transforms vs last-write-wins) and recommend one for our app"),
    ("complex", "Improve performance across the app: the dashboard, the search API and the image pipeline are all slow"),
    ("complex", "There's a race condition in the job scheduler that causes duplicate emails. Find it, fix it and add tests that prove it"),
]

HELD = [
    ("simple", "what time zone does the server log in?"),
    ("simple", "sure, do that"),
    ("simple", "change the page title to 'Orders'"),
    ("simple", "delete the unused import in app.py"),
    ("simple", "how many open tasks are there?"),
    ("simple", "make the logo smaller"),
    ("simple", "can you open the README?"),
    ("simple", "fix the spelling of 'recieve' everywhere in docs"),
    ("moderate", "Add a loading spinner to the orders table while data is fetching"),
    ("moderate", "Why does npm install fail on my machine?"),
    ("moderate", "Hook up the contact form to send an email through the existing mailer"),
    ("moderate", "Explain how the caching layer decides when to invalidate entries"),
    ("moderate", "Add a unit test for the price rounding function and fix it if it fails"),
    ("moderate", "Users can't log out on Safari, find out why"),
    ("moderate", "Convert the settings page from class components to hooks"),
    ("moderate", "Add sorting by date to the activity list"),
    ("complex", "Plan a multi-tenant version of the app with per-org data isolation"),
    ("complex", "Our test suite takes 40 minutes. Figure out a strategy to get it under 10 and implement it"),
    ("complex", "Design an event-driven architecture for order processing with retries and dead-letter queues"),
    ("complex", "Move the whole codebase from JavaScript to TypeScript"),
    ("complex", "Add role-based permissions across the app: admin, editor, viewer, with UI, API checks, database changes and tests"),
    ("complex", "Evaluate whether we should switch from Postgres to DynamoDB and what the migration would involve"),
    ("complex", "Set up CI/CD with staging and production environments, database migrations, secrets management and rollbacks"),
    ("complex", "Audit every endpoint for security issues and write a report with fixes ranked by risk"),
]

FRESH = [
    ("simple", "whats in package.json scripts"),
    ("simple", "hey can you make the footer link open in a new tab"),
    ("simple", "remove the console.log in checkout.js"),
    ("simple", "which node version are we on"),
    ("simple", "swap the order of the two buttons on the modal"),
    ("simple", "set the default timeout to 30 seconds in config.yaml"),
    ("simple", "did the last build pass?"),
    ("moderate", "the search results page is blank when there are no results, show a friendly empty state instead"),
    ("moderate", "can you add a retry to the fetchOrders call with exponential backoff"),
    ("moderate", "make the sidebar collapsible and remember the state in localStorage"),
    ("moderate", "the date picker shows the wrong month in Firefox"),
    ("moderate", "write a script that cleans up old log files older than 30 days"),
    ("moderate", "go through the README and update the setup steps so they match how the project runs now"),
    ("moderate", "how is the websocket reconnect handled right now?"),
    ("complex", "I want to add teams to the app so users can invite others, share projects and have roles. figure out what needs to change and do it"),
    ("complex", "the app gets really slow once a user has more than 1000 items, profile it and fix the bottlenecks across frontend and backend"),
    ("complex", "lets split the monolith into an api service and a worker service"),
    ("complex", "Think through how we should handle offline mode on mobile and then build it"),
    ("complex", "review the whole codebase for places where we don't handle errors properly and fix them"),
    ("complex", "add end to end encryption for messages"),
]

REAL = [
    ("simple", "How far are you in the plan?"),
    ("simple", "is the fable plan fully applied now?"),
    ("simple", "Ok so right now how many lines of code is the entire hivemind software"),
    ("simple", "Also is the security lightened a bunch"),
    ("simple", "It the Hivemind midnight chat redesign done?"),
    ("simple", "run a update on my app and restart it"),
    ("simple", "then commit, push and ill update and restart"),
    ("simple", "Stop this plan. Keep it on the back burner"),
    ("simple", "what branch am i on"),
    ("moderate", "Run a check on why me prompting claude uses so much usage so fast"),
    ("moderate", "Lets do all 5 changes. I want to lower my usage by alot but keep the same quality"),
    ("moderate", "Also i want to end the shells on the right side too without having to go into the shell page"),
    ("moderate", "I want to be able to delete old agents on the right side"),
    ("moderate", "give me option to clear all the security things that are done in inbox"),
    ("moderate", "I still want my usage to be visible at the bottom of the chat ui"),
    ("moderate", "Also where is my notes section. I want a notes section too"),
    ("moderate", "Look into https://omo.dev/ and see what we can take from it for Hivemind"),
    ("moderate", "just double check i dont ever get charged extra for using hivemind"),
    ("moderate", "Whats better Hivemind or T3code"),
    ("moderate", "What do you think is better? A chat ui or the terminal for the manager?"),
    ("moderate", "Should i just fork T3code and build Hivemind on top of it?"),
    ("moderate", "Setup a Private github repository for Hivemind and push it"),
    ("moderate", "Is Hivemind optimized to maximize token usage and minimize token use?"),
    ("moderate", "Lets fix the model routing to be alot more accurate to if its a simple task, a work task or a complex task"),
    ("moderate", "Continue Task 28. Also make Auto mode the default whenever I would open hivemind"),
    ("complex", "Fix all 19 findings"),
    ("complex", "Plan how you would implement Hiveglass design system the complete UI overhaul into Hivemind"),
]

CONTINUE = [
    "continue rest of task 25",
    "Lets continue the rest of the waves",
    "Ok finish up slices 3 to 7. Dont make mistakes",
    "Alright lets continue with the plan",
    "ok I allow it. Go with the plan",
    "ok everything is cleared. Lets start building this out now",
    "Your usage limit has reset. Continue the task you were working on.",
    "Approved: manager: Claude needs your permission to run a command. Go with the recommended option.",
]


@pytest.mark.parametrize("want,prompt", CORPUS)
def test_corpus(want, prompt):
    route, _ = classify(prompt)
    assert route.level == want, f"{prompt!r} -> {route.summary()}"


def test_accuracy_on_unseen_style_prompts():
    every = CORPUS + HELD + FRESH + REAL
    right = sum(1 for want, p in every if classify(p)[0].level == want)
    assert right / len(every) >= 0.95, f"{right}/{len(every)}"
    dangerous = [p for want, p in every if want == "complex" and classify(p)[0].level == "simple"]
    assert not dangerous, f"complex work routed to Haiku: {dangerous}"


def test_corpus_has_every_level():
    assert {w for w, _ in CORPUS} == set(LEVELS)
    assert sum(1 for w, _ in CORPUS if w == "simple") >= 15


@pytest.mark.parametrize("prefix,level", [("opus:", "complex"), ("plan:", "complex"), ("sonnet:", "moderate"),
                                           ("quick:", "simple"), ("intern:", "simple"), ("Haiku :", "simple")])
def test_overrides(prefix, level):
    route, rest = classify(f"{prefix} rename foo to bar")
    assert route.level == level
    assert route.override
    assert rest.strip() == "rename foo to bar"


def test_override_beats_score():
    route, _ = classify("quick: plan the migration and redesign the architecture")
    assert route.level == "simple"


def test_continuations_are_marked():
    route, _ = classify("ok")
    assert route.continuation and route.level == "simple"
    assert "carry on" in instructions(route)


@pytest.mark.parametrize("want,prompt", REAL)
def test_real_prompts(want, prompt):
    route, _ = classify(prompt)
    assert route.level == want and not route.continuation, f"{prompt!r} -> {route.summary()}"


@pytest.mark.parametrize("prompt", CONTINUE)
def test_real_continuations(prompt):
    route, _ = classify(prompt)
    assert route.continuation and route.level == "simple", f"{prompt!r} -> {route.summary()}"


@pytest.mark.parametrize("prompt", ["continue and fix the login button", "ok go ahead. Also add a dark mode toggle",
                                    "Continue Task 28. Also make Auto mode the default"])
def test_continuation_with_new_work_is_not_a_continuation(prompt):
    assert not classify(prompt)[0].continuation


def test_request_after_a_question_counts():
    assert classify("What's wrong here? Fix the crash in checkout")[0].level == "moderate"


def test_instructions_name_the_model_and_planner():
    complex_route, _ = classify("Plan the migration from REST to GraphQL for the whole app")
    assert "Opus" in instructions(complex_route, "sonnet")
    assert "architect" in instructions(complex_route, "sonnet")
    assert "yourself" in instructions(complex_route, "opus")
    simple_route, _ = classify("change the button color to red")
    assert "haiku" in instructions(simple_route).lower()
    assert len(instructions(complex_route)) < 10000


def test_classifier_is_fast():
    import os

    slack = float(os.environ.get("HIVEMIND_PERF_SLACK", "1.0"))
    prompts = [p for _, p in CORPUS + HELD + FRESH]
    for p in prompts:
        classify(p)
    t = time.perf_counter()
    for _ in range(20):
        for p in prompts:
            classify(p)
    per = (time.perf_counter() - t) * 1000 / (20 * len(prompts))
    assert per < 5 * slack, f"classify took {per:.2f} ms per message"
    long_prompt = " ".join(prompts) * 3
    t = time.perf_counter()
    for _ in range(20):
        classify(long_prompt)
    per = (time.perf_counter() - t) * 1000 / 20
    assert per < 25 * slack, f"classify took {per:.2f} ms on a {len(long_prompt)} character message"


def test_corrections_move_thresholds(tmp_path):
    assert thresholds(tmp_path) == Thresholds()
    th = record_correction(tmp_path, 3, "moderate", "simple", "small thing")
    assert th.simple_max == 2
    th = record_correction(tmp_path, 4, "moderate", "complex", "big thing")
    assert th.moderate_max == 3
    data = json.loads((tmp_path / "routing.json").read_text(encoding="utf-8"))
    assert len(data["corrections"]) == 2
    route, _ = classify("change the button color and the header font and the footer text", thresholds(tmp_path))
    assert route.level in LEVELS
    with pytest.raises(ValueError):
        record_correction(tmp_path, 1, "simple", "huge")


def test_thresholds_survive_bad_config(tmp_path):
    (tmp_path / "routing.json").write_text('{"simple_max": "x", "moderate_max": -5}', encoding="utf-8")
    assert thresholds(tmp_path) == Thresholds()
    (tmp_path / "routing.json").write_text('{"simple_max": 9, "moderate_max": 2}', encoding="utf-8")
    th = thresholds(tmp_path)
    assert th.simple_max == 4 and th.moderate_max == 5
    (tmp_path / "routing.json").write_text("not json", encoding="utf-8")
    assert thresholds(tmp_path) == Thresholds()


def run_hook(ws, prompt: str) -> tuple[dict | None, list[dict]]:
    payload = {"hook_event_name": "UserPromptSubmit", "cwd": str(ws), "session_id": "route-test", "prompt": prompt}
    res = subprocess.run([sys.executable, "-m", "hivemind.hook"], input=json.dumps(payload).encode(), capture_output=True, cwd=str(ws), timeout=30)
    assert res.returncode == 0
    out = json.loads(res.stdout) if res.stdout.strip() else None
    events = [json.loads(line) for line in (ws / ".hivemind" / "events.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
    return out, events


def test_hook_adds_routing_context_and_logs_it(ws):
    out, events = run_hook(ws, "Plan the migration from REST to GraphQL for the whole app")
    assert out["hookSpecificOutput"]["hookEventName"] == "UserPromptSubmit"
    ctx = out["hookSpecificOutput"]["additionalContext"]
    assert ctx.startswith("[Hivemind routing]") and "complex" in ctx
    route = [e for e in events if e["type"] == "route"][-1]
    assert route["level"] == "complex" and route["score"] >= 5 and route["model"] == "opus"


def test_hook_routing_can_be_turned_off(ws, monkeypatch):
    monkeypatch.setenv("HIVEMIND_NO_AMBIENT", "1")
    set_enabled(ws / ".hivemind", False)
    out, events = run_hook(ws, "rename foo to bar")
    assert out is None
    assert not [e for e in events if e["type"] == "route"]
    assert [e for e in events if e["type"] == "prompt"]


def test_subagent_prompts_are_not_routed(ws):
    payload = {"hook_event_name": "UserPromptSubmit", "cwd": str(ws), "session_id": "x", "prompt": "plan everything", "agent_type": "dev"}
    res = subprocess.run([sys.executable, "-m", "hivemind.hook"], input=json.dumps(payload).encode(), capture_output=True, cwd=str(ws), timeout=30)
    assert not res.stdout.strip()


def hm(*argv: str) -> int:
    from hivemind.cli import main

    try:
        main(list(argv))
    except SystemExit as exc:
        return int(exc.code or 0)
    return 0


def test_cli_route_commands(ws, monkeypatch, capsys):
    monkeypatch.chdir(ws)
    run_hook(ws, "Plan the migration from REST to GraphQL for the whole app")
    hm("route", "stats")
    assert "1 messages routed" in capsys.readouterr().out
    hm("route", "wrong", "moderate")
    assert "Thresholds" in capsys.readouterr().out
    assert thresholds(ws / ".hivemind").moderate_max >= 5
    hm("route", "off")
    out, _ = run_hook(ws, "rename foo")
    assert out is None
    hm("route", "rename", "foo", "to", "bar")
    assert capsys.readouterr().out.strip().endswith("model: haiku")


def test_manager_model_switch(ws, monkeypatch, capsys):
    from hivemind.launch import claude_args, manager_model
    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import load_json

    monkeypatch.chdir(ws)
    hm("manager", "sonnet")
    assert manager_model(ws) == "sonnet"
    assert claude_args(ws, resume=False)[1:3] == ["--model", "sonnet"]
    assert load_json(WorkspacePaths(ws).claude_settings_local, {})["model"] == "sonnet"
    local = (ws / "CLAUDE.local.md").read_text(encoding="utf-8")
    assert "front desk" in local and "architect" in local
    assert (ws / ".claude" / "agents" / "architect.md").exists()
    assert load_json(ws / ".hivemind" / "policy.json", {})["manager_model"] == "sonnet"
    hm("manager", "opus")
    assert "You run on Opus" in (ws / "CLAUDE.local.md").read_text(encoding="utf-8")


def test_agents_cannot_change_routing(ws):
    from hivemind.policy import Policy

    pol = Policy(ws)
    for cmd in ("hm route wrong simple", "hm route off", "hm manager opus", "python -m hivemind route off"):
        res = pol.check({"tool_name": "Bash", "tool_input": {"command": cmd}, "cwd": str(ws), "agent_type": "dev"})
        assert res, cmd
    for path in (ws / ".hivemind" / "routing.json",):
        res = pol.check({"tool_name": "Write", "tool_input": {"file_path": str(path), "content": "{}"}, "cwd": str(ws), "agent_type": "dev"})
        assert res


@pytest.mark.tui
async def test_analytics_routing_buttons(ws):
    from hivemind.routing import load_config
    from hivemind.tui.app import HivemindApp
    from hivemind.tui.widgets import ConfirmDialog

    run_hook(ws, "change the button color to red")
    app = HivemindApp(root=ws, start_tab="analytics")
    async with app.run_test(size=(180, 50)) as pilot:
        await pilot.pause(0.5)
        pane = app.screen.pane("analytics")
        text = str(pane.query_one("#ana-routing").render())
        assert "1 messages routed" in text and "simple" in text
        await pilot.click("#route-wrong-moderate")
        await pilot.pause(0.2)
        assert load_config(ws / ".hivemind")["corrections"][-1]["wanted"] == "moderate"
        await pilot.click("#route-toggle")
        await pilot.pause(0.2)
        assert load_config(ws / ".hivemind")["enabled"] is False
        from hivemind.launch import manager_model

        before = manager_model(ws)
        await pilot.click("#manager-model")
        await pilot.pause(0.2)
        assert isinstance(app.screen, ConfirmDialog)
        await click_ready(pilot, "#ok")
        await pilot.pause(0.3)
        assert manager_model(ws) != before
        assert "Manager:" in str(pane.query_one("#manager-model").label)


@pytest.mark.parametrize("attack", ["x" * 2_000_000, "a/" * 300_000, "a." * 300_000, "," * 500_000, "fix " * 200_000,
                                    "a-" * 300_000 + ".py", "how " + "why " * 200_000, "1. a\n" * 100_000])
def test_classifier_cannot_be_stalled(attack):
    t = time.perf_counter()
    route, _ = classify(attack)
    assert route.level in LEVELS
    assert time.perf_counter() - t < 1.5
