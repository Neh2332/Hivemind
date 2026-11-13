from __future__ import annotations

import json
import subprocess
import sys
import time

import pytest

from hivemind import live
from hivemind.store.models import Event
from hivemind.titles import title_for


@pytest.mark.parametrize("agent_type,description,want", [
    ("Explore", "Find Hivemind logo", "Explorer"),
    ("Explore", "Find the submit button component", "Explorer"),
    ("general-purpose", "Change the submit button color", "Front-end Developer"),
    ("general-purpose", "Fix the crash when saving", "Debugger"),
    ("general-purpose", "Write tests for the parser", "Test Engineer"),
    ("general-purpose", "Update the README setup steps", "Docs Writer"),
    ("general-purpose", "Add a users API endpoint", "Back-end Developer"),
    ("general-purpose", "Security Reviewer: check the login flow", "Security Reviewer"),
    ("general-purpose", "Front-end Developer: make the header bold", "Front-end Developer"),
    ("general-purpose", "", "Assistant"),
    ("intern", "Rename foo to bar", "Intern"),
    ("Plan", "Design the billing system", "Planner"),
    ("my-custom-agent", "", "My Custom Agent"),
])
def test_titles(agent_type, description, want):
    assert title_for(agent_type, description) == want


def test_team_agents_and_workers_get_role_titles(ws):
    from hivemind import workers

    w = workers.spawn(ws, "Front-end Developer", "Make the logo bigger")
    assert title_for(w.id, "", "", ws) == "Front-end Developer"
    (ws / ".hivemind" / "policy.json").write_text(json.dumps({"agents": {"dev": {"role": "developer"}}}), encoding="utf-8")
    assert title_for("dev-deep", "", "", ws) == "Developer (planning)"
    assert title_for("dev", "Fix the failing login test", "", ws) == "Test Engineer"


def ev(ts: float, etype: str, agent: str = "manager", **extra) -> Event:
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts))
    return Event(ts=stamp, type=etype, agent=agent, detail=extra.pop("detail", ""), tool=extra.pop("tool", ""), extra=extra)


def test_live_agents_lifecycle():
    now = time.time()
    assert live.live_agents([], now) == []
    events = [ev(now - 30, "prompt", detail="find the logo")]
    names = [a.title for a in live.live_agents(events, now)]
    assert names == ["Manager"]
    events += [
        ev(now - 25, "subagent_start", "Explore", agent_id="a1", title="Explorer", description="Find Hivemind logo"),
        ev(now - 24, "subagent_start", "Explore", agent_id="a2", title="Explorer", description="Find the docs"),
        ev(now - 20, "tool_use", "Explore", agent_id="a1", tool="Glob", detail="**/*logo*"),
    ]
    agents = live.live_agents(events, now)
    assert [a.title for a in agents] == ["Manager", "Explorer", "Explorer"]
    assert agents[1].description == "Find Hivemind logo" and "logo" in agents[1].activity
    assert agents[2].activity == ""
    events.append(ev(now - 3, "subagent_stop", "Explore", agent_id="a1", detail="Found assets/hivemind-logo.png"))
    agents = live.live_agents(events, now)
    assert [a.status for a in agents] == ["working", "done", "working"]
    later = live.live_agents(events, now + live.DONE_LINGER_S + 1)
    assert [a.key for a in later] == ["manager", "sub:a2"]
    gone = live.live_agents(events, now + live.STALE_SUBAGENT_S + 60)
    assert gone == []


def test_manager_leaves_when_idle():
    now = time.time()
    events = [ev(now - live.MANAGER_IDLE_S - 60, "prompt")]
    assert live.live_agents(events, now) == []


def run_hook(ws, payload: dict) -> subprocess.CompletedProcess:
    payload = {"cwd": str(ws), "session_id": "live-test", **payload}
    return subprocess.run([sys.executable, "-m", "hivemind.hook"], input=json.dumps(payload).encode(), capture_output=True, cwd=str(ws), timeout=30)


