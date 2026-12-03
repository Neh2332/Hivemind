from __future__ import annotations

import json
import os
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from hivemind import gitclient, selfupdate
from hivemind.gitclient import Result
from hivemind.paths import global_home
from hivemind.registry import find_entry
from hivemind.server import app_api
from hivemind.server.app import create_app
from hivemind.server.terms import TermSession

TOKEN = "t" * 40
LOCAL_COMMANDS = {"rev-parse", "rev-list", "status", "log"}


class FakeGit:
    def __init__(self) -> None:
        self.calls: list[tuple] = []
        self.results: dict[tuple, Result] = {}

    def set(self, *args: str, ok: bool = True, stdout: str = "") -> None:
        self.results[args] = Result(ok, "git " + " ".join(args), stdout.strip() if ok else (stdout or "failed"), stdout if ok else "")

    def __call__(self, root, *args, **kw) -> Result:
        self.calls.append(args)
        for n in range(len(args), 0, -1):
            hit = self.results.get(args[:n])
            if hit is not None:
                return hit
        return Result(True, "git " + " ".join(args), "", "")

    def commands(self) -> set[str]:
        return {c[0] for c in self.calls}


@pytest.fixture
def git(monkeypatch):
    fake = FakeGit()
    monkeypatch.setattr(gitclient, "git", fake)
    return fake


@pytest.fixture
def started(monkeypatch):
    modes: list[str] = []
    monkeypatch.setattr(selfupdate, "start", lambda mode="full": modes.append(mode) or SimpleNamespace(poll=lambda: 0))
    return modes


@pytest.fixture
def client(monkeypatch, git, started):
    monkeypatch.setattr(app_api, "_state", app_api._new_state())
    monkeypatch.setattr(selfupdate, "availability", lambda: (True, ""))
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        c.app_ref = app
        yield c
        app.state.terms.close_all()


def write_home(name: str, data: dict) -> None:
    global_home().mkdir(parents=True, exist_ok=True)
    (global_home() / name).write_text(json.dumps(data), encoding="utf-8")


def hold_lock() -> None:
    write_home("update.lock", {"pid": os.getpid(), "started": time.time()})


def test_status_keeps_old_fields_and_adds_the_new_ones(client, git):
    data = client.get("/api/app/update").json()
    for key in ("available", "reason", "running", "started", "finished", "exit_code", "log", "log_path"):
        assert key in data
    assert data["phase"] == "idle" and data["mode"] == "" and data["message"] == ""
    assert data["remote"] is None and data["busy"] == [] and data["whats_new"] == []
    assert data["desktop_changes"] == 0 and data["desktop_dirty"] is False and data["installed_commit"] == ""
    assert data["running"] is False


def test_status_reads_the_state_and_build_files(client, git):
    write_home("update.json", {"v": 1, "mode": "build", "phase": "built", "started": 1.5, "finished": 2.5, "exit_code": 0, "message": ""})
    write_home("desktop-build.json", {"v": 1, "commit": "a" * 40, "built_at": 1, "installed_at": 2})
    git.set("rev-parse", "--short", "HEAD", stdout="d8e1be6\n")
    git.set("rev-list", "--count", stdout="3\n")
    git.set("log", stdout="d8e1be6 newer\n9884851 older\n")
    git.set("status", "--porcelain", stdout=" M desktop/src/a.ts\n")
    data = client.get("/api/app/update").json()
    assert (data["phase"], data["mode"], data["started"], data["finished"], data["exit_code"]) == ("built", "build", 1.5, 2.5, 0)
    assert data["head"] == "d8e1be6" and data["installed_commit"] == "a" * 7
    assert data["desktop_changes"] == 3 and data["desktop_dirty"] is True
    assert data["whats_new"] == ["d8e1be6 newer", "9884851 older"]
    assert ("rev-list", "--count", "a" * 40 + "..HEAD", "--", "desktop/") in git.calls


def test_a_bad_commit_in_the_build_file_is_never_passed_to_git(client, git):
    write_home("desktop-build.json", {"v": 1, "commit": "--output=x", "built_at": 1, "installed_at": 2})
    data = client.get("/api/app/update").json()
    assert data["installed_commit"] == "" and "rev-list" not in git.commands()


