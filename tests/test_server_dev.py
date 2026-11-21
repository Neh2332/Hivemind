from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from hivemind.registry import find_entry
from hivemind.server.app import create_app

TOKEN = "t" * 40


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def test_git_status_stage_commit(client, ws, slug):
    (ws / "README.md").write_text("hello world\n", encoding="utf-8")
    (ws / "new.txt").write_text("fresh\n", encoding="utf-8")
    st = client.get(f"/api/ws/{slug}/git/status").json()
    assert st["is_repo"] and st["branch"] == "main"
    paths = {c["path"] for c in st["changes"]}
    assert {"README.md", "new.txt"} <= paths
    diff = client.get(f"/api/ws/{slug}/git/diff", params={"path": "README.md"}).json()["diff"]
    assert "+hello world" in diff
    assert client.post(f"/api/ws/{slug}/git/stage", json={"paths": ["nope.txt"]}).status_code == 409
    assert client.post(f"/api/ws/{slug}/git/stage", json={"paths": ["README.md", "new.txt"]}).json()["ok"]
    staged = [c for c in client.get(f"/api/ws/{slug}/git/status").json()["changes"] if c["staged"]]
    assert {c["path"] for c in staged} == {"README.md", "new.txt"}
    assert client.post(f"/api/ws/{slug}/git/commit", json={"message": "update readme"}).json()["ok"]
    assert not client.get(f"/api/ws/{slug}/git/status").json()["changes"]


def test_branches_and_checkout(client, slug):
    assert client.post(f"/api/ws/{slug}/git/branch", json={"name": "feature-x"}).json()["ok"]
    assert client.get(f"/api/ws/{slug}/git/status").json()["branch"] == "feature-x"
    assert client.post(f"/api/ws/{slug}/git/checkout", json={"name": "main"}).json()["ok"]
    assert client.post(f"/api/ws/{slug}/git/checkout", json={"name": "ghost"}).status_code == 404
    assert client.post(f"/api/ws/{slug}/git/remote/fly", json={}).status_code == 422


def test_task_diff_uses_working_tree_without_a_branch(client, ws, slug):
    tid = client.post(f"/api/ws/{slug}/tasks", json={"title": "Edit readme", "kind": "quick"}).json()["id"]
    (ws / "README.md").write_text("changed\n", encoding="utf-8")
    d = client.get(f"/api/ws/{slug}/tasks/{tid}/diff").json()
    assert d["mode"] == "working" and any(f["path"] == "README.md" for f in d["files"])
    f = client.get(f"/api/ws/{slug}/tasks/{tid}/diff/file", params={"path": "README.md"}).json()
    assert "+changed" in f["diff"]
    assert client.get(f"/api/ws/{slug}/tasks/{tid}/diff/file", params={"path": "../outside"}).status_code == 422


def test_task_diff_with_bad_task_file_is_a_conflict(client, ws, slug):
    from pathlib import Path

    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import find_task

    tid = client.post(f"/api/ws/{slug}/tasks", json={"title": "Broken", "kind": "quick"}).json()["id"]
    p = find_task(WorkspacePaths(ws), tid)
    Path(p).write_text("---\n- title: x\n---\n", encoding="utf-8")
    for url in (f"/api/ws/{slug}/tasks/{tid}/diff", f"/api/ws/{slug}/tasks/{tid}/diff/file?path=README.md"):
        r = client.get(url)
        assert r.status_code == 409
        assert "front matter is not a mapping" in r.json()["detail"]
    assert client.post(f"/api/ws/{slug}/tasks/{tid}/move", json={"status": "in_review"}).status_code == 409


def test_files_tree_read_search_stay_inside(client, ws, slug):
    (ws / "src").mkdir()
    (ws / "src" / "app.py").write_text("print('needle')\n", encoding="utf-8")
    tree = client.get(f"/api/ws/{slug}/files/tree").json()["entries"]
    names = [e["name"] for e in tree]
    assert "src" in names and ".hivemind" not in names and ".git" not in names
    sub = client.get(f"/api/ws/{slug}/files/tree", params={"path": "src"}).json()["entries"]
    assert sub == [{"name": "app.py", "path": "src/app.py", "dir": False}]
    assert "needle" in client.get(f"/api/ws/{slug}/files/read", params={"path": "src/app.py"}).json()["text"]
    hits = client.get(f"/api/ws/{slug}/files/search", params={"q": "needle"}).json()["hits"]
    assert any(h["path"].replace("\\", "/").endswith("src/app.py") for h in hits)
    for bad in ("../secret", "C:/Windows/win.ini", "\\\\server\\share\\x"):
        assert client.get(f"/api/ws/{slug}/files/read", params={"path": bad}).status_code == 422
    assert client.get(f"/api/ws/{slug}/files/tree", params={"path": ".."}).status_code == 422


def test_github_runs_with_fake_gh(client, slug):
    r = client.get(f"/api/ws/{slug}/github/runs").json()
    assert "runs" in r


def test_claude_status_reports_targets(client, monkeypatch):
    from hivemind import connect

    monkeypatch.setattr(connect, "status", lambda config_dir=None: [connect.Result("claude", False, "Claude Code: not registered")])
    data = client.get("/api/claude/status").json()
    assert data["targets"] == [{"target": "claude", "ok": False, "detail": "Claude Code: not registered"}]


def test_removed_git_read_routes_are_gone(client, slug):
    for url in ("git/branches", "git/log", "git/commit/abcdef12"):
        assert client.get(f"/api/ws/{slug}/{url}").status_code in (404, 405)


def _link(link, target) -> bool:
    import os
    import sys

    try:
        if sys.platform == "win32":
            import _winapi

            _winapi.CreateJunction(str(target), str(link))
        else:
            os.symlink(target, link, target_is_directory=True)
    except OSError:
        return False
    return True


def test_files_write_refuses_blocked_paths_behind_a_link(client, ws, slug):
    if not _link(ws / "link", ws / ".hivemind"):
        pytest.skip("could not create a link")
    before = (ws / ".hivemind" / "team.yaml").read_bytes()
    r = client.post(f"/api/ws/{slug}/files/write", json={"path": "link/team.yaml", "text": "x", "overwrite": True})
    assert r.status_code == 403
    r = client.post(f"/api/ws/{slug}/files/upload", params={"path": "link/new.txt"}, content=b"x")
    assert r.status_code == 403
    assert (ws / ".hivemind" / "team.yaml").read_bytes() == before
    assert not (ws / ".hivemind" / "new.txt").exists()
