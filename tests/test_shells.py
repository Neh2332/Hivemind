from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from hivemind import devcheck, selfupdate, shells
from hivemind.registry import find_entry
from hivemind.server import app_api
from hivemind.server.app import create_app
from hivemind.server.hub import topics_for

TOKEN = "t" * 40
SID = "11111111-2222-3333-4444-555555555555"


@pytest.mark.parametrize(
    "command,kind,label",
    [
        ("npx react-native start --reset-cache", "metro", "Metro bundler"),
        ("npx expo start", "metro", "Metro bundler"),
        ("emulator -avd Pixel_7_API_34", "emulator", "Emulator"),
        ("npx react-native run-android", "build", "Android app"),
        ("docker compose up -d postgres", "database", "Database"),
        ("redis-server --port 6380", "database", "Database"),
        ("npx supabase start", "database", "Database"),
        ("celery -A app worker -l info", "worker", "Worker"),
        ("pnpm run worker", "worker", "Worker"),
        ("docker compose up", "docker", "Docker services"),
        ("npm run dev", "server", "Dev server"),
        ("uvicorn app:api --reload", "server", "API server"),
        ("npx vitest", "tests", "Tests (watching)"),
        ("uv run pytest -q", "tests", "Tests"),
        ("tsc -w", "watch", "Type checker (watching)"),
        ("tail -f logs/app.log", "logs", "Log follower"),
        ("sleep 30", "wait", "Wait"),
        ("python scripts/thing.py", "shell", ""),
    ],
)
def test_classify_names_common_long_running_commands(command, kind, label):
    assert shells.classify(command) == (kind, label)


def test_title_prefers_claudes_description_then_the_kind_then_the_command():
    assert shells.title_for("npm run dev", "Start the web   dev server") == "Start the web dev server"
    assert shells.title_for("npx react-native start") == "Metro bundler"
    assert shells.title_for("python scripts/thing.py") == "python scripts/thing.py"
    long = "python " + "x" * 100
    assert shells.title_for(long).endswith("…") and len(shells.title_for(long)) == 61
    assert shells.title_for("", "") == "Shell"


def test_record_load_update_and_remove(tmp_path):
    hm = tmp_path / ".hivemind"
    a = shells.record(hm, "bshellaa", tool="Bash", command="npm run dev", description="Start web", session_id=SID, started=100.0)
    b = shells.record(hm, "bshellbb", tool="PowerShell", command="redis-server", started=200.0)
    assert a and b and a["title"] == "Start web" and a["kind"] == "server" and a["session_id"] == SID
    assert [e["id"] for e in shells.load(hm)] == ["bshellbb", "bshellaa"]
    assert shells.mark_stopped(hm, "bshellaa", "claude")["stopped_by"] == "claude"
    assert shells.mark_stopped(hm, "bshellaa", "you")["stopped_by"] == "claude"
    assert shells.remove(hm, "bshellbb") and not shells.remove(hm, "bshellbb")
    assert [e["id"] for e in shells.load(hm)] == ["bshellaa"]


def test_record_rejects_bad_ids_and_bad_session_ids(tmp_path):
    hm = tmp_path / ".hivemind"
    assert shells.record(hm, "../evil", tool="Bash", command="x") is None
    assert shells.get(hm, "../evil") is None
    assert not shells.remove(hm, "../evil")
    entry = shells.record(hm, "bok", tool="Bash", command="x", session_id="../../etc")
    assert entry and entry["session_id"] == ""


def test_load_skips_files_whose_name_and_id_disagree(tmp_path):
    hm = tmp_path / ".hivemind"
    shells.record(hm, "bgood", tool="Bash", command="x")
    (shells.shells_dir(hm) / "bother.json").write_text(json.dumps({"id": "bgood"}), encoding="utf-8")
    (shells.shells_dir(hm) / "broken.json").write_text("{not json", encoding="utf-8")
    assert [e["id"] for e in shells.load(hm)] == ["bgood"]


def _output(root: Path, tid: str, data: bytes, sid: str = SID) -> Path:
    path = root / "projhash" / sid / "tasks" / f"{tid}.output"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def test_output_path_finds_the_task_file_by_session_and_id(tmp_path):
    path = _output(tmp_path, "bfind", b"hi")
    assert shells.output_path({"id": "bfind", "session_id": SID}, [tmp_path]) == path
    assert shells.output_path({"id": "bfind", "session_id": ""}, [tmp_path]) == path
    assert shells.output_path({"id": "bnone", "session_id": SID}, [tmp_path]) is None
    assert shells.output_path({"id": "../x", "session_id": SID}, [tmp_path]) is None