def test_get_never_touches_the_network(client, git):
    client.get("/api/app/update")
    assert git.commands() <= LOCAL_COMMANDS


def test_a_lock_held_by_a_live_process_means_running(client, started):
    hold_lock()
    assert client.get("/api/app/update").json()["running"] is True
    assert client.post("/api/app/update", json={"mode": "build"}).status_code == 409
    assert client.post("/api/app/update/check").status_code == 409
    assert started == []


def test_a_dead_lock_does_not_count(client):
    write_home("update.lock", {"pid": 2**30, "started": time.time()})
    assert client.get("/api/app/update").json()["running"] is False


def test_an_unfinished_phase_without_a_lock_reads_as_failed(client):
    write_home("update.json", {"v": 1, "mode": "full", "phase": "building", "started": 1.0})
    data = client.get("/api/app/update").json()
    assert data["phase"] == "failed" and data["message"]


def test_install_needs_a_finished_build(client, started):
    r = client.post("/api/app/update", json={"mode": "install"})
    assert r.status_code == 409 and r.json()["detail"] == "There is no finished build to install."
    write_home("update.json", {"v": 1, "mode": "build", "phase": "built"})
    assert client.post("/api/app/update", json={"mode": "install"}).status_code == 200
    assert started == ["install"]


def test_build_and_restart_start_with_their_mode(client, started):
    assert client.post("/api/app/update", json={"mode": "build"}).status_code == 200
    assert client.post("/api/app/update", json={"mode": "restart"}).status_code == 200
    assert started == ["build", "restart"]


def test_a_post_without_a_body_runs_the_full_update(client, started):
    assert client.post("/api/app/update").status_code == 200
    assert started == ["full"]


def test_the_process_just_started_counts_as_running_until_it_exits(client, monkeypatch):
    proc = SimpleNamespace(poll=lambda: None)
    monkeypatch.setattr(selfupdate, "start", lambda mode="full": proc)
    assert client.post("/api/app/update", json={"mode": "build"}).status_code == 200
    assert client.get("/api/app/update").json()["running"] is True
    assert client.post("/api/app/update", json={"mode": "build"}).status_code == 409
    proc.poll = lambda: 0
    assert client.get("/api/app/update").json()["running"] is False


def test_unavailable_gives_412(client, monkeypatch, started):
    monkeypatch.setattr(selfupdate, "availability", lambda: (False, "no pnpm"))
    r = client.post("/api/app/update", json={"mode": "build"})
    assert r.status_code == 412 and r.json()["detail"] == "no pnpm"
    assert client.post("/api/app/update/check").status_code == 412
    assert started == []


def test_pull_runs_first_and_a_failure_starts_nothing(client, git, started):
    git.set("pull", ok=False, stdout="fatal: Not possible to fast-forward, aborting.")
    r = client.post("/api/app/update", json={"mode": "build", "pull": True})
    assert r.status_code == 409 and "fast-forward" in r.json()["detail"]
    assert started == []
    git.results.clear()
    assert client.post("/api/app/update", json={"mode": "build", "pull": True}).status_code == 200
    assert ("pull", "--ff-only") in git.calls and started == ["build"]


def test_no_pull_unless_asked(client, git, started):
    client.post("/api/app/update", json={"mode": "build"})
    assert "pull" not in git.commands() and "fetch" not in git.commands()


def test_check_fetches_and_stores_the_remote(client, git):
    git.set("rev-parse", "--abbrev-ref", "@{u}", stdout="origin/main\n")
    git.set("rev-list", "--left-right", stdout="1\t2\n")
    git.set("log", "--format=%h %s", "-n", "10", "HEAD..@{u}", stdout="a1b2c3d fix: one\nb2c3d4e feat: two\n")
    data = client.post("/api/app/update/check").json()
    assert ("fetch", "--quiet") in git.calls
    assert data["remote"]["upstream"] == "origin/main"
    assert (data["remote"]["behind"], data["remote"]["ahead"], data["remote"]["error"]) == (2, 1, "")
    assert data["remote"]["subjects"] == ["a1b2c3d fix: one", "b2c3d4e feat: two"]
    assert data["remote"]["checked"] > 0
    assert client.get("/api/app/update").json()["remote"]["behind"] == 2


