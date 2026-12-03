from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

from hivemind.paths import WorkspacePaths, slugify
from hivemind.store.files import load_json
from hivemind.transcripts import list_session_files, project_dir

IS_WINDOWS = os.name == "nt"


def hivemind_exe() -> str:
    from hivemind.paths import safe_which

    found = safe_which("hivemind")
    return found or f'"{sys.executable}" -m hivemind'


def manager_model(root: Path) -> str:
    from hivemind.store.files import load_team

    try:
        return load_team(WorkspacePaths(root)).manager.model
    except Exception:
        return "opus"


def mcp_config(root: Path) -> Path | None:
    mcp = WorkspacePaths(root).hm / "mcp.json"
    data = load_json(mcp, {}) if mcp.exists() else {}
    return mcp if isinstance(data, dict) and isinstance(data.get("mcpServers"), dict) and data["mcpServers"] else None


def claude_args(root: Path, resume: bool = True, session_id: str | None = None) -> list[str]:
    from hivemind.paths import safe_which

    args = [safe_which("claude") or "claude", "--model", manager_model(root)]
    mcp = mcp_config(root)
    if mcp:
        args += ["--mcp-config", str(mcp)]
    if not resume:
        return args
    sid = session_id or load_json(WorkspacePaths(root).session, {}).get("session_id")
    if sid and (project_dir(root) / f"{sid}.jsonl").exists():
        return args + ["--resume", sid]
    if list_session_files(root):
        return args + ["--continue"]
    return args


def wt_exe() -> str | None:
    from hivemind.paths import safe_which

    return safe_which("wt") if IS_WINDOWS else None


def has_wt() -> bool:
    return wt_exe() is not None


def safe_title(text: str) -> str:
    return re.sub(r"[^\w .()\[\]-]", "", text)[:60] or "Hivemind"


def has_tmux() -> bool:
    return shutil.which("tmux") is not None


def in_windows_terminal() -> bool:
    return bool(os.environ.get("WT_SESSION"))


def wt_command(root: Path, name: str, claude: list[str], window: str = "hivemind") -> list[str]:
    d = str(root)
    name = safe_title(name)
    hm = hivemind_exe()
    hm_argv = [hm] if not hm.startswith('"') else [sys.executable, "-m", "hivemind"]
    return [
        wt_exe() or "wt", "-w", window,
        "new-tab", "--title", name, "-d", d, *claude,
        ";", "split-pane", "-V", "--size", "0.45", "--title", f"{name} dashboard", "-d", d, *hm_argv, "dash",
    ]


def wt_lobby_command(window: str = "hivemind") -> list[str]:
    return ["wt", "-w", window, "new-tab", "--title", "Lobby", "hivemind", "lobby"]


def tmux_session(root: Path) -> str:
    return f"hm-{slugify(root.name)}"


def tmux_commands(root: Path, claude: list[str]) -> list[list[str]]:
    name = tmux_session(root)
    d = str(root)
    cl = " ".join(claude)
    return [
        ["tmux", "new-session", "-d", "-s", name, "-c", d, cl],
        ["tmux", "set-option", "-t", name, "mouse", "on"],
        ["tmux", "split-window", "-h", "-t", name, "-c", d, "-p", "45", "hivemind dash"],
        ["tmux", "select-pane", "-t", f"{name}:0.0"],
    ]


def _env() -> dict:
    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    return env


def spawn_console(args: list[str], cwd: Path, title: str = "") -> subprocess.Popen:
    if IS_WINDOWS:
        from hivemind.paths import comspec

        cmdline = subprocess.list2cmdline(args)
        if title:
            cmdline = f"title {safe_title(title)} && {cmdline}"
        return subprocess.Popen(
            [comspec(), "/k", cmdline],
            cwd=str(cwd),
            env=_env(),
            creationflags=subprocess.CREATE_NEW_CONSOLE,
        )
    term = shutil.which("x-terminal-emulator") or shutil.which("gnome-terminal")
    if term:
        return subprocess.Popen([term, "--", *args], cwd=str(cwd), env=_env())
    return subprocess.Popen(args, cwd=str(cwd), env=_env())


def launch_manager(root: Path, name: str, session_id: str | None = None, fresh: bool = False) -> str:
    claude = claude_args(root, resume=not fresh, session_id=session_id)
    if has_wt():
        subprocess.Popen([wt_exe() or "wt", "-w", "hivemind", "new-tab", "--title", safe_title(f"{name} manager"), "-d", str(root), *claude], env=_env())
        return f"Opened the {name} manager in a Windows Terminal tab: {' '.join(claude)}"
    if has_tmux() and not IS_WINDOWS:
        sess = tmux_session(root)
        if subprocess.run(["tmux", "has-session", "-t", sess], capture_output=True).returncode == 0:
            subprocess.run(["tmux", "new-window", "-t", sess, "-c", str(root), " ".join(claude)])
        else:
            subprocess.run(["tmux", "new-session", "-d", "-s", sess, "-c", str(root), " ".join(claude)])
        return f"Started the manager in tmux session {sess}. Attach with: tmux attach -t {sess}"
    spawn_console(claude, root, title=f"Hivemind {name} manager")
    return f"Opened the {name} manager in a new console window: {' '.join(claude)}"


def up(root: Path, name: str, fresh: bool = False, run_dashboard=None) -> str:
    claude = claude_args(root, resume=not fresh)
    if has_wt():
        subprocess.Popen(wt_command(root, name, claude), env=_env())
        return f"Opened {name} in Windows Terminal (window 'hivemind'): manager and dashboard panes."
    if has_tmux() and not IS_WINDOWS:
        sess = tmux_session(root)
        exists = subprocess.run(["tmux", "has-session", "-t", sess], capture_output=True).returncode == 0
        if not exists:
            for cmd in tmux_commands(root, claude):
                subprocess.run(cmd, check=False)
        if os.environ.get("TMUX"):
            os.execvp("tmux", ["tmux", "switch-client", "-t", sess])
        os.execvp("tmux", ["tmux", "attach", "-t", sess])
    spawn_console(claude, root, title=f"Hivemind {name} manager")
    if run_dashboard:
        run_dashboard()
        return ""
    return f"Opened the manager in a new console window. Run `hm dash` in {root} for the dashboard."
