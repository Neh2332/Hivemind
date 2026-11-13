from __future__ import annotations

import os
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from hivemind import approvals
from hivemind.paths import WorkspacePaths
from hivemind.registry import find_entry
from hivemind.server.app import create_app
from hivemind.store import files
from hivemind.store.files import create_task, load_task, save_task, task_files

TOKEN = "t" * 40


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


def age(paths: WorkspacePaths) -> None:
    stamp = time.time() - 10
    for p in task_files(paths):
        os.utime(p, (stamp, stamp))


def mine(client, ws) -> dict:
    slug = find_entry(ws).slug
    return next(w for w in client.get("/api/workspaces").json() if w["slug"] == slug)


@pytest.fixture
def counted(monkeypatch):
    calls: list[Path] = []
    real = files.load_tasks

    def load(paths):
        calls.append(paths.root)
        return real(paths)

    monkeypatch.setattr(files, "load_tasks", load)
    return calls


def test_unchanged_tasks_are_not_parsed_again(client, ws, counted):
    paths = WorkspacePaths(ws)
    t = create_task(paths, "one", kind="quick")
    create_task(paths, "two", kind="quick")
    age(paths)
    first = mine(client, ws)
    second = mine(client, ws)
    assert first["tasks"] == second["tasks"] == 2
    assert first["active"] == 0
    assert counted.count(paths.root) == 1
    task = load_task(paths, t.id)
    task.status = "in_progress"
    save_task(task)
    age(paths)
    third = mine(client, ws)
    assert counted.count(paths.root) == 2
    assert third["active"] == 1


def test_fresh_task_files_are_not_cached(client, ws, counted):
    paths = WorkspacePaths(ws)
    create_task(paths, "new", kind="quick")
    mine(client, ws)
    mine(client, ws)
    assert counted.count(paths.root) == 2


def test_needs_you_counts_live_approvals(client, ws, counted):
    paths = WorkspacePaths(ws)
    create_task(paths, "one", kind="quick")
    age(paths)
    before = mine(client, ws)["needs_you"]
    approvals.request(paths.hm, {"tool": "Bash", "detail": "git push"})
    assert mine(client, ws)["needs_you"] == before + 1
    assert counted.count(paths.root) == 1