def test_read_output_reads_from_an_offset_and_cleans_terminal_codes(tmp_path):
    path = _output(tmp_path, "bread", b"\x1b[32mready\x1b[0m\r\nline two\n")
    first = shells.read_output(path)
    assert first["text"] == "ready\nline two\n" and first["start"] == 0 and not first["more"]
    with open(path, "ab") as fh:
        fh.write(b"progress 10%\rprogress 90%\rprogress done\n")
    more = shells.read_output(path, first["offset"])
    assert more["text"] == "progress done\n" and more["start"] == first["offset"]
    assert shells.read_output(path, 10**9)["start"] == 0


def test_read_output_starts_near_the_end_of_a_big_file(tmp_path):
    path = _output(tmp_path, "bbig", b"a" * (shells.FIRST_READ + 500))
    res = shells.read_output(path)
    assert res["start"] == 500 and len(res["text"]) == shells.FIRST_READ


def test_status_counts_only_processes_started_with_the_shell(tmp_path, monkeypatch):
    path = _output(tmp_path, "bstat", b"")
    started = 1_000_000.0
    holders = [
        {"pid": 10, "name": "claude.exe", "start": started + 1},
        {"pid": 11, "name": "bash.exe", "start": started + 0.5},
        {"pid": 12, "name": "node.exe", "start": started + 2},
        {"pid": 13, "name": "explorer.exe", "start": started - 3600},
        {"pid": 14, "name": "mystery.exe", "start": None},
        {"pid": os.getpid(), "name": "python.exe", "start": started + 1},
    ]
    monkeypatch.setattr(shells, "holders", lambda p: holders)
    entry = {"id": "bstat", "started": started}
    state, procs = shells.status(entry, path)
    assert state == "running" and [p["pid"] for p in procs] == [11, 12]
    monkeypatch.setattr(shells, "holders", lambda p: [])
    assert shells.status(entry, path) == ("finished", [])
    assert shells.status({**entry, "stopped": 5.0}, path) == ("stopped", [])
    assert shells.status(entry, None) == ("unknown", [])


@pytest.mark.skipif(sys.platform != "win32", reason="Restart Manager is Windows only")
def test_restart_manager_sees_a_live_writer_and_not_a_finished_one(tmp_path):
    path = tmp_path / "live.output"
    path.write_bytes(b"")
    code = "import sys,time\nf=open(sys.argv[1],'ab')\nf.write(b'x');f.flush()\ntime.sleep(30)\n"
    began = time.time()
    proc = subprocess.Popen([sys.executable, "-c", code, str(path)])
    try:
        deadline = time.time() + 10
        found: list[dict] = []
        while time.time() < deadline and not found:
            found = [h for h in shells.holders(path) if h["pid"] != os.getpid()]
            time.sleep(0.1)
        assert found and found[0]["start"] is not None and found[0]["start"] >= began - shells.START_SLACK
        entry = {"id": "blive", "started": began}
        state, procs = shells.status(entry, path)
        assert state == "running" and {p["pid"] for p in procs} == {h["pid"] for h in found}
        assert shells.kill(procs)
        proc.wait(timeout=10)
        assert shells.status(entry, path)[0] == "finished"
        assert shells.status({"id": "blive", "started": time.time() + 600}, path)[0] == "finished"
    finally:
        if proc.poll() is None:
            proc.kill()


def run_hook(payload: dict, cwd: Path) -> None:
    subprocess.run([sys.executable, "-m", "hivemind.hook"], input=json.dumps(payload).encode("utf-8"), capture_output=True, cwd=str(cwd), check=True)


def post_tool(ws: Path, tool: str, tin: dict, resp: dict) -> dict:
    return {"hook_event_name": "PostToolUse", "cwd": str(ws), "session_id": SID, "tool_name": tool, "tool_input": tin, "tool_response": resp}


