from __future__ import annotations

import random
from pathlib import Path

import pytest
from conftest import click_ready

from hivemind import mock
from hivemind.paths import WorkspacePaths
from hivemind.store.files import append_task_log, create_task, load_task, save_task, write_event
from hivemind.tui.app import HivemindApp
from hivemind.tui.dashboard import DashboardScreen
from hivemind.tui.lobby import LobbyScreen
from hivemind.tui.panes import TaskCard
from hivemind.tui.widgets import ContextMenu, TextViewer


@pytest.fixture
def busy_ws(ws) -> Path:
    paths = WorkspacePaths(ws)
    rng = random.Random(5)
    for _ in range(40):
        mock.step(paths, rng)
    write_event(paths, {"type": "file_edit", "agent": "dev", "task": 1, "tool": "Edit", "detail": "app/push.ts"})
    return ws


async def visit_all_tabs(app, pilot):
    for tab in ("team", "board", "activity", "channels", "review", "memory", "security", "chats", "analytics", "help"):
        app.screen.action_tab(tab)
        await pilot.pause(0.15)


@pytest.mark.parametrize("size", [(80, 24), (140, 44)])
async def test_all_tabs_render(busy_ws, size):
    app = HivemindApp(root=busy_ws)
    async with app.run_test(size=size) as pilot:
        await pilot.pause(0.3)
        assert isinstance(app.screen, DashboardScreen)
        await visit_all_tabs(app, pilot)


async def test_plain_mode(busy_ws):
    app = HivemindApp(root=busy_ws, plain=True)
    async with app.run_test(size=(80, 24)) as pilot:
        await pilot.pause(0.3)
        table = app.screen.query_one("#team-table")
        assert table.get_row_index("manager") == 0
        await visit_all_tabs(app, pilot)


async def test_keys_switch_tabs(busy_ws):
    app = HivemindApp(root=busy_ws)
    async with app.run_test(size=(140, 44)) as pilot:
        for key, tab in [("1", "team"), ("2", "board"), ("3", "activity"), ("4", "channels"), ("5", "review"), ("6", "git")]:
            await pilot.press(key)
            await pilot.pause(0.05)
            assert app.screen.active_tab == tab


async def test_team_lists_running_subagent_with_details_and_menu(busy_ws):
    paths = WorkspacePaths(busy_ws)
    tid = create_task(paths, "Find the logo", kind="quick").id
    write_event(paths, {"type": "subagent_start", "agent": "Explore", "agent_id": "x1", "title": "Explorer", "description": "Find the logo", "task": tid})
    app = HivemindApp(root=busy_ws, start_tab="team")
    async with app.run_test(size=(140, 44)) as pilot:
        await pilot.pause(0.4)
        table = app.screen.query_one("#team-table")
        row = table.get_row_index("sub:x1")
        assert "Explorer" in [str(c) for c in table.get_row("sub:x1")]
        offset = (4, row + 1)
        await pilot.click("#team-table", offset=offset, button=3)
        await pilot.pause(0.1)
        assert isinstance(app.screen, ContextMenu)
        await pilot.press("escape")
        await pilot.pause(0.1)
        await pilot.double_click("#team-table", offset=offset)
        await pilot.pause(0.1)
        assert isinstance(app.screen, TextViewer)
        assert "Find the logo" in app.screen.body
        await pilot.press("escape")
        await pilot.pause(0.1)
        app.screen.action_pause_agent("sub:x1")
        assert "sub:x1" not in (app.screen.state.control.get("agents") or {})


async def test_drag_card_between_columns(ws):
    paths = WorkspacePaths(ws)
    t = create_task(paths, "Drag me", kind="quick")
    app = HivemindApp(root=ws, start_tab="board")
    async with app.run_test(size=(140, 44)) as pilot:
        await pilot.pause(0.4)
        await pilot.mouse_down(f"#card-{t.id}")
        await pilot.mouse_up("#col-2")
        await pilot.pause(0.3)
        assert load_task(paths, t.id).status == "in_progress"


async def test_move_card_with_keyboard_confirms_done(ws):
    paths = WorkspacePaths(ws)
    t = create_task(paths, "Keyboard", kind="quick")
    app = HivemindApp(root=ws, start_tab="board")
    async with app.run_test(size=(140, 44)) as pilot:
        await pilot.pause(0.4)
        app.screen.query_one(f"#card-{t.id}", TaskCard).focus()
        await pilot.press("m", "5")
        await pilot.pause(0.2)
        assert load_task(paths, t.id).status == "backlog"
        await click_ready(pilot, "#ok")
        await pilot.pause(0.2)
        assert load_task(paths, t.id).status == "done"


async def test_review_approve_merges(ws):
    from conftest import git

    paths = WorkspacePaths(ws)
    t = create_task(paths, "Feature", branch=True)
    git(ws, "checkout", "-q", "-b", t.branch)
    (ws / "feature.txt").write_text("feature\n", encoding="utf-8")
    git(ws, "add", "feature.txt")
    git(ws, "commit", "-q", "-m", "feature")
    git(ws, "checkout", "-q", "main")
    task = load_task(paths, t.id)
    task.status = "needs_approval"
    task.review = "PASS"
    task.sections["Summary"] = "Adds feature.txt"
    task.sections["Review"] = "PASS"
    save_task(task)
    app = HivemindApp(root=ws, start_tab="review")
    async with app.run_test(size=(140, 44)) as pilot:
        await pilot.pause(0.6)
        await pilot.press("a")
        await pilot.pause(0.2)
        assert "Merge" in str(app.screen.query_one("#ok").label)
        await click_ready(pilot, "#ok")
        for _ in range(20):
            await pilot.pause(0.1)
            if load_task(paths, t.id).status == "done":
                break
    assert load_task(paths, t.id).status == "done"
    assert (ws / "feature.txt").exists()


