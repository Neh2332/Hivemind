from __future__ import annotations

import json
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient

from hivemind.registry import find_entry
from hivemind.server.app import create_app

TOKEN = "t" * 40


@pytest.fixture
def client():
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c
        app.state.terms.close_all()


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def git(root, *args):
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, check=True).stdout


def commit_file(root, name, text, msg):
    (root / name).write_text(text, encoding="utf-8")
    git(root, "add", name)
    git(root, "commit", "-q", "-m", msg)


def test_history_commit_detail_and_compare(client, ws, slug):
    git(ws, "switch", "-q", "-c", "feature")
    commit_file(ws, "a.txt", "one\n", "add a")
    commit_file(ws, "a.txt", "one\ntwo\n", "extend a")
    git(ws, "switch", "-q", "main")
    feature = client.get(f"/api/ws/{slug}/git/history", params={"ref": "feature"}).json()
    assert [c["subject"] for c in feature[:2]] == ["extend a", "add a"]
    main = client.get(f"/api/ws/{slug}/git/history").json()
    assert all(c["subject"] != "extend a" for c in main)
    detail = client.get(f"/api/ws/{slug}/git/commits/{feature[0]['sha']}").json()
    assert detail["subject"] == "extend a" and detail["files"] == [{"path": "a.txt", "added": 1, "removed": 0, "binary": False}]
    d = client.get(f"/api/ws/{slug}/git/commits/{feature[0]['sha']}/diff", params={"path": "a.txt"}).json()["diff"]
    assert "+two" in d
    cmp = client.get(f"/api/ws/{slug}/git/compare", params={"base": "main", "head": "feature"}).json()
    assert cmp["ahead"] == 2 and cmp["behind"] == 0 and [f["path"] for f in cmp["files"]] == ["a.txt"]
    assert len(cmp["commits"]) == 2
    fd = client.get(f"/api/ws/{slug}/git/compare/diff", params={"base": "main", "head": "feature", "path": "a.txt"}).json()["diff"]
    assert "+one" in fd and "+two" in fd
    refs = client.get(f"/api/ws/{slug}/git/refs").json()
    assert refs["current"] == "main" and {"main", "feature"} <= {b["name"] for b in refs["branches"]}


@pytest.mark.parametrize("bad", ["--upload-pack=evil", "a..b", "-x", "main;rm", "x y"])
def test_refs_are_validated(client, slug, bad):
    assert client.get(f"/api/ws/{slug}/git/history", params={"ref": bad}).status_code == 422
    assert client.get(f"/api/ws/{slug}/git/compare", params={"base": "main", "head": bad}).status_code == 422
    assert client.post(f"/api/ws/{slug}/git/merge", json={"ref": bad}).status_code == 422


def test_branch_rename_merge_delete(client, ws, slug):
    git(ws, "switch", "-q", "-c", "topic")
    commit_file(ws, "t.txt", "t\n", "topic work")
    git(ws, "switch", "-q", "main")
    assert client.post(f"/api/ws/{slug}/git/branch/rename", json={"old": "topic", "new": "topic-2"}).json()["ok"]
    assert client.post(f"/api/ws/{slug}/git/branch/rename", json={"old": "topic-2", "new": "bad name"}).status_code == 422
    assert client.post(f"/api/ws/{slug}/git/branch/delete", json={"name": "main"}).status_code == 409
    assert client.post(f"/api/ws/{slug}/git/merge", json={"ref": "topic-2"}).json()["ok"]
    assert (ws / "t.txt").exists()
    assert client.post(f"/api/ws/{slug}/git/branch/delete", json={"name": "topic-2"}).json()["ok"]
    assert client.post(f"/api/ws/{slug}/git/branch/delete", json={"name": "ghost"}).status_code == 404


