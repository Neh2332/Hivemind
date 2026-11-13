from __future__ import annotations

import os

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
