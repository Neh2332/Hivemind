from __future__ import annotations

import json
import os
import subprocess
import sys
import time

import pytest

from hivemind import devcheck


@pytest.fixture
def fake_repo(tmp_path, monkeypatch):
    ui = tmp_path / "desktop"
    (ui / "node_modules").mkdir(parents=True)
    bundle = ui / "src-tauri" / "target" / "release" / "bundle" / "nsis"
    bundle.mkdir(parents=True)
    (bundle / "Hivemind_0.1.0_x64-setup.exe").write_bytes(b"x")
    monkeypatch.setattr(devcheck, "repo_root", lambda: tmp_path)
    monkeypatch.setattr("shutil.which", lambda name: "pnpm")
    monkeypatch.setattr(devcheck.time, "sleep", lambda s: None)
    return tmp_path


def test_app_is_closed_before_the_build_so_the_exe_can_be_replaced(fake_repo, monkeypatch):
    steps: list[str] = []
    running = {"on": True}

    def fake_run(title, args, root):
        steps.append(f"run:{title}:{'running' if running['on'] else 'closed'}")
        return True

    def fake_kill(args, **kw):
        steps.append("kill")
        running["on"] = False

    monkeypatch.setattr(devcheck, "_run", fake_run)
    monkeypatch.setattr(devcheck, "_app_running", lambda: running["on"])
    monkeypatch.setattr(devcheck.subprocess, "run", fake_kill)
    assert devcheck.desktop_update(build=True, launch=False) == 0
    build = next(i for i, s in enumerate(steps) if s.startswith("run:build"))
    assert "kill" in steps[:build]
    assert steps[build].endswith(":closed")
    if os.name == "nt":
        assert any(s.startswith("run:install") and s.endswith(":closed") for s in steps)


def test_app_that_will_not_close_stops_the_update_before_building(fake_repo, monkeypatch):
    ran: list[str] = []
    monkeypatch.setattr(devcheck, "_run", lambda title, args, root: ran.append(title) or True)
    monkeypatch.setattr(devcheck, "_app_running", lambda: True)
    monkeypatch.setattr(devcheck.subprocess, "run", lambda args, **kw: None)
    assert devcheck.desktop_update(build=True, launch=False) == 1
    assert ran == []


def test_force_close_is_used_when_a_normal_close_is_ignored(fake_repo, monkeypatch):
    calls: list[list[str]] = []
    running = {"on": True}

    def fake_kill(args, **kw):
        calls.append(list(args))
        if "/F" in args:
            running["on"] = False

    monkeypatch.setattr(devcheck, "_app_running", lambda: running["on"])
    monkeypatch.setattr(devcheck.subprocess, "run", fake_kill)
    assert devcheck._close_app()
    assert any("/F" not in c for c in calls) and any("/F" in c for c in calls)


def check_steps(tmp_path, monkeypatch, **kw) -> dict[str, list[str]]:
    ran: dict[str, list[str]] = {}
    monkeypatch.setattr(devcheck, "repo_root", lambda: tmp_path)
    monkeypatch.setattr(devcheck, "_run", lambda title, args, root: ran.setdefault(title, list(args)) is not None)
    assert devcheck.check(all_tests=False, **kw) == 0
    return {title: args[-1] for title, args in ran.items() if "pytest" in args}


def test_default_check_skips_tui_and_snapshots(tmp_path, monkeypatch):
    marks = check_steps(tmp_path, monkeypatch, fast=False)
    assert "snapshot" not in marks.values()
    assert "not tui" in marks["unit, security, server"]
    assert marks["performance budgets"] == "perf and not tui"
    assert not any(m.startswith("tui") or m == "perf and tui" for m in marks.values())


def test_tui_flag_adds_tui_steps(tmp_path, monkeypatch):
    fast = check_steps(tmp_path, monkeypatch, fast=True, tui=True)
    assert fast["frozen TUI"] == "tui and not e2e and not perf and not snapshot"
    assert "snapshot" not in fast.values() and not any(m.startswith("perf") for m in fast.values())
    full = check_steps(tmp_path, monkeypatch, fast=False, tui=True)
    assert full["visual snapshots (TUI)"] == "snapshot"
    assert full["performance budgets (TUI)"] == "perf and tui"


def state_file():
    from hivemind.paths import global_home

    return json.loads((global_home() / "update.json").read_text(encoding="utf-8"))


@pytest.fixture
def steps(fake_repo, monkeypatch):
    log: list[str] = []
    monkeypatch.setattr(devcheck, "_run", lambda title, args, root: log.append(title) or True)
    monkeypatch.setattr(devcheck, "_app_running", lambda: False)
    monkeypatch.setattr(devcheck, "_close_app", lambda: log.append("close") or True)
    monkeypatch.setattr(devcheck, "_head", lambda root: "abc1234")
    return log


def write_lock(pid: int, started: float) -> None:
    devcheck.lock_path().parent.mkdir(parents=True, exist_ok=True)
    devcheck.lock_path().write_text(json.dumps({"pid": pid, "started": started}), encoding="utf-8")


def dead_pid() -> int:
    proc = subprocess.Popen([sys.executable, "-c", "pass"])
    proc.wait()
    return proc.pid