def test_undo_revert_cherry_pick_reset(client, ws, slug):
    commit_file(ws, "u.txt", "u\n", "add u")
    assert client.post(f"/api/ws/{slug}/git/undo-commit").json()["ok"]
    assert "u.txt" in git(ws, "diff", "--cached", "--name-only")
    git(ws, "commit", "-q", "-m", "add u again")
    sha = git(ws, "rev-parse", "HEAD").strip()
    assert client.post(f"/api/ws/{slug}/git/revert", json={"sha": sha}).json()["ok"]
    assert not (ws / "u.txt").exists()
    assert client.post(f"/api/ws/{slug}/git/cherry-pick", json={"sha": sha}).json()["ok"]
    assert (ws / "u.txt").exists()
    first = git(ws, "rev-list", "--max-parents=0", "HEAD").strip()
    assert client.post(f"/api/ws/{slug}/git/reset", json={"sha": first, "mode": "mixed"}).json()["ok"]
    assert client.post(f"/api/ws/{slug}/git/reset", json={"sha": "zzz", "mode": "hard"}).status_code == 422


def test_conflict_shows_operation_and_abort(client, ws, slug):
    commit_file(ws, "c.txt", "base\n", "base")
    git(ws, "switch", "-q", "-c", "other")
    commit_file(ws, "c.txt", "other\n", "other side")
    git(ws, "switch", "-q", "main")
    commit_file(ws, "c.txt", "main\n", "main side")
    assert client.post(f"/api/ws/{slug}/git/merge", json={"ref": "other"}).status_code == 409
    assert client.get(f"/api/ws/{slug}/git/refs").json()["operation"] == "merge"
    assert client.post(f"/api/ws/{slug}/git/operation/abort").json()["ok"]
    assert client.get(f"/api/ws/{slug}/git/refs").json()["operation"] == ""
    assert client.post(f"/api/ws/{slug}/git/operation/continue").status_code == 409


def test_stash_and_tags(client, ws, slug):
    (ws / "README.md").write_text("dirty\n", encoding="utf-8")
    assert client.post(f"/api/ws/{slug}/git/stash", json={"message": "wip"}).json()["ok"]
    stashes = client.get(f"/api/ws/{slug}/git/refs").json()["stashes"]
    assert stashes and "wip" in stashes[0]["subject"]
    shown = client.get(f"/api/ws/{slug}/git/stash/show", params={"ref": stashes[0]["ref"]}).json()["diff"]
    assert "+dirty" in shown
    assert client.post(f"/api/ws/{slug}/git/stash/action", json={"ref": stashes[0]["ref"], "action": "pop"}).json()["ok"]
    assert (ws / "README.md").read_text(encoding="utf-8") == "dirty\n"
    assert client.post(f"/api/ws/{slug}/git/stash/action", json={"ref": "HEAD", "action": "drop"}).status_code == 422
    assert client.post(f"/api/ws/{slug}/git/tags", json={"name": "v1.0", "message": "first"}).json()["ok"]
    assert "v1.0" in client.get(f"/api/ws/{slug}/git/refs").json()["tags"]
    assert client.delete(f"/api/ws/{slug}/git/tags/v1.0").json()["ok"]
    assert client.post(f"/api/ws/{slug}/git/remotes", json={"name": "up", "url": "file:///etc"}).status_code == 422
    assert client.post(f"/api/ws/{slug}/git/remotes", json={"name": "up", "url": "https://github.com/me/app.git"}).json()["ok"]
    assert client.delete(f"/api/ws/{slug}/git/remotes/up").json()["ok"]


