from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from hivemind import actions, budget, filelock
from hivemind.paths import WorkspacePaths
from hivemind.policy import set_front_value
from hivemind.registry import find_entry
from hivemind.server.app import create_app
from hivemind.store.files import load_json, load_task, load_team
from hivemind.workflow import sync_snapshot

TOKEN = "t" * 40


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def hold_foreign(root: Path, name: str) -> Path:
    lock = filelock.workspace_lock_path(root, name)
    lock.parent.mkdir(parents=True, exist_ok=True)
    lock.write_bytes(b"someone else")
    return lock


def agent_edit(path: Path, status: str) -> None:
    path.write_text(set_front_value(path.read_text(encoding="utf-8"), "status", status), encoding="utf-8", newline="\n")


def test_busy_tasks_lock_returns_409(client, ws, slug):
    t = actions.create_task(ws, "busy", kind="quick")
    hold_foreign(ws, "tasks")
    start = time.monotonic()
    r = client.post(f"/api/ws/{slug}/tasks/{t.id}/approve-plan")
    assert r.status_code == 409
    assert "busy" in r.json()["detail"]
    assert time.monotonic() - start < 4.5
    assert load_task(WorkspacePaths(ws), t.id).plan_approved is not True


def test_user_action_is_not_reverted_by_a_concurrent_sync(ws):
    ids = [actions.create_task(ws, f"t{i}", kind="quick").id for i in range(20)]
    stop = threading.Event()

    def loop() -> None:
        for _ in range(200):
            if stop.is_set():
                return
            sync_snapshot(ws, "agent")

    th = threading.Thread(target=loop)
    th.start()
    try:
        for tid in ids:
            actions.approve_plan(ws, tid)
    finally:
        stop.set()
        th.join(timeout=30)
    sync_snapshot(ws, "agent")
    for tid in ids:
        task = load_task(WorkspacePaths(ws), tid)
        assert task.plan_approved is True
        assert "workflow: reverted" not in task.sections.get("Log", "")


def test_user_click_never_blesses_an_illegal_agent_edit(ws):
    paths = WorkspacePaths(ws)
    first = actions.create_task(ws, "first", kind="quick")
    second = actions.create_task(ws, "second", kind="quick")
    sync_snapshot(ws, "agent")
    agent_edit(Path(first.path), "done")
    actions.move_task(ws, first.id, "planning")
    task = load_task(paths, first.id)
    assert task.status == "planning"
    assert "workflow: reverted" in task.sections.get("Log", "")
    snap = json.loads((paths.hm / "taskstate.json").read_text(encoding="utf-8"))
    assert snap[Path(first.path).name]["status"] == "planning"

    agent_edit(Path(second.path), "done")
    actions.add_user_note(ws, second.id, "hello")
    task = load_task(paths, second.id)
    assert task.status == "backlog"
    assert "hello" in task.sections.get("User notes", "")
    assert snap_status(paths, Path(second.path).name) == "backlog"


def snap_status(paths: WorkspacePaths, name: str) -> str:
    return json.loads((paths.hm / "taskstate.json").read_text(encoding="utf-8"))[name]["status"]


def test_task_edit_nested_lock_does_not_deadlock(ws):
    t = actions.create_task(ws, "nested", kind="quick")
    errors: list[BaseException] = []

    def run() -> None:
        try:
            actions.move_task(ws, t.id, "planning")
        except BaseException as exc:
            errors.append(exc)

    th = threading.Thread(target=run)
    th.start()
    th.join(timeout=5)
    assert not th.is_alive()
    assert not errors
    assert not filelock.workspace_lock_path(ws, "tasks").exists()
    assert load_task(WorkspacePaths(ws), t.id).status == "planning"


def test_approve_plan_survives_an_agent_task_log(ws, monkeypatch):
    from hivemind.cli import main

    t = actions.create_task(ws, "plan me", kind="dev")
    actions.approve_plan(ws, t.id)
    monkeypatch.chdir(ws)
    monkeypatch.setenv("HIVEMIND_AGENT", "manager")
    with pytest.raises(SystemExit) as exc:
        main(["task", "log", str(t.id), "note"])
    assert exc.value.code == 0
    task = load_task(WorkspacePaths(ws), t.id)
    assert task.plan_approved is True
    assert "manager: note" in task.sections["Log"]