def logo_session(ws) -> None:
    run_hook(ws, {"hook_event_name": "UserPromptSubmit", "prompt": "find the hivemind logo"})
    run_hook(ws, {"hook_event_name": "PreToolUse", "tool_name": "Agent",
                  "tool_input": {"subagent_type": "Explore", "description": "Find Hivemind logo", "prompt": "Search the repo for the logo image"}})
    run_hook(ws, {"hook_event_name": "SubagentStart", "agent_type": "Explore", "agent_id": "agent-77"})
    run_hook(ws, {"hook_event_name": "PreToolUse", "agent_type": "Explore", "agent_id": "agent-77", "tool_name": "Glob", "tool_input": {"pattern": "**/*logo*"}})
    run_hook(ws, {"hook_event_name": "PostToolUse", "agent_type": "Explore", "agent_id": "agent-77", "tool_name": "Glob",
                  "tool_input": {"pattern": "**/*logo*"}, "tool_response": {}})


def test_hook_titles_a_real_subagent_flow(ws):
    logo_session(ws)
    events = [json.loads(x) for x in (ws / ".hivemind" / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    delegate = next(e for e in events if e["type"] == "delegate")
    assert delegate["title"] == "Explorer" and delegate["description"] == "Find Hivemind logo"
    start = next(e for e in events if e["type"] == "subagent_start")
    assert start["agent_id"] == "agent-77" and start["title"] == "Explorer" and start["description"] == "Find Hivemind logo"
    tool = next(e for e in events if e["type"] == "tool_use" and e["agent"] == "Explore")
    assert tool["agent_id"] == "agent-77"
    rt = json.loads((ws / ".hivemind" / "runtime.json").read_text(encoding="utf-8"))
    assert rt["pending_titles"] == [] and rt["agent_titles"]["agent-77"] == "Explorer"
    run_hook(ws, {"hook_event_name": "SubagentStop", "agent_type": "Explore", "agent_id": "agent-77", "last_assistant_message": "Found it at assets/hivemind-logo.png"})
    events = [json.loads(x) for x in (ws / ".hivemind" / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    stop = next(e for e in events if e["type"] == "subagent_stop")
    assert stop["title"] == "Explorer"


def test_parallel_subagents_of_one_type_keep_their_own_titles(ws):
    for desc in ("Front-end Developer: change the button", "Test Engineer: add parser tests"):
        run_hook(ws, {"hook_event_name": "PreToolUse", "tool_name": "Agent", "tool_input": {"subagent_type": "general-purpose", "description": desc, "prompt": "x"}})
    run_hook(ws, {"hook_event_name": "SubagentStart", "agent_type": "general-purpose", "agent_id": "g1"})
    run_hook(ws, {"hook_event_name": "SubagentStart", "agent_type": "general-purpose", "agent_id": "g2"})
    from hivemind.state import WorkspaceState

    st = WorkspaceState(ws)
    st.reload()
    titles = {a.id: a.name for a in st.live_agents()}
    assert titles == {"manager": "Manager", "sub:g1": "Front-end Developer", "sub:g2": "Test Engineer"}


@pytest.mark.tui
async def test_team_tab_shows_subagents_only_while_they_work(ws):
    from hivemind.tui.app import HivemindApp

    app = HivemindApp(root=ws, start_tab="team")
    async with app.run_test(size=(160, 44)) as pilot:
        await pilot.pause(0.4)
        table = app.screen.query_one("#team-table")

        def subagents() -> list[str]:
            keys = [str(table.coordinate_to_cell_key((r, 0)).row_key.value) for r in range(table.row_count)]
            return [k for k in keys if k.startswith("sub:")]

        assert subagents() == []
        logo_session(ws)
        for _ in range(60):
            await pilot.pause(0.05)
            if subagents():
                break
        assert subagents() == ["sub:agent-77"]
        assert "Explorer" in [str(c) for c in table.get_row("sub:agent-77")]
        app.screen.agent_details("sub:agent-77")
        await pilot.pause(0.3)
        assert "Find Hivemind logo" in app.screen.body


def test_mcp_reports_who_is_working(ws):
    from hivemind.mcpserver import HivemindMCP

    s = HivemindMCP(cwd=ws)

    def call(name):
        return s.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": {}}})["result"]["content"][0]["text"]

    assert "nobody" in call("working_now")
    logo_session(ws)
    now = call("working_now")
    assert "Manager" in now and "Explorer [Explore] working on Find Hivemind logo" in now
    assert "Explorer" in call("overview")
    tools = s.handle({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})["result"]["tools"]
    entry = next(t for t in tools if t["name"] == "working_now")
    assert entry["annotations"]["readOnlyHint"] is True


@pytest.mark.tui
async def test_new_workspace_wizard_has_no_template(tmp_path):
    from textual.widgets import Select

    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import load_team
    from hivemind.tui.app import HivemindApp
    from hivemind.tui.lobby import NewWorkspaceWizard

    app = HivemindApp(lobby=True)
    async with app.run_test(size=(160, 50)) as pilot:
        await pilot.pause(0.3)
        await pilot.click("#lobby-new")
        await pilot.pause(0.3)
        wiz = app.screen
        assert isinstance(wiz, NewWorkspaceWizard)
        assert not wiz.query("#wiz-template")
        assert "Template" not in " ".join(str(lbl.render()) for lbl in wiz.query("Label"))
        assert {s.id for s in wiz.query(Select)} == {"wiz-icon", "wiz-color"}
        folder = tmp_path / "Fresh"
        wiz.query_one("#wiz-name").value = "Fresh"
        wiz.query_one("#wiz-folder").value = str(folder)
        await pilot.click("#create")
        for _ in range(60):
            await pilot.pause(0.05)
            if (folder / ".hivemind" / "team.yaml").exists():
                break
        await pilot.pause(0.3)
    assert load_team(WorkspacePaths(folder)).agents == []


@pytest.mark.tui
async def test_logo_splash_at_start(tmp_path, monkeypatch):
    from hivemind.tui.about import SplashScreen
    from hivemind.tui.app import HivemindApp
    from hivemind.tui.chat import ui_prefs

    monkeypatch.delenv("HIVEMIND_NO_SPLASH")
    app = HivemindApp(lobby=True)
    async with app.run_test(size=(140, 44)) as pilot:
        await pilot.pause(0.3)
        assert isinstance(app.screen, SplashScreen)
        await pilot.press("space")
        await pilot.pause(0.2)
        assert not isinstance(app.screen, SplashScreen)
        app.toggle_splash()
    assert ui_prefs()["splash"] is False
    app = HivemindApp(lobby=True)
    async with app.run_test(size=(140, 44)) as pilot:
        await pilot.pause(0.3)
        assert not isinstance(app.screen, SplashScreen)


@pytest.mark.tui
async def test_splash_goes_away_by_itself(monkeypatch):
    from hivemind.tui import about
    from hivemind.tui.app import HivemindApp

    monkeypatch.delenv("HIVEMIND_NO_SPLASH")
    monkeypatch.setattr(about, "SPLASH_SECONDS", 0.3)
    app = HivemindApp(lobby=True)
    async with app.run_test(size=(140, 44)) as pilot:
        await pilot.pause(0.1)
        assert isinstance(app.screen, about.SplashScreen)
        await pilot.pause(0.6)
        assert not isinstance(app.screen, about.SplashScreen)


@pytest.mark.tui
async def test_opening_a_workspace_updates_generated_instructions(ws):
    from hivemind.gen.manager import END, START
    from hivemind.tui.app import HivemindApp

    (ws / ".claude" / "agents" / "architect.md").unlink()
    local = ws / "CLAUDE.local.md"
    head = START.split(" (")[0]
    text = local.read_text(encoding="utf-8")
    old_section = head + text.split(head, 1)[1].split(END, 1)[0] + END
    local.write_text(text.replace(old_section, START + "\nold instructions\n" + END), encoding="utf-8")
    app = HivemindApp(root=ws)
    async with app.run_test(size=(140, 44)) as pilot:
        for _ in range(140):
            await pilot.pause(0.05)
            if (ws / ".claude" / "agents" / "architect.md").exists() and "old instructions" not in local.read_text(encoding="utf-8"):
                break
    assert (ws / ".claude" / "agents" / "architect.md").exists()
    updated = local.read_text(encoding="utf-8")
    assert "old instructions" not in updated and "### Working now" in updated


def start_intern(ws, aid="int-1", background=True):
    run_hook(ws, {"hook_event_name": "UserPromptSubmit", "prompt": "where is the hivemind logo in my downloads?"})
    run_hook(ws, {"hook_event_name": "PreToolUse", "tool_name": "Agent",
                  "tool_input": {"subagent_type": "intern", "description": "Intern: find the logo in Downloads", "prompt": "x", "run_in_background": background}})
    run_hook(ws, {"hook_event_name": "SubagentStart", "agent_type": "intern", "agent_id": aid})
    run_hook(ws, {"hook_event_name": "PreToolUse", "agent_type": "intern", "agent_id": aid, "tool_name": "Glob", "tool_input": {"pattern": "*.png"}})


def live_now(ws, later: float = 0.0):
    from hivemind.state import WorkspaceState

    st = WorkspaceState(ws)
    st.reload()
    return {a.id: a.status for a in st.live_agents(now=time.time() + later)}


def test_taskstop_removes_a_killed_agent(ws):
    start_intern(ws)
    assert live_now(ws)["sub:int-1"] == "working"
    run_hook(ws, {"hook_event_name": "PostToolUse", "tool_name": "TaskStop", "tool_input": {"task_id": "int-1"}, "tool_response": {}})
    assert live_now(ws)["sub:int-1"] == "stopped"
    assert "sub:int-1" not in live_now(ws, live.DONE_LINGER_S + 1)


def test_task_notifications_end_agents_and_are_not_routed(ws):
    start_intern(ws)
    note = ("<task-notification>\n<task-id>int-1</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<status>killed</status>\n"
            "<summary>Agent was stopped</summary>\n</task-notification>")
    (ws / ".hivemind" / "state.json").write_text(json.dumps({"stopped": True}), encoding="utf-8")
    res = run_hook(ws, {"hook_event_name": "UserPromptSubmit", "prompt": note})
    assert not res.stdout.strip()
    events = [json.loads(x) for x in (ws / ".hivemind" / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    assert events[-2]["type"] == "subagent_stop" and events[-2]["outcome"] == "killed" and events[-2]["title"] == "Intern"
    assert events[-1]["type"] == "notice"
    assert not any(e["type"] == "route" and "task-notification" in e.get("detail", "") for e in events)
    assert json.loads((ws / ".hivemind" / "state.json").read_text(encoding="utf-8"))["stopped"] is True
    assert live_now(ws)["sub:int-1"] == "stopped"
    run_hook(ws, {"hook_event_name": "UserPromptSubmit", "prompt": "[Subagent hand-back] The text below is the final report"})
    assert not any(e["type"] == "prompt" and "hand-back" in e.get("detail", "")
                   for e in (json.loads(x) for x in (ws / ".hivemind" / "events.jsonl").read_text(encoding="utf-8").splitlines()))


def test_stop_run_and_session_end_clear_live_agents(ws):
    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import write_event

    start_intern(ws, "a1")
    write_event(WorkspacePaths(ws), {"type": "user_stop", "agent": "user", "detail": "stop requested"})
    assert live_now(ws)["sub:a1"] == "stopped"
    start_intern(ws, "a2")
    run_hook(ws, {"hook_event_name": "SessionEnd", "reason": "other"})
    assert live_now(ws).get("sub:a2") == "stopped"


@pytest.mark.tui
async def test_stop_this_agent_from_the_team_tab(ws):
    from hivemind.policy import Policy
    from hivemind.tui.app import HivemindApp
    from hivemind.tui.widgets import ContextMenu

    start_intern(ws, "slow-1")
    app = HivemindApp(root=ws, start_tab="team")
    async with app.run_test(size=(160, 44)) as pilot:
        await pilot.pause(0.5)
        dash = app.screen
        dash.agent_menu("sub:slow-1", 10, 10)
        await pilot.pause(0.2)
        menu = app.screen
        assert isinstance(menu, ContextMenu)
        menu.dismiss("kill")
        await pilot.pause(0.3)
        assert {a.id: a.status for a in dash.state.live_agents()}["sub:slow-1"] == "stopped"
    reason = Policy(ws).check({"tool_name": "Bash", "tool_input": {"command": "find ."}, "cwd": str(ws), "agent_type": "intern", "agent_id": "slow-1"})
    assert reason and "stopped this agent" in reason
    assert Policy(ws).check({"tool_name": "Bash", "tool_input": {"command": "ls"}, "cwd": str(ws), "agent_type": "intern", "agent_id": "other"}) is None


def test_intern_and_manager_rules_cover_fast_lookups(ws):
    intern = (ws / ".claude" / "agents" / "intern.md").read_text(encoding="utf-8")
    assert "Use the Glob and Grep tools, not shell `find`" in intern and "three quick searches" in intern
    local = (ws / "CLAUDE.local.md").read_text(encoding="utf-8")
    assert "stop the helper at once (TaskStop)" in local and "single Glob, Grep or Read" in local
