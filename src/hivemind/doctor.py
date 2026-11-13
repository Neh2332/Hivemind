from __future__ import annotations

import json
import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from hivemind import gitops
from hivemind.init import claude_mem_installed
from hivemind.memory import ClaudeMemClient
from hivemind.paths import find_workspace_root, global_home, safe_which
from hivemind.registry import load_registry

IS_WINDOWS = os.name == "nt"


@dataclass
class Check:
    name: str
    ok: bool
    detail: str
    fix: str = ""
    warn_only: bool = False


def _version(cmd: list[str]) -> str:
    from hivemind.paths import safe_which

    try:
        exe = safe_which(cmd[0])
        if exe is None:
            return ""
        cmd = [exe, *cmd[1:]]
        flags = subprocess.CREATE_NO_WINDOW if hasattr(subprocess, "CREATE_NO_WINDOW") else 0
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=10, creationflags=flags)
        return (out.stdout or out.stderr).strip().splitlines()[0] if (out.stdout or out.stderr) else ""
    except Exception:
        return ""


def wt_font() -> str | None:
    base = Path(os.environ.get("LOCALAPPDATA", "")) / "Packages"
    for pkg in ("Microsoft.WindowsTerminal_8wekyb3d8bbwe", "Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe"):
        p = base / pkg / "LocalState" / "settings.json"
        if p.exists():
            try:
                text = p.read_text(encoding="utf-8")
                import re

                m = re.search(r'"face"\s*:\s*"([^"]+)"', text) or re.search(r'"fontFace"\s*:\s*"([^"]+)"', text)
                return m.group(1) if m else "Cascadia Mono (default)"
            except OSError:
                return None
    return None


def run_checks(fix: bool = False) -> list[Check]:
    checks: list[Check] = []
    v = sys.version_info
    checks.append(Check("Python", v >= (3, 11), f"{v.major}.{v.minor}.{v.micro}", "Install Python 3.11+ (uv python install 3.12)"))
    git = safe_which("git")
    checks.append(Check("Git", bool(git), _version(["git", "--version"]) if git else "not found",
                        "winget install Git.Git" if IS_WINDOWS else "Install git with your package manager"))
    claude = safe_which("claude")
    checks.append(Check("Claude Code", bool(claude), _version(["claude", "--version"]) if claude else "not found",
                        "Install Claude Code: https://code.claude.com/docs/en/setup"))
    hook = safe_which("hivemind-hook")
    checks.append(Check("hivemind-hook on PATH", bool(hook), hook or "not found",
                        "Reinstall: uv tool install --force <path-to-hivemind>  (puts hivemind, hm and hivemind-hook on PATH)"))
    hm = safe_which("hm")
    checks.append(Check("hm alias on PATH", bool(hm), hm or "not found", "Reinstall with uv tool install", warn_only=True))
    if IS_WINDOWS:
        wt = safe_which("wt")
        checks.append(Check("Windows Terminal", bool(wt), wt or "not installed (falls back to separate console windows)",
                            "winget install Microsoft.WindowsTerminal", warn_only=True))
        in_wt = bool(os.environ.get("WT_SESSION"))
        in_vscode = os.environ.get("TERM_PROGRAM") == "vscode"
        checks.append(Check("Terminal", in_wt or in_vscode,
                            "Windows Terminal" if in_wt else "VS Code terminal" if in_vscode else "legacy console (conhost): mouse, color and Unicode may be unreliable",
                            "Open Windows Terminal and run hm there", warn_only=True))
        font = wt_font()
        if font is not None:
            good = "cascadia" in font.lower() or "nerd" in font.lower()
            checks.append(Check("Terminal font", good, font, "Set the profile font to Cascadia Mono in Windows Terminal settings", warn_only=True))
        checks.append(Check("PYTHONUTF8", os.environ.get("PYTHONUTF8") == "1" or sys.flags.utf8_mode == 1,
                            "set" if os.environ.get("PYTHONUTF8") == "1" else "not set (Hivemind forces UTF-8 for its own I/O)",
                            "setx PYTHONUTF8 1", warn_only=True))
        if git:
            lp = gitops.run(Path.cwd(), "config", "--global", "--get", "core.longpaths", check=False).stdout.strip()
            ok = lp == "true"
            if not ok and fix:
                gitops.run(Path.cwd(), "config", "--global", "core.longpaths", "true", check=False)
                ok, lp = True, "true (fixed)"
            checks.append(Check("git core.longpaths", ok, lp or "unset", "hm doctor --fix (runs git config --global core.longpaths true)"))
    else:
        checks.append(Check("tmux", bool(safe_which("tmux")), safe_which("tmux") or "not found", "Install tmux", warn_only=True))
    home = global_home()
    checks.append(Check("Global config", home.exists(), str(home), "Run hm init in a folder (creates it)", warn_only=True))
    regs = load_registry()
    checks.append(Check("Workspaces", True, f"{len(regs)} registered"))
    mem = claude_mem_installed()
    if mem:
        h = ClaudeMemClient().health()
        checks.append(Check("claude-mem", True, f"installed, worker {'running ' + str(h.get('version', '')) if h else 'not running'}. "
                            "It uses separately metered background usage while enabled; Hivemind defaults to native memory.", warn_only=True))
    from hivemind import connect, editor

    for r in connect.status():
        checks.append(Check(f"Connected: {r.target}", r.ok, r.detail, f"hm connect {r.target}", warn_only=True))
    checks.append(Check("Editor", True, f"{editor.label()} (palette 'Editor:' or editor: in ~/.hivemind/ui.yaml)", warn_only=True))
    root = find_workspace_root()
    if root:
        settings = root / ".claude" / "settings.local.json"
        hooked = False
        for candidate in (settings, root / ".claude" / "settings.json"):
            try:
                data = json.loads(candidate.read_text(encoding="utf-8"))
            except Exception:
                continue
            if "hivemind-hook" in json.dumps(data.get("hooks", {})):
                hooked = True
                settings = candidate
                break
        checks.append(Check("Workspace hooks", hooked, str(settings), "Run hm init in the workspace"))
        errs = root / ".hivemind" / "hook-errors.log"
        if errs.exists() and errs.stat().st_size:
            checks.append(Check("Hook errors", False, f"{errs} has entries", "Read the log; hooks never block Claude, but events may be missing", warn_only=True))
        from hivemind import budget

        over = budget.warnings(root)
        checks.append(Check("Context budget", not over, "; ".join(over) if over else "instructions and memory handoff are within budget",
                            "Trim the files over budget; they cost tokens on every run", warn_only=True))
    return checks


DEFENDER_HELP = (
    "Windows Defender real-time scanning of .git folders and constant event-log writes can cause lag.\n"
    "Optional, and it reduces malware scanning for these folders. If you choose to, run in an elevated PowerShell:\n"
    "  Add-MpPreference -ExclusionPath \"$env:USERPROFILE\\Hivemind\""
)


def report(fix: bool = False) -> tuple[str, bool]:
    lines = []
    all_ok = True
    for c in run_checks(fix=fix):
        mark = "ok  " if c.ok else ("warn" if c.warn_only else "FAIL")
        if not c.ok and not c.warn_only:
            all_ok = False
        lines.append(f"[{mark}] {c.name}: {c.detail}")
        if not c.ok and c.fix:
            lines.append(f"       fix: {c.fix}")
    if IS_WINDOWS:
        lines.append("")
        lines.append(DEFENDER_HELP)
    return "\n".join(lines), all_ok