def test_check_without_an_upstream_reports_it_and_skips_the_fetch(client, git):
    git.set("rev-parse", "--abbrev-ref", "@{u}", ok=False, stdout="fatal: no upstream configured")
    remote = client.post("/api/app/update/check").json()["remote"]
    assert remote["error"] == "This branch has no upstream." and remote["behind"] == 0
    assert "fetch" not in git.commands()


def test_check_offline_keeps_git_message_and_zero_counts(client, git):
    git.set("rev-parse", "--abbrev-ref", "@{u}", stdout="origin/main\n")
    git.set("fetch", ok=False, stdout="fatal: unable to access remote")
    remote = client.post("/api/app/update/check").json()["remote"]
    assert "unable to access" in remote["error"] and remote["behind"] == 0 and remote["subjects"] == []


def test_a_successful_pull_clears_the_stored_remote(client, git):
    git.set("rev-parse", "--abbrev-ref", "@{u}", stdout="origin/main\n")
    git.set("rev-list", "--left-right", stdout="0\t2\n")
    client.post("/api/app/update/check")
    client.post("/api/app/update", json={"mode": "build", "pull": True})
    assert client.get("/api/app/update").json()["remote"] is None


def test_python_stale_flips_when_a_source_file_is_newer(client, monkeypatch, tmp_path):
    src = tmp_path / "src" / "hivemind"
    src.mkdir(parents=True)
    f = src / "a.py"
    f.write_text("x = 1\n", encoding="utf-8")
    monkeypatch.setattr(selfupdate, "source_root", lambda: tmp_path)
    monkeypatch.setattr(app_api, "_STARTED", time.time())
    os.utime(f, (time.time() - 100, time.time() - 100))
    assert client.get("/api/app/update").json()["python_stale"] is False
    os.utime(f, (time.time() + 100, time.time() + 100))
    assert client.get("/api/app/update").json()["python_stale"] is False
    app_api._state["stale_at"] = float("-inf")
    assert client.get("/api/app/update").json()["python_stale"] is True


def test_busy_lists_workspaces_whose_manager_is_working(client, ws):
    entry = find_entry(ws)
    session = client.app_ref.state.chats.get_or_create(entry.slug, ws)
    chat = ws / ".hivemind" / "chat"
    chat.mkdir(parents=True, exist_ok=True)
    (chat / f"{session.id}.json").write_text(json.dumps({"busy": False}), encoding="utf-8")
    assert client.get("/api/app/update").json()["busy"] == []
    (chat / f"{session.id}.json").write_text(json.dumps({"busy": True}), encoding="utf-8")
    assert client.get("/api/app/update").json()["busy"] == [entry.name]
    (chat / f"{session.id}.json").write_text(json.dumps({"busy": False}), encoding="utf-8")
    assert client.get("/api/app/update").json()["busy"] == []
    session.state = "waiting"
    assert client.get("/api/app/update").json()["busy"] == [entry.name]
    session.state = "idle"
    shell = TermSession(entry.slug, ws, "shell", "Shell 1", [])
    client.app_ref.state.terms.sessions[shell.id] = shell
    (chat / f"{shell.id}.json").write_text(json.dumps({"busy": True}), encoding="utf-8")
    assert client.get("/api/app/update").json()["busy"] == []


def test_keep_claude_is_refused_until_it_exists(client, started):
    assert client.post("/api/app/update", json={"mode": "restart", "keep_claude": True}).status_code == 422
    assert started == []


def test_body_rejects_unknown_fields_and_modes(client):
    assert client.post("/api/app/update", json={"mode": "build", "force": True}).status_code == 422
    assert client.post("/api/app/update", json={"mode": "full"}).status_code == 422


def test_the_server_needs_its_token(client):
    assert TestClient(client.app_ref, base_url="http://testserver").get("/api/app/update").status_code == 401
