from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

EXE_NAMES = ("Hivemind.exe", "hivemind-desktop.exe") if sys.platform == "win32" else ("hivemind-desktop", "Hivemind")
VIEWS = ("home", "chat", "team", "board", "build", "review", "plans", "activity", "channels", "notes", "git", "github", "files", "memory", "security", "settings", "gelato", "gelato-area", "gelato-drafts", "gelato-skills", "inbox", "run", "history", "context", "usage", "environment", "notifications")


def repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def candidates() -> list[Path]:
    out: list[Path] = []
    env = os.environ.get("HIVEMIND_DESKTOP", "").strip()
    if env:
        out.append(Path(env).expanduser())
    local = os.environ.get("LOCALAPPDATA")
    if local:
        for folder in ("Hivemind", "Programs/Hivemind"):
            out += [Path(local) / folder / name for name in EXE_NAMES]
    if sys.platform == "darwin":
        out.append(Path("/Applications/Hivemind.app/Contents/MacOS/hivemind-desktop"))
    target = repo_root() / "desktop" / "src-tauri" / "target"
    out += [target / "release" / name for name in EXE_NAMES]
    out += [target / "debug" / name for name in EXE_NAMES]
    return out


def find_app() -> Path | None:
    return next((p for p in candidates() if p.is_file()), None)


def target_for(where: str | None, view: str | None) -> str:
    from hivemind.paths import find_workspace_root

    target = ""
    if where:
        p = Path(where).expanduser()
        root = find_workspace_root(p.resolve()) if p.exists() else None
        target = str(root) if root else where
    else:
        root = find_workspace_root(Path.cwd())
        target = str(root) if root else ""
    if view:
        target = f"{target}#{view}"
    return target


def launch(where: str | None = None, view: str | None = None) -> tuple[bool, str]:
    if view and view not in VIEWS:
        return False, f"Unknown view '{view}'. Pick one of: {', '.join(VIEWS)}."
    app = find_app()
    if app is None:
        return False, (
            "Hivemind Desktop isn't installed or built yet. Build it with:\n"
            f"  cd \"{repo_root() / 'desktop'}\"\n  pnpm install\n  pnpm tauri build\n"
            "then run the installer from desktop/src-tauri/target/release/bundle/nsis, or set HIVEMIND_DESKTOP to the app."
        )
    target = target_for(where, view)
    args = [str(app), *([target] if target else [])]
    flags = 0
    if sys.platform == "win32":
        flags = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    env = {k: v for k, v in os.environ.items() if k not in ("HIVEMIND_SERVER_TOKEN", "HIVEMIND_TOKEN")}
    subprocess.Popen(args, cwd=str(app.parent), env=env, creationflags=flags, stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
    return True, f"Opened Hivemind Desktop{f' on {target}' if target else ''}."