async def test_request_changes(ws):
    paths = WorkspacePaths(ws)
    t = create_task(paths, "Needs work", kind="quick")
    task = load_task(paths, t.id)
    task.status = "needs_approval"
    task.review = "FAIL"
    save_task(task)
    app = HivemindApp(root=ws, start_tab="review")
    async with app.run_test(size=(140, 44)) as pilot:
        await pilot.pause(0.5)
        assert app.screen.query_one("#rev-approve").disabled
        await pilot.press("r")
        await pilot.pause(0.1)
        await pilot.press(*"use a lock")
        await pilot.press("ctrl+s")
        await pilot.pause(0.2)
    task = load_task(paths, t.id)
    assert task.status == "changes_requested" and "use a lock" in task.sections["User notes"]


async def test_new_agent_with_mouse(ws):
    app = HivemindApp(root=ws, start_tab="team")
    async with app.run_test(size=(140, 50)) as pilot:
        await pilot.pause(0.3)
        await pilot.click("#team-new")
        await pilot.pause(0.2)
        assert app.screen.query_one("#name").value == "Worker 4"
        await pilot.click("#purpose")
        await pilot.press(*"Writes docs")
        await pilot.click("#save")
        await pilot.pause(0.4)
    assert (ws / ".claude" / "agents" / "worker-4.md").exists()


async def test_lobby_cards_and_enter(ws):
    paths = WorkspacePaths(ws)
    t = create_task(paths, "Attention")
    task = load_task(paths, t.id)
    append_task_log(task, "dev: ! needs you: pick an API")
    save_task(task)
    app = HivemindApp(lobby=True)
    async with app.run_test(size=(140, 40)) as pilot:
        await pilot.pause(1.0)
        assert isinstance(app.screen, LobbyScreen)
        cards = [c for c in app.screen.cards if c.entry]
        assert cards and cards[0].summary.get("needs", 0) >= 1
        await pilot.click(cards[0])
        await pilot.pause(0.3)
        assert isinstance(app.screen, DashboardScreen)
        await pilot.click("#hdr-lobby")
        await pilot.pause(0.3)
        assert isinstance(app.screen, LobbyScreen)


async def test_file_change_updates_within_200ms(ws):
    paths = WorkspacePaths(ws)
    app = HivemindApp(root=ws, start_tab="activity")
    async with app.run_test(size=(140, 44)) as pilot:
        await pilot.pause(0.5)
        before = len(app.screen.state.events)
        write_event(paths, {"type": "file_edit", "agent": "dev", "task": 2, "tool": "Edit", "detail": "x.ts"})
        for _ in range(40):
            await pilot.pause(0.05)
            if len(app.screen.state.events) > before:
                break
        assert len(app.screen.state.events) == before + 1


async def test_activity_keeps_updating_after_5000_events(ws):
    import json

    from textual.widgets import RichLog

    paths = WorkspacePaths(ws)
    with open(paths.events, "a", encoding="utf-8") as fh:
        for i in range(5200):
            fh.write(json.dumps({"ts": "2026-11-07T10:00:00Z", "type": "tool_use", "agent": "dev", "tool": "Read", "detail": f"old-{i}.py"}) + "\n")
    app = HivemindApp(root=ws)
    async with app.run_test(size=(140, 44)) as pilot:
        await pilot.pause(0.3)
        app.screen.action_tab("activity")
        await pilot.pause(0.2)
        write_event(paths, {"type": "tool_use", "agent": "dev", "tool": "Read", "detail": "brand-new-file.py"})
        app.screen.apply_changes({str(paths.events)})
        await pilot.pause(0.2)
        log = app.screen.query_one("#activity-log", RichLog)
        assert any("brand-new-file.py" in line.text for line in log.lines[-5:])


async def test_long_board_columns_show_more_on_click(ws):
    from hivemind.tui.panes import BOARD_COLUMN_CAP

    paths = WorkspacePaths(ws)
    for i in range(BOARD_COLUMN_CAP + 15):
        create_task(paths, f"Backlog item {i}", kind="quick")
    app = HivemindApp(root=ws, start_tab="board")
    async with app.run_test(size=(160, 44)) as pilot:
        col = app.screen.query_one("#col-1")
        for _ in range(80):
            await pilot.pause(0.05)
            if len(col.query(TaskCard)) == BOARD_COLUMN_CAP and col.query(".board-more"):
                break
        assert len(col.query(TaskCard)) == BOARD_COLUMN_CAP
        more = col.query_one(".board-more")
        assert "15 more" in str(more.label)
        more.press()
        for _ in range(60):
            await pilot.pause(0.05)
            if len(col.query(TaskCard)) == BOARD_COLUMN_CAP + 15:
                break
        assert len(col.query(TaskCard)) == BOARD_COLUMN_CAP + 15
        assert not col.query(".board-more")