def test_github_account_repo_and_pulls(client, slug, tmp_path, monkeypatch):
    log = tmp_path / "gh.log"
    monkeypatch.setenv("FAKE_GH_LOG", str(log))
    acct = client.get("/api/github/account").json()
    assert acct == {"available": True, "logged_in": True, "user": "me", "detail": "signed in as me"}
    repo = client.get(f"/api/ws/{slug}/github/repo").json()["repo"]
    assert repo["name"] == "me/app" and repo["default_branch"] == "main"
    pulls = client.get(f"/api/ws/{slug}/github/pulls").json()["pulls"]
    assert pulls[0]["number"] == 7 and pulls[0]["checks"] == {"passed": 1, "failed": 0, "pending": 1, "total": 2}
    pr = client.get(f"/api/ws/{slug}/github/pulls/7").json()
    assert pr["body"] == "Adds **dark mode**." and pr["files"][0]["path"] == "src/app.py" and pr["comments"][0]["author"] == "me"
    assert "+new" in client.get(f"/api/ws/{slug}/github/pulls/7/diff").json()["diff"]
    made = client.post(f"/api/ws/{slug}/github/pulls", json={"title": "New thing", "body": "Why", "base": "main", "head": "feature/x", "push": False}).json()
    assert made.get("url") == "https://github.com/me/app/pull/8", made
    assert client.post(f"/api/ws/{slug}/github/pulls/7/merge", json={"method": "squash", "delete_branch": True}).json()["ok"]
    assert client.post(f"/api/ws/{slug}/github/pulls/7/review", json={"event": "request_changes", "body": ""}).status_code == 422
    assert client.post(f"/api/ws/{slug}/github/pulls/7/review", json={"event": "approve"}).json()["ok"]
    assert client.post(f"/api/ws/{slug}/github/pulls/7/comment", json={"body": "--help me"}).json()["ok"]
    assert client.post(f"/api/ws/{slug}/github/pulls/7/state/close").json()["ok"]
    assert client.patch(f"/api/ws/{slug}/github/pulls/7", json={"title": "Better title"}).json()["ok"]
    assert client.post(f"/api/ws/{slug}/github/pulls", json={"title": "x", "base": "--evil", "head": "a", "push": False}).status_code == 409
    calls = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
    assert ["pr", "merge", "7", "--squash", "--delete-branch"] in calls
    assert ["pr", "comment", "7", "--body-file", "-"] in calls
    assert ["<stdin>", "--help me"] in calls
    assert ["pr", "create", "--title", "New thing", "--body-file", "-", "--base", "main", "--head", "feature/x"] in calls
    assert ["<stdin>", "Why"] in calls


def test_github_signed_out_account(client, monkeypatch):
    monkeypatch.setenv("FAKE_GH_MODE", "signed-out")
    acct = client.get("/api/github/account").json()
    assert acct["available"] and not acct["logged_in"]


def test_github_login_opens_a_terminal(client, slug, monkeypatch):
    from hivemind import ghclient

    monkeypatch.setattr(ghclient, "gh_exe", lambda: sys.executable)
    info = client.post(f"/api/ws/{slug}/github/auth/login").json()
    assert info["kind"] == "command" and info["title"] == "GitHub sign-in"
    assert info["argv"][1:4] == ["auth", "login", "--hostname"]


def _ambient(root) -> dict:
    return json.loads((root / ".hivemind" / "ambient.json").read_text(encoding="utf-8"))


def test_pulls_record_the_current_branch_pr(client, ws, slug):
    client.get(f"/api/ws/{slug}/github/pulls")
    assert not (ws / ".hivemind" / "ambient.json").exists()
    git(ws, "switch", "-q", "-c", "feature/dark")
    client.get(f"/api/ws/{slug}/github/pulls")
    pr = _ambient(ws)["pr"]
    assert {k: pr[k] for k in ("number", "title", "state", "checks", "branch")} == {
        "number": 7, "title": "Dark mode", "state": "open", "checks": "1/2", "branch": "feature/dark"}
    (ws / ".hivemind" / "ambient.json").unlink()
    assert client.get(f"/api/ws/{slug}/github/pulls/7").status_code == 200
    assert _ambient(ws)["pr"]["number"] == 7


def test_pr_recording_never_fails_the_route(client, ws, slug, monkeypatch):
    from hivemind import ambient

    def boom(*a, **k):
        raise RuntimeError("boom")

    monkeypatch.setattr(ambient, "record", boom)
    git(ws, "switch", "-q", "-c", "feature/dark")
    assert client.get(f"/api/ws/{slug}/github/pulls").json()["pulls"][0]["number"] == 7