def test_task_show_reports_bad_front_matter(ws, monkeypatch, capsys):
    from hivemind.cli import main

    t = actions.create_task(ws, "broken", kind="quick")
    Path(t.path).write_text("---\n- title: x\n---\n", encoding="utf-8")
    monkeypatch.chdir(ws)
    with pytest.raises(SystemExit) as exc:
        main(["task", "show", str(t.id)])
    assert exc.value.code == 2
    assert f"Task {t.id}: {Path(t.path).name}: front matter is not a mapping" in capsys.readouterr().err


def test_task_log_reports_busy(ws, monkeypatch, capsys):
    from hivemind.cli import main

    t = actions.create_task(ws, "busy log", kind="quick")
    hold_foreign(ws, "tasks")
    monkeypatch.chdir(ws)
    with pytest.raises(SystemExit) as exc:
        main(["task", "log", str(t.id), "note"])
    assert exc.value.code == 2
    assert actions.BUSY in capsys.readouterr().err


SCRIPT = """
import sys
from hivemind.cli import main
for i in range(10):
    try:
        main(["task", "log", sys.argv[1], f"line {sys.argv[2]}-{i}"])
    except SystemExit as exc:
        if exc.code:
            raise
"""


def test_concurrent_task_logs_keep_every_line(ws):
    t = actions.create_task(ws, "many logs", kind="quick")
    env = {**os.environ, "HIVEMIND_AGENT": "manager"}
    procs = [subprocess.Popen([sys.executable, "-c", SCRIPT, str(t.id), str(n)], cwd=str(ws), env=env) for n in range(6)]
    for p in procs:
        assert p.wait(timeout=120) == 0
    log = load_task(WorkspacePaths(ws), t.id).sections["Log"]
    for n in range(6):
        for i in range(10):
            assert f"line {n}-{i}" in log


def test_control_updates_do_not_lose_each_other(ws):
    agents = [a.id for a in load_team(WorkspacePaths(ws)).agents]
    subs = [f"sub:agent{i}x" for i in range(5)]
    jobs = [(actions.set_agent_paused, aid, True) for aid in agents] + [(actions.stop_subagent, s, s) for s in subs]
    with ThreadPoolExecutor(len(jobs)) as pool:
        for f in [pool.submit(fn, ws, *args) for fn, *args in jobs]:
            f.result()
    state = load_json(WorkspacePaths(ws).state, {})
    for aid in agents:
        assert state["agents"][aid]["paused"] is True
    for s in subs:
        assert s.removeprefix("sub:") in state["stopped_agents"]


def test_busy_state_lock_is_an_action_error(ws, monkeypatch):
    hold_foreign(ws, "state")
    monkeypatch.setattr(filelock, "USER_WAIT_S", 0.2)
    with pytest.raises(actions.ActionError, match="busy"):
        actions.stop_run(ws)


def test_server_create_task_uses_the_lock(client, ws, slug):
    def post(title: str) -> dict:
        r = client.post(f"/api/ws/{slug}/tasks", json={"title": title, "kind": "quick"})
        assert r.status_code == 201
        return r.json()

    with ThreadPoolExecutor(2) as pool:
        made = list(pool.map(post, ["one", "two"]))
    assert made[0]["id"] != made[1]["id"]
    assert sync_snapshot(ws, "agent") == []
    for m in made:
        assert "workflow: reverted" not in load_task(WorkspacePaths(ws), m["id"]).sections.get("Log", "")


def test_server_create_task_busy_is_409(client, ws, slug, monkeypatch):
    hold_foreign(ws, "tasks")
    monkeypatch.setattr(filelock, "USER_WAIT_S", 0.2)
    r = client.post(f"/api/ws/{slug}/tasks", json={"title": "blocked", "kind": "quick"})
    assert r.status_code == 409
    assert "busy" in r.json()["detail"]


def test_mcp_log_task_respects_the_lock(ws):
    from hivemind.mcpserver import HivemindMCP, ToolError

    t = actions.create_task(ws, "mcp", kind="quick")
    hold_foreign(ws, "tasks")
    with pytest.raises(ToolError, match="busy"):
        HivemindMCP(cwd=ws).tool_log_task({"id": t.id, "text": "hello"})


def test_budget_report_survives_non_utf8_claude_md(ws):
    (ws / "CLAUDE.md").write_bytes(b"\xff\xfe bad")
    items = budget.report(ws)
    assert any(i.kind == "claude_md" for i in items)


def test_global_flags_only_before_the_subcommand():
    from hivemind.cli import _global_flags

    assert _global_flags(["--plain", "--theme", "dark", "task", "list"]) == (True, "dark", ["task", "list"])
    assert _global_flags(["task", "log", "1", "--plain"]) == (False, None, ["task", "log", "1", "--plain"])