def test_live_lock_blocks_a_second_update_and_stays(steps):
    write_lock(os.getpid(), time.time())
    assert devcheck.desktop_update(build=True, launch=False) == 3
    assert steps == []
    assert json.loads(devcheck.lock_path().read_text(encoding="utf-8"))["pid"] == os.getpid()


@pytest.mark.parametrize("stale", ["dead pid", "older than two hours"])
def test_stale_lock_is_replaced(steps, stale, monkeypatch):
    seen: list[dict] = []
    if stale == "dead pid":
        write_lock(dead_pid(), time.time())
    else:
        write_lock(os.getpid(), time.time() - devcheck.LOCK_MAX_AGE_S - 5)
    monkeypatch.setattr(devcheck, "_run", lambda title, args, root: seen.append(json.loads(devcheck.lock_path().read_text(encoding="utf-8"))) or True)
    assert devcheck.desktop_update(build=True, launch=False, mode="build") == 0
    assert seen and seen[0]["pid"] == os.getpid() and seen[0]["started"] > time.time() - 60
    assert not devcheck.lock_path().exists()


def test_lock_holder_ignores_missing_and_dead(fake_repo):
    assert devcheck.lock_holder() is None
    write_lock(dead_pid(), time.time())
    assert devcheck.lock_holder() is None
    write_lock(os.getpid(), time.time())
    assert devcheck.lock_holder() == os.getpid()
    assert not devcheck._pid_alive(0)


def test_build_only_builds_records_built_and_never_installs(steps):
    assert devcheck.desktop_update(build=True, launch=False, mode="build") == 0
    assert steps == ["build Hivemind Desktop"]
    state = state_file()
    assert (state["mode"], state["phase"], state["exit_code"], state["head"]) == ("build", "built", 0, "abc1234")
    assert state["finished"] and state["pid"] == os.getpid()
    from hivemind.paths import global_home

    assert not (global_home() / "desktop-build.json").exists()


def test_install_only_records_done_and_the_installed_commit(steps):
    from hivemind.paths import global_home

    global_home().mkdir(parents=True, exist_ok=True)
    (global_home() / "update.json").write_text(json.dumps({"phase": "built", "head": "built99"}), encoding="utf-8")
    assert devcheck.desktop_update(build=False, launch=False) == 0
    assert not any(s.startswith("build") for s in steps)
    state = state_file()
    assert (state["mode"], state["phase"], state["head"]) == ("install", "done", "built99")
    if os.name == "nt":
        assert any(s.startswith("install") for s in steps)
        info = json.loads((global_home() / "desktop-build.json").read_text(encoding="utf-8"))
        assert info["commit"] == "built99" and info["installed_at"] >= info["built_at"]


def test_restart_only_closes_and_never_builds_or_installs(steps):
    assert devcheck.desktop_update(build=False, launch=False, mode="restart") == 0
    assert steps == ["close"]
    assert state_file()["phase"] == "done"


def test_failed_build_records_failed_and_restores_the_exe(steps, fake_repo, monkeypatch):
    exe = fake_repo / "desktop" / "src-tauri" / "target" / "release" / "hivemind-desktop.exe"
    exe.parent.mkdir(parents=True, exist_ok=True)
    exe.write_bytes(b"old")
    monkeypatch.setattr(devcheck, "_app_running", lambda: True)
    monkeypatch.setattr(devcheck, "_run", lambda title, args, root: False)
    assert devcheck.desktop_update(build=True, launch=False) == 1
    state = state_file()
    assert (state["phase"], state["exit_code"], state["message"]) == ("failed", 1, "The build failed.")
    assert exe.read_bytes() == b"old"
    assert not devcheck.lock_path().exists()


def test_missing_installer_records_failed(steps, fake_repo):
    for f in (fake_repo / "desktop" / "src-tauri" / "target" / "release" / "bundle" / "nsis").glob("*"):
        f.unlink()
    assert devcheck.desktop_update(build=False, launch=False) == 1
    assert state_file()["message"] == "No installer found."


def test_lock_is_removed_when_the_update_raises(steps, monkeypatch):
    def boom(title, args, root):
        raise RuntimeError("boom")

    monkeypatch.setattr(devcheck, "_run", boom)
    with pytest.raises(RuntimeError):
        devcheck.desktop_update(build=True, launch=False)
    assert not devcheck.lock_path().exists()
    assert state_file()["phase"] == "failed"


def test_lock_is_removed_after_a_successful_run(steps):
    assert devcheck.desktop_update(build=True, launch=False) == 0
    assert not devcheck.lock_path().exists()


@pytest.mark.parametrize(
    "flags, mode, build",
    [([], "full", True), (["--no-build"], "install", False), (["--build-only"], "build", True), (["--restart-only"], "restart", False)],
)
def test_flags_pick_the_mode(monkeypatch, flags, mode, build):
    calls: list[tuple] = []
    monkeypatch.setattr(devcheck, "desktop_update", lambda b, launch, m: calls.append((b, launch, m)) or 0)
    with pytest.raises(SystemExit):
        devcheck.main(["desktop-update", *flags, "--no-launch"])
    assert calls == [(build, False, mode)]