def test_hook_records_background_shells_and_claudes_stop(ws):
    hm = ws / ".hivemind"
    run_hook(post_tool(ws, "Bash", {"command": "npx react-native start", "description": "Start Metro", "run_in_background": True},
                       {"backgroundTaskId": "bmetro1", "stdout": "", "stderr": ""}), ws)
    entry = shells.get(hm, "bmetro1")
    assert entry and entry["title"] == "Start Metro" and entry["label"] == "Metro bundler" and entry["session_id"] == SID
    assert entry["agent"] == "manager" and entry["tool"] == "Bash"
    events = [json.loads(line) for line in (hm / "events.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
    assert any(e.get("type") == "shell_start" for e in events)
    run_hook(post_tool(ws, "TaskStop", {"task_id": "bmetro1"}, {"message": "stopped"}), ws)
    assert shells.get(hm, "bmetro1")["stopped_by"] == "claude"


def test_hook_dates_a_timed_out_command_from_when_it_started(ws):
    before = time.time()
    run_hook(post_tool(ws, "PowerShell", {"command": "npm run dev"}, {"backgroundTaskId": "bslow1", "timedOutAfterMs": 120000}), ws)
    entry = shells.get(ws / ".hivemind", "bslow1")
    assert entry and entry["started"] <= before - 100 and entry["title"] == "Dev server"


def test_task_notification_for_a_shell_marks_it_ended_without_a_subagent_stop(ws):
    hm = ws / ".hivemind"
    run_hook(post_tool(ws, "Bash", {"command": "npm run dev", "run_in_background": True}, {"backgroundTaskId": "bdev01"}), ws)
    note = "<task-notification><task-id>bdev01</task-id><status>completed</status></task-notification>"
    run_hook({"hook_event_name": "UserPromptSubmit", "cwd": str(ws), "session_id": SID, "prompt": note}, ws)
    entry = shells.get(hm, "bdev01")
    assert entry and isinstance(entry["ended"], float) and entry["ended"] > 0 and entry["stopped_by"] is None
    events = [json.loads(line) for line in (hm / "events.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
    assert not any(e.get("type") == "subagent_stop" for e in events)
    assert any(e.get("type") == "notice" for e in events)


def test_hook_ignores_foreground_commands_and_unknown_stops(ws):
    run_hook(post_tool(ws, "Bash", {"command": "ls"}, {"stdout": "a\n"}), ws)
    run_hook(post_tool(ws, "TaskStop", {"task_id": "bnothere"}, {}), ws)
    assert shells.load(ws / ".hivemind") == []
    assert not (ws / ".hivemind" / "shells" / "bnothere.json").exists()


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


@pytest.fixture
def fake_os(tmp_path, monkeypatch):
    root = tmp_path / "claude-temp"
    root.mkdir()
    live: dict[str, list[dict]] = {}
    killed: list[int] = []

    def holders(path):
        return [dict(p) for p in live.get(path.stem, [])]

    def kill(procs):
        out = []
        for p in procs:
            killed.append(p["pid"])
            out.append(p["pid"])
        for k in list(live):
            live[k] = [p for p in live[k] if p["pid"] not in out]
        return out

    monkeypatch.setattr(shells, "temp_roots", lambda: [root])
    monkeypatch.setattr(shells, "holders", holders)
    monkeypatch.setattr(shells, "kill", kill)
    return {"root": root, "live": live, "killed": killed}


def _shell(ws: Path, fake_os, tid: str, command: str, running: bool, text: bytes = b"out\n") -> None:
    started = time.time() - 30
    shells.record(ws / ".hivemind", tid, tool="Bash", command=command, session_id=SID, started=started)
    _output(fake_os["root"], tid, text)
    if running:
        fake_os["live"][tid] = [{"pid": 4000 + len(fake_os["live"]), "name": "node.exe", "start": started + 1}]


def test_api_lists_shells_with_status_and_processes(client, ws, slug, fake_os):
    _shell(ws, fake_os, "bmetro", "npx react-native start", running=True)
    _shell(ws, fake_os, "btests", "uv run pytest", running=False)
    rows = {r["id"]: r for r in client.get(f"/api/ws/{slug}/shells").json()}
    assert rows["bmetro"]["status"] == "running" and rows["bmetro"]["can_stop"] and rows["bmetro"]["processes"][0]["name"] == "node.exe"
    assert rows["btests"]["status"] == "finished" and not rows["btests"]["can_stop"] and rows["btests"]["ended"]
    assert rows["bmetro"]["title"] == "Metro bundler" and rows["bmetro"]["has_output"]
    assert client.get(f"/api/ws/{slug}/shells/bmetro").json()["status"] == "running"


def test_api_output_supports_offsets(client, ws, slug, fake_os):
    _shell(ws, fake_os, "bout", "npm run dev", running=True, text=b"one\n")
    first = client.get(f"/api/ws/{slug}/shells/bout/output").json()
    assert first["text"] == "one\n" and not first["missing"]
    with open(fake_os["root"] / "projhash" / SID / "tasks" / "bout.output", "ab") as fh:
        fh.write(b"two\n")
    nxt = client.get(f"/api/ws/{slug}/shells/bout/output", params={"offset": first["offset"]}).json()
    assert nxt["text"] == "two\n"
    shells.record(ws / ".hivemind", "bgone", tool="Bash", command="x", session_id=SID)
    assert client.get(f"/api/ws/{slug}/shells/bgone/output").json()["missing"]


def test_api_stop_kills_only_that_shell_and_marks_it(client, ws, slug, fake_os):
    _shell(ws, fake_os, "bdb", "redis-server", running=True)
    _shell(ws, fake_os, "bweb", "npm run dev", running=True)
    res = client.post(f"/api/ws/{slug}/shells/bdb/stop")
    assert res.status_code == 200 and res.json()["killed"] == [4000]
    assert fake_os["killed"] == [4000]
    rows = {r["id"]: r for r in client.get(f"/api/ws/{slug}/shells").json()}
    assert rows["bdb"]["status"] == "stopped" and rows["bdb"]["stopped_by"] == "you"
    assert rows["bweb"]["status"] == "running"
    again = client.post(f"/api/ws/{slug}/shells/bdb/stop").json()
    assert again["killed"] == [] and "not running" in again["message"]


def test_api_stop_reports_a_failed_kill(client, ws, slug, fake_os, monkeypatch):
    _shell(ws, fake_os, "bstuck", "npm run dev", running=True)
    monkeypatch.setattr(shells, "kill", lambda procs: [])
    res = client.post(f"/api/ws/{slug}/shells/bstuck/stop")
    assert res.status_code == 409
    assert shells.get(ws / ".hivemind", "bstuck")["stopped"] is None


def test_api_remove_and_clear_keep_running_shells(client, ws, slug, fake_os):
    _shell(ws, fake_os, "brun", "npm run dev", running=True)
    _shell(ws, fake_os, "bdone", "uv run pytest", running=False)
    _shell(ws, fake_os, "bdone2", "uv run pytest", running=False)
    assert client.delete(f"/api/ws/{slug}/shells/brun").status_code == 409
    assert client.delete(f"/api/ws/{slug}/shells/bdone").status_code == 200
    assert client.post(f"/api/ws/{slug}/shells/clear").json()["removed"] == 1
    assert [e["id"] for e in shells.load(ws / ".hivemind")] == ["brun"]


def test_api_rejects_bad_and_unknown_ids(client, slug, fake_os):
    assert client.get(f"/api/ws/{slug}/shells/bad%20id").status_code == 422
    assert client.get(f"/api/ws/{slug}/shells/bmissing").status_code == 404
    assert client.post(f"/api/ws/{slug}/shells/bmissing/stop").status_code == 404


def test_shell_files_map_to_the_shells_topic():
    assert topics_for({"C:/w/.hivemind/shells/bmetro.json"}) == {"shells"}


class FakeProc:
    def __init__(self) -> None:
        self.code: int | None = None

    def poll(self) -> int | None:
        return self.code


@pytest.fixture
def updater(monkeypatch, tmp_path):
    procs: list[FakeProc] = []

    def start(mode="full"):
        p = FakeProc()
        procs.append(p)
        return p

    monkeypatch.setattr(app_api, "_state", app_api._new_state())
    monkeypatch.setattr(selfupdate, "availability", lambda: (True, ""))
    monkeypatch.setattr(selfupdate, "start", start)
    monkeypatch.setattr(selfupdate, "log_path", lambda: tmp_path / "update.log")
    return procs


def test_update_starts_once_and_reports_when_it_ends(client, updater, monkeypatch):
    assert client.get("/api/app/update").json()["running"] is False
    res = client.post("/api/app/update")
    assert res.status_code == 200 and res.json()["running"] and len(updater) == 1
    assert client.post("/api/app/update").status_code == 409
    updater[0].code = 1
    monkeypatch.setattr(selfupdate, "read_state", lambda: {"phase": "failed", "finished": 2.5, "exit_code": 1})
    done = client.get("/api/app/update").json()
    assert not done["running"] and done["exit_code"] == 1 and done["finished"]
    assert client.post("/api/app/update").status_code == 200 and len(updater) == 2


def test_update_is_refused_when_hivemind_cannot_rebuild(client, updater, monkeypatch):
    monkeypatch.setattr(selfupdate, "availability", lambda: (False, "no source folder"))
    res = client.post("/api/app/update")
    assert res.status_code == 412 and "no source folder" in res.json()["detail"]
    assert updater == []


def test_update_needs_the_token():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        assert c.post("/api/app/update").status_code == 401


def test_selfupdate_runs_the_desktop_update_without_the_server_token(monkeypatch, tmp_path):
    seen: dict = {}

    def fake_popen(cmd, **kw):
        seen["cmd"] = cmd
        seen.update(kw)
        return FakeProc()

    monkeypatch.setattr(selfupdate, "log_path", lambda: tmp_path / "update.log")
    monkeypatch.setattr(selfupdate.subprocess, "Popen", fake_popen)
    monkeypatch.setenv("HIVEMIND_SERVER_TOKEN", "secret")
    selfupdate.start()
    assert seen["cmd"][1:] == ["-m", "hivemind.devcheck", "desktop-update"]
    assert "HIVEMIND_SERVER_TOKEN" not in seen["env"]
    assert seen["stdin"] == subprocess.DEVNULL
    assert "Hivemind update started" in (tmp_path / "update.log").read_text(encoding="utf-8")


def test_selfupdate_finds_this_source_checkout():
    root = selfupdate.source_root()
    assert root is not None and (root / "desktop" / "package.json").is_file()


@pytest.mark.skipif(os.name != "nt", reason="the exe move only matters on Windows")
def test_running_app_keeps_going_while_the_new_version_builds(tmp_path, monkeypatch):
    ui = tmp_path / "desktop"
    (ui / "node_modules").mkdir(parents=True)
    release = ui / "src-tauri" / "target" / "release"
    (release / "bundle" / "nsis").mkdir(parents=True)
    (release / "bundle" / "nsis" / "Hivemind_0.1.0_x64-setup.exe").write_bytes(b"x")
    exe = release / "hivemind-desktop.exe"
    exe.write_bytes(b"old")
    monkeypatch.setattr(devcheck, "repo_root", lambda: tmp_path)
    monkeypatch.setattr("shutil.which", lambda name: "pnpm")
    monkeypatch.setattr(devcheck.time, "sleep", lambda s: None)
    steps: list[str] = []
    running = {"on": True}

    def fake_run(title, args, root):
        steps.append(f"{title}:{'running' if running['on'] else 'closed'}:{'exe' if exe.exists() else 'moved'}")
        if title.startswith("build"):
            exe.write_bytes(b"new")
        return True

    def fake_kill(args, **kw):
        steps.append("kill")
        running["on"] = False

    monkeypatch.setattr(devcheck, "_run", fake_run)
    monkeypatch.setattr(devcheck, "_app_running", lambda: running["on"])
    monkeypatch.setattr(devcheck.subprocess, "run", fake_kill)
    assert devcheck.desktop_update(build=True, launch=False) == 0
    assert steps[0] == "build Hivemind Desktop:running:moved"
    assert steps.index("kill") < next(i for i, s in enumerate(steps) if s.startswith("install"))
    assert not list(release.glob("hivemind-desktop.*.old"))


@pytest.mark.skipif(os.name != "nt", reason="the exe move only matters on Windows")
def test_failed_build_puts_the_old_exe_back(tmp_path, monkeypatch):
    ui = tmp_path / "desktop"
    (ui / "node_modules").mkdir(parents=True)
    release = ui / "src-tauri" / "target" / "release"
    release.mkdir(parents=True)
    exe = release / "hivemind-desktop.exe"
    exe.write_bytes(b"old")
    monkeypatch.setattr(devcheck, "repo_root", lambda: tmp_path)
    monkeypatch.setattr("shutil.which", lambda name: "pnpm")
    monkeypatch.setattr(devcheck, "_run", lambda title, args, root: False)
    monkeypatch.setattr(devcheck, "_app_running", lambda: True)
    assert devcheck.desktop_update(build=True, launch=False) == 1
    assert exe.read_bytes() == b"old" and not list(release.glob("*.old"))


def test_new_workspaces_put_the_manager_on_opus(ws):
    from hivemind.launch import claude_args, manager_model

    assert manager_model(ws) == "opus"
    assert claude_args(ws, resume=False)[1:3] == ["--model", "opus"]
    assert "You run on Opus at high effort" in (ws / "CLAUDE.local.md").read_text(encoding="utf-8")


def test_desktop_switches_the_manager_model(client, ws, slug):
    from hivemind.launch import manager_model
    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import load_json

    res = client.post(f"/api/ws/{slug}/manager/model", json={"model": "sonnet"})
    assert res.status_code == 200 and "Sonnet" in res.json()["message"]
    assert manager_model(ws) == "sonnet"
    assert load_json(WorkspacePaths(ws).claude_settings_local, {})["model"] == "sonnet"
    assert client.post(f"/api/ws/{slug}/manager/model", json={"model": "opus"}).status_code == 200
    assert manager_model(ws) == "opus"
    assert client.post(f"/api/ws/{slug}/manager/model", json={"model": "haiku"}).status_code == 422
    assert manager_model(ws) == "opus"
