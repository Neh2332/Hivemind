from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path


def repo_root() -> Path:
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / "pyproject.toml").is_file() and (parent / "tests").is_dir():
            return parent
    raise SystemExit("hm-dev only works from a Hivemind source checkout (tests/ not found).")


def _env() -> dict:
    env = {k: v for k, v in os.environ.items() if k not in ("NO_COLOR", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT")}
    env["PYTHONUTF8"] = "1"
    return env


def _run(title: str, args: list[str], root: Path) -> bool:
    print(f"\n== {title}", flush=True)
    t = time.perf_counter()
    ok = subprocess.run(args, cwd=root, env=_env()).returncode == 0
    print(f"== {title}: {'passed' if ok else 'FAILED'} in {time.perf_counter() - t:.0f}s", flush=True)
    return ok


def desktop_steps(root: Path, fast: bool = True) -> list[tuple[str, list[str]]]:
    from shutil import which

    ui = root / "desktop"
    pnpm = which("pnpm")
    if not (ui / "node_modules").is_dir() or not pnpm:
        return []
    steps = [
        ("desktop typecheck", [pnpm, "--dir", str(ui), "exec", "tsc", "-b", "--noEmit"]),
        ("desktop UI tests", [pnpm, "--dir", str(ui), "exec", "vitest", "run"]),
    ]
    if not fast:
        steps.append(("desktop performance budgets", [pnpm, "--dir", str(ui), "exec", "vitest", "run", "--mode", "perf", "src/test/chatperf.test.tsx"]))
    return steps


def check(all_tests: bool, fast: bool, tui: bool = False) -> int:
    root = repo_root()
    py = sys.executable
    steps = [("ruff", [py, "-m", "ruff", "check", "src", "tests"])]
    base = [py, "-m", "pytest", "-q", "-p", "no:cacheprovider"]
    parallel: list[str] = []
    try:
        import xdist  # noqa: F401

        parallel = ["-n", "auto"]
    except ImportError:
        pass
    steps.append(("unit, security, server", [*base, *parallel, "-m", "not e2e and not perf and not snapshot and not tui"]))
    if tui:
        steps.append(("frozen TUI", [*base, *parallel, "-m", "tui and not e2e and not perf and not snapshot"]))
    if not fast:
        if tui:
            steps.append(("visual snapshots (TUI)", [*base, "-m", "snapshot"]))
        steps.append(("performance budgets", [*base, "-m", "perf and not tui"]))
        if tui:
            steps.append(("performance budgets (TUI)", [*base, "-m", "perf and tui"]))
    if all_tests:
        steps.append(("real-terminal E2E", [*base, "-m", "e2e", "-s"]))
    steps += desktop_steps(root, fast)
    results = [(title, _run(title, args, root)) for title, args in steps]
    print("\nSummary")
    for title, ok in results:
        print(f"  {'ok  ' if ok else 'FAIL'} {title}")
    return 0 if all(ok for _, ok in results) else 1


def snapshots(update: bool) -> int:
    root = repo_root()
    args = [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-m", "snapshot", "tests/snapshots"]
    if update:
        args.append("--snapshot-update")
    ok = _run("snapshots" + (" (updating)" if update else ""), args, root)
    report = root / "snapshot_report.html"
    if not ok and report.exists():
        print(f"Changed screens: {report}")
        if os.name == "nt":
            os.startfile(str(report))
    return 0 if ok else 1


APP_PROCESSES = ("Hivemind.exe", "hivemind-desktop.exe")


def _app_running() -> bool:
    if os.name != "nt":
        return False
    out = subprocess.run(["tasklist", "/FO", "CSV", "/NH"], capture_output=True, text=True).stdout.lower()
    return any(f'"{name.lower()}"' in out for name in APP_PROCESSES)


def _close_app() -> bool:
    if not _app_running():
        return True
    print("Closing Hivemind Desktop so it can be updated. Your chats and notes are saved on disk and resume after the update.", flush=True)
    for name in APP_PROCESSES:
        subprocess.run(["taskkill", "/IM", name], capture_output=True)
    for _ in range(40):
        if not _app_running():
            return True
        time.sleep(0.25)
    for name in APP_PROCESSES:
        subprocess.run(["taskkill", "/F", "/IM", name], capture_output=True)
    for _ in range(20):
        if not _app_running():
            return True
        time.sleep(0.25)
    print("Hivemind Desktop didn't close. Close it yourself, then run this again.", file=sys.stderr)
    return False


def _move_aside(exe: Path) -> Path | None:
    if os.name != "nt" or not exe.exists():
        return None
    target = exe.with_name(f"{exe.stem}.{int(time.time())}.old")
    try:
        os.replace(exe, target)
        return target
    except OSError:
        return None


def _remove_old(exe: Path) -> None:
    for old in exe.parent.glob(f"{exe.stem}.*.old"):
        try:
            old.unlink()
        except OSError:
            pass


LOCK_MAX_AGE_S = 7200
LOCK_UNREADABLE_S = 60
SYNCHRONIZE = 0x00100000
WAIT_TIMEOUT = 0x102


def lock_path() -> Path:
    from hivemind.paths import global_home

    return global_home() / "update.lock"


def _pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if sys.platform == "win32":
        import ctypes

        k = ctypes.windll.kernel32
        handle = k.OpenProcess(SYNCHRONIZE, False, pid)
        if not handle:
            return False
        try:
            return k.WaitForSingleObject(handle, 0) == WAIT_TIMEOUT
        finally:
            k.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def lock_holder() -> int | None:
    path = lock_path()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        pid, started = int(data["pid"]), float(data["started"])
    except (OSError, ValueError, KeyError, TypeError):
        try:
            return 0 if time.time() - path.stat().st_mtime < LOCK_UNREADABLE_S else None
        except OSError:
            return None
    if time.time() - started > LOCK_MAX_AGE_S or not _pid_alive(pid):
        return None
    return pid


def _lock() -> int | None:
    path = lock_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    for _ in range(3):
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            holder = lock_holder()
            if holder is not None:
                return holder
            try:
                path.unlink()
            except OSError:
                pass
            continue
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump({"pid": os.getpid(), "started": time.time()}, fh)
        return None
    return lock_holder() or 0


def _unlock() -> None:
    path = lock_path()
    try:
        if json.loads(path.read_text(encoding="utf-8")).get("pid") == os.getpid():
            path.unlink()
    except (OSError, ValueError, AttributeError):
        pass


def _write_json(name: str, data: dict) -> None:
    from hivemind.atomicio import write_text
    from hivemind.paths import global_home

    try:
        write_text(global_home() / name, json.dumps(data, indent=2) + "\n")
    except OSError:
        pass


def _record(state: dict, **fields) -> None:
    state.update(fields)
    _write_json("update.json", state)


def _head(root: Path) -> str:
    from hivemind.gitexclude import _git

    proc = _git(root, "rev-parse", "HEAD")
    return proc.stdout.strip() if proc is not None and proc.returncode == 0 else ""


def _prior_build_head() -> str:
    from hivemind.paths import global_home

    try:
        data = json.loads((global_home() / "update.json").read_text(encoding="utf-8"))
        return str(data["head"]) if data["phase"] == "built" else ""
    except (OSError, ValueError, KeyError, TypeError):
        return ""


def _open_app(launch: bool) -> None:
    if launch:
        from hivemind.desktop import launch as open_app

        ok, message = open_app()
        print(message)


def _update_steps(root: Path, mode: str, launch: bool, state: dict) -> tuple[int, str]:
    from shutil import which

    ui = root / "desktop"
    if mode == "restart":
        _record(state, phase="restarting")
        if not _close_app():
            return 1, "Hivemind Desktop didn't close."
        _open_app(launch)
        return 0, ""
    pnpm = which("pnpm")
    if not pnpm:
        print("pnpm is not on PATH. Install Node.js and pnpm first.", file=sys.stderr)
        return 2, "pnpm is not on PATH."
    if not (ui / "node_modules").is_dir() and not _run("install UI packages", [pnpm, "--dir", str(ui), "install"], root):
        return 1, "Installing the UI packages failed."
    exe = ui / "src-tauri" / "target" / "release" / "hivemind-desktop.exe"
    if mode in ("build", "full"):
        _record(state, phase="building")
        moved = None
        if _app_running():
            moved = _move_aside(exe)
            if moved is not None:
                print("Hivemind Desktop keeps running while the new version builds. It closes only for the install.", flush=True)
            elif mode == "build":
                print("Hivemind Desktop is using its program file. Restart it to update, or close it and build again.", file=sys.stderr)
                return 1, "Hivemind Desktop is using its program file."
            elif not _close_app():
                return 1, "Hivemind Desktop didn't close."
        if not _run("build Hivemind Desktop", [pnpm, "--dir", str(ui), "tauri", "build"], root):
            if moved is not None and not exe.exists():
                try:
                    os.replace(moved, exe)
                except OSError:
                    pass
            return 1, "The build failed."
        if mode == "build":
            return 0, ""
    bundle = ui / "src-tauri" / "target" / "release" / "bundle" / "nsis"
    setups = sorted(bundle.glob("*-setup.exe"), key=lambda q: q.stat().st_mtime, reverse=True)
    if not setups:
        print(f"No installer in {bundle}. Run without --no-build.", file=sys.stderr)
        return 1, "No installer found."
    _record(state, phase="installing")
    if os.name != "nt":
        print(f"Installer: {setups[0]}")
        return 0, ""
    if not _close_app():
        return 1, "Hivemind Desktop didn't close."
    if not _run(f"install {setups[0].name}", [str(setups[0]), "/S"], root):
        return 1, "The installer failed."
    _remove_old(exe)
    _write_json("desktop-build.json", {"v": 1, "commit": state["head"], "built_at": setups[0].stat().st_mtime, "installed_at": time.time()})
    print("Hivemind Desktop is updated. Your workspaces, notes and chats were not touched.")
    _open_app(launch)
    return 0, ""


def desktop_update(build: bool, launch: bool, mode: str | None = None) -> int:
    mode = mode or ("full" if build else "install")
    holder = _lock()
    if holder is not None:
        print(f"Another Hivemind update is running (process {holder}).", file=sys.stderr)
        return 3
    state: dict = {"v": 1, "mode": mode, "phase": "", "pid": os.getpid(), "started": time.time(), "finished": None, "exit_code": None, "head": "", "message": ""}
    try:
        root = repo_root()
        state["head"] = (_prior_build_head() if mode == "install" else "") or _head(root)
        code, message = _update_steps(root, mode, launch, state)
        done = "built" if mode == "build" else "done"
        _record(state, phase=done if code == 0 else "failed", finished=time.time(), exit_code=code, message=message)
        return code
    except BaseException:
        _record(state, phase="failed", finished=time.time(), exit_code=1, message="The update stopped unexpectedly.")
        raise
    finally:
        _unlock()


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(prog="hm-dev", description="Hivemind developer checks")
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("check", help="lint and run the test suite")
    c.add_argument("--all", action="store_true", help="also run the real-terminal E2E tests")
    c.add_argument("--fast", action="store_true", help="skip snapshots, performance budgets and E2E")
    c.add_argument("--tui", action="store_true", help="also run the frozen terminal app's tests and snapshots")
    s = sub.add_parser("snapshots", help="compare visual snapshots and open the report")
    s.add_argument("--update", action="store_true", help="approve the current screens as the new baseline")
    d = sub.add_parser("desktop-update", help="rebuild Hivemind Desktop and install it over the current version")
    d.add_argument("--no-build", action="store_true", help="install the last build without rebuilding")
    d.add_argument("--build-only", action="store_true", help="build now and leave the install for later")
    d.add_argument("--restart-only", action="store_true", help="close and reopen the app without building or installing")
    d.add_argument("--no-launch", action="store_true", help="don't open the app afterwards")
    args = p.parse_args(argv)
    if args.cmd == "check":
        sys.exit(check(args.all, args.fast, args.tui))
    if args.cmd == "desktop-update":
        mode = "build" if args.build_only else "restart" if args.restart_only else "install" if args.no_build else "full"
        sys.exit(desktop_update(mode in ("build", "full"), not args.no_launch, mode))
    sys.exit(snapshots(args.update))


if __name__ == "__main__":
    main()
