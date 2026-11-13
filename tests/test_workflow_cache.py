from __future__ import annotations

import json
import os
import time
from pathlib import Path

from conftest import run_hook

from hivemind import filelock, workflow
from hivemind.paths import WorkspacePaths
from hivemind.store.files import create_task, load_task


def age(path: Path, seconds: float = 10.0) -> None:
    t = time.time() - seconds
    os.utime(path, (t, t))


def snapshot(ws: Path) -> dict:
    return json.loads((ws / ".hivemind" / "taskstate.json").read_text(encoding="utf-8"))


def make_tasks(ws: Path, n: int) -> list:
    tasks = [create_task(WorkspacePaths(ws), f"Task {i}", kind="quick") for i in range(n)]
    for t in tasks:
        age(Path(t.path))
    return tasks


def test_unchanged_task_files_are_not_parsed(ws, monkeypatch):
    make_tasks(ws, 3)
    workflow.sync_snapshot(ws, actor="user")
    parsed, acquired = [], []
    real_parse, real_acquire = workflow.parse_front, filelock.acquire
    monkeypatch.setattr(workflow, "parse_front", lambda text: parsed.append(1) or real_parse(text))
    monkeypatch.setattr(filelock, "acquire", lambda *a, **k: acquired.append(1) or real_acquire(*a, **k))
    assert workflow.sync_snapshot(ws, actor="agent") == []
    assert parsed == [] and acquired == []
    assert not filelock.workspace_lock_path(ws, "tasks").exists()


def test_changed_file_is_parsed_and_reverted(ws):
    t = make_tasks(ws, 2)[0]
    workflow.sync_snapshot(ws, actor="user")
    path = Path(t.path)
    path.write_text(path.read_text(encoding="utf-8").replace("status: backlog", "status: done"), encoding="utf-8")
    age(path, 5)
    msgs = workflow.sync_snapshot(ws, actor="agent")
    assert msgs
    again = load_task(WorkspacePaths(ws), t.id)
    assert again.status == "backlog"
    assert any("workflow: reverted" in ln for ln in again.log_lines)


def test_fresh_files_are_not_trusted(ws, monkeypatch):
    t = create_task(WorkspacePaths(ws), "Fresh", kind="quick")
    workflow.sync_snapshot(ws, actor="user")
    assert snapshot(ws)["_stat"][Path(t.path).name] is None
    parsed = []
    real_parse = workflow.parse_front
    monkeypatch.setattr(workflow, "parse_front", lambda text: parsed.append(1) or real_parse(text))
    workflow.sync_snapshot(ws, actor="agent")
    assert parsed


def test_failed_read_keeps_the_saved_state(ws, monkeypatch):
    t = make_tasks(ws, 1)[0]
    path = Path(t.path)
    path.write_text(path.read_text(encoding="utf-8").replace("status: backlog", "status: done"), encoding="utf-8")
    age(path, 20)
    workflow.sync_snapshot(ws, actor="user")
    assert snapshot(ws)[path.name]["status"] == "done"
    age(path, 5)
    real_read, failed = Path.read_text, []

    def flaky(self, *a, **k):
        if self == path and not failed:
            failed.append(1)
            raise OSError("busy")
        return real_read(self, *a, **k)

    monkeypatch.setattr(Path, "read_text", flaky)
    assert workflow.sync_snapshot(ws, actor="agent") == []
    assert failed
    monkeypatch.setattr(Path, "read_text", real_read)
    assert workflow.sync_snapshot(ws, actor="agent") == []
    again = load_task(WorkspacePaths(ws), t.id)
    assert again.status == "done"
    assert not any("workflow: reverted" in ln for ln in again.log_lines)


def test_bless_drops_the_cached_stat(ws):
    t = make_tasks(ws, 1)[0]
    workflow.sync_snapshot(ws, actor="user")
    name = Path(t.path).name
    assert snapshot(ws)["_stat"][name] is not None
    workflow.bless(ws, [name])
    assert name not in snapshot(ws)["_stat"]


def test_hook_sync_skips_when_the_tasks_lock_is_busy(ws):
    create_task(WorkspacePaths(ws), "Busy", kind="quick")
    lock = filelock.workspace_lock_path(ws, "tasks")
    lock.parent.mkdir(parents=True, exist_ok=True)
    lock.write_bytes(b"someone else")
    try:
        payload = {"hook_event_name": "PostToolUse", "cwd": str(ws), "tool_name": "Bash", "tool_input": {"command": "ls"}, "tool_response": {}}
        rc, _, elapsed = run_hook(payload, ws, env={"HIVEMIND_NO_WATCH": "1"})
    finally:
        lock.unlink()
    assert rc == 0
    assert elapsed < 2.5
    assert "task sync skipped" in (ws / ".hivemind" / "hook-errors.log").read_text(encoding="utf-8")


def test_taskstate_list_is_ignored(ws):
    (ws / ".hivemind" / "taskstate.json").write_text("[]", encoding="utf-8")
    t = make_tasks(ws, 1)[0]
    assert workflow.sync_snapshot(ws, actor="user") == []
    assert Path(t.path).name in snapshot(ws)
