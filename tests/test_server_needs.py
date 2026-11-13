from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from hivemind.paths import WorkspacePaths
from hivemind.registry import find_entry
from hivemind.server.app import create_app
from hivemind.store.files import append_task_log, load_task, save_task

TOKEN = "t" * 40


@pytest.fixture
def client():
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def _task_with_lines(client, ws, slug, *notes: str) -> tuple[int, list[str]]:
    tid = client.post(f"/api/ws/{slug}/tasks", json={"title": "Pick", "kind": "quick"}).json()["id"]
    t = load_task(WorkspacePaths(ws), tid)
    for note in notes:
        append_task_log(t, note)
    save_task(t)
    return tid, load_task(WorkspacePaths(ws), tid).needs_you


def test_needs_entries_carry_the_full_line(client, ws, slug):
    long = "manager: ! needs you: " + "pick a color for the header and the footer " * 4
    tid, lines = _task_with_lines(client, ws, slug, long)
    body = client.get(f"/api/ws/{slug}/needs").json()
    entry = next(e for e in body["entries"] if e["kind"] == "log")
    assert entry == {"text": f"task {tid}: {lines[0][-80:]}", "task": tid, "line": lines[0], "kind": "log"}
    assert body["items"] == [e["text"] for e in body["entries"]]


def test_resolve_marks_only_that_line(client, ws, slug):
    tid, lines = _task_with_lines(client, ws, slug, "manager: ! needs you: pick a color", "dev: ! needs you: pick a font")
    url = f"/api/ws/{slug}/tasks/{tid}/needs/resolve"
    r = client.post(url, json={"line": lines[0]})
    assert r.status_code == 200 and r.json()["ok"]
    t = load_task(WorkspacePaths(ws), tid)
    assert t.needs_you == [lines[1]]
    assert f"{lines[0]} [resolved]" in t.sections["Log"].splitlines()
    log_before = t.sections["Log"]
    again = client.post(url, json={"line": lines[0]})
    assert again.status_code == 200 and "Already" in again.json()["message"]
    assert load_task(WorkspacePaths(ws), tid).sections["Log"] == log_before
    items = client.get(f"/api/ws/{slug}/needs").json()["items"]
    assert not any("pick a color" in i for i in items)
    assert any("pick a font" in i for i in items)


def test_resolve_unknown_line_is_409(client, ws, slug):
    tid, _ = _task_with_lines(client, ws, slug, "manager: ! needs you: pick a color")
    r = client.post(f"/api/ws/{slug}/tasks/{tid}/needs/resolve", json={"line": "- manager: ! needs you: something else"})
    assert r.status_code == 409
    assert client.post(f"/api/ws/{slug}/tasks/999/needs/resolve", json={"line": "x"}).status_code == 409
    assert client.post(f"/api/ws/{slug}/tasks/{tid}/needs/resolve", json={"line": ""}).status_code == 422
