from __future__ import annotations

import json
import math
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

TERM_RE = re.compile(r"^[0-9a-f]{12}\Z")
SESSION_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}\Z")
CTRL_RE = re.compile(r"[\x00-\x1f\x7f]")
CHAIN_TIMEOUT_S = 3.0
KILL_TIMEOUT_S = 2.0
CHAIN_ENV = "HIVEMIND_STATUSLINE_CHAIN"
MAX_STDIN = 1_048_576
MAX_OUT = 16_384
MAX_FILE = 65_536
MAX_NUMBER = 1e13
PRUNE_AGE_S = 7 * 86400
TMP_AGE_S = 3600
PRUNE_LIMIT = 500
OWN_COMMAND = "hivemind-hook statusline"
TEXT_FIELDS = {"model": (("id", 80), ("display_name", 80)), "effort": (("level", 16),)}
NUMBER_FIELDS = {
    "context_window": ("used_percentage", "context_window_size", "total_input_tokens", "total_output_tokens"),
    "cost": ("total_cost_usd", "total_duration_ms", "total_api_duration_ms", "total_lines_added", "total_lines_removed"),
}
WINDOWS = ("five_hour", "seven_day")
WINDOW_FIELDS = ("used_percentage", "resets_at")


def parse(raw: bytes) -> dict:
    if not isinstance(raw, bytes) or len(raw) > MAX_STDIN:
        return {}
    text = raw.decode("utf-8", errors="replace").lstrip("\ufeff")
    try:
        data = json.loads(text) if text.strip() else {}
    except Exception:
        return {}
    return data if isinstance(data, dict) else {}


def _num(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and 0 <= x <= MAX_NUMBER and math.isfinite(x)


def _text(x, limit: int) -> str | None:
    if not isinstance(x, str):
        return None
    return CTRL_RE.sub("", x)[:limit] or None


def _numbers(obj, keys: tuple[str, ...]) -> dict:
    if not isinstance(obj, dict):
        return {}
    return {k: obj[k] for k in keys if _num(obj.get(k))}


def trim(data: dict, term: str, now: float) -> dict:
    out: dict = {"v": 1, "term": term, "received_at": float(now)}
    if not isinstance(data, dict):
        return out
    sid = data.get("session_id")
    if isinstance(sid, str) and SESSION_RE.match(sid):
        out["session_id"] = sid
    version = _text(data.get("version"), 32)
    if version:
        out["version"] = version
    for key, fields in TEXT_FIELDS.items():
        obj = data.get(key)
        kept = {}
        if isinstance(obj, dict):
            for name, limit in fields:
                value = _text(obj.get(name), limit)
                if value:
                    kept[name] = value
        if kept:
            out[key] = kept
    for key, fields in NUMBER_FIELDS.items():
        kept = _numbers(data.get(key), fields)
        if kept:
            out[key] = kept
    if isinstance(data.get("exceeds_200k_tokens"), bool):
        out["exceeds_200k_tokens"] = data["exceeds_200k_tokens"]
    limits = data.get("rate_limits")
    windows = {}
    if isinstance(limits, dict):
        for name in WINDOWS:
            kept = _numbers(limits.get(name), WINDOW_FIELDS)
            if kept:
                windows[name] = kept
    if windows:
        out["rate_limits"] = windows
    return out


def _prune(folder: Path, now: float) -> None:
    try:
        with os.scandir(folder) as entries:
            for i, entry in enumerate(entries):
                if i >= PRUNE_LIMIT:
                    break
                name = entry.name
                if name.endswith(".json") and TERM_RE.match(name[:-5]):
                    limit = PRUNE_AGE_S
                elif name.startswith(".") and name.endswith(".tmp"):
                    limit = TMP_AGE_S
                else:
                    continue
                try:
                    if entry.is_file(follow_symlinks=False) and now - entry.stat(follow_symlinks=False).st_mtime > limit:
                        os.unlink(entry.path)
                except OSError:
                    pass
    except OSError:
        pass


def save(root: Path, term: str, usage: dict) -> None:
    from hivemind import atomicio

    if not isinstance(term, str) or not TERM_RE.match(term):
        return
    folder = Path(root) / ".hivemind" / "usage"
    path = folder / f"{term}.json"
    fresh = not path.exists()
    atomicio.write_json(path, usage, indent=None, retry_s=0.5)
    if fresh:
        _prune(folder, time.time())


def user_status_line(root: Path | None, home: Path | None = None) -> dict | None:
    from hivemind import paths

    files = [] if root is None else [Path(root) / ".claude" / "settings.local.json", Path(root) / ".claude" / "settings.json"]
    files.append((home or paths.claude_home()) / "settings.json")
    for f in files:
        try:
            data = json.loads(f.read_text(encoding="utf-8-sig"))
        except Exception:
            continue
        found = data.get("statusLine") if isinstance(data, dict) else None
        if not isinstance(found, dict) or found.get("type") != "command":
            continue
        command = found.get("command")
        if isinstance(command, str) and command.strip() and "hivemind-hook" not in command.lower():
            return found
    return None


def settings_arg(root: Path, home: Path | None = None) -> str:
    own: dict = {"type": "command", "command": OWN_COMMAND}
    try:
        user = user_status_line(root, home)
    except Exception:
        user = None
    if user:
        pad = user.get("padding")
        if isinstance(pad, int) and not isinstance(pad, bool) and 0 <= pad <= 20:
            own["padding"] = pad
        if user.get("hideVimModeIndicator") is True:
            own["hideVimModeIndicator"] = True
    return json.dumps({"statusLine": own}, separators=(",", ":"))


def _git_bash() -> str | None:
    from hivemind import paths

    given = os.environ.get("CLAUDE_CODE_GIT_BASH_PATH", "")
    if given and Path(given).name.lower() in ("bash.exe", "sh.exe") and Path(given).is_file():
        return given
    git = paths.safe_which("git")
    if not git:
        return None
    for folder in list(Path(git).parents)[:3]:
        cand = folder / "bin" / "bash.exe"
        if cand.is_file():
            return str(cand)
    return None


def shell_argv(command: str) -> list[str] | None:
    from hivemind import paths

    if os.name != "nt":
        return [paths.safe_which("bash") or "/bin/sh", "-c", command]
    bash = _git_bash()
    if bash:
        return [bash, "-c", command]
    ps = paths.safe_which("powershell")
    return [ps, "-NoProfile", "-NonInteractive", "-Command", command] if ps else None


def _kill_tree(proc: subprocess.Popen) -> None:
    try:
        if os.name == "nt":
            taskkill = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "taskkill.exe")
            subprocess.run([taskkill, "/F", "/T", "/PID", str(proc.pid)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=KILL_TIMEOUT_S, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        else:
            os.killpg(proc.pid, signal.SIGKILL)
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    try:
        proc.kill()
    except OSError:
        pass


def chain(command: str, raw: bytes) -> bytes | None:
    if os.environ.get(CHAIN_ENV):
        return None
    argv = shell_argv(command)
    if not argv:
        return None
    try:
        proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                env={**os.environ, CHAIN_ENV: "1"}, start_new_session=os.name != "nt",
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, ValueError):
        return None
    try:
        out, _ = proc.communicate(raw, timeout=CHAIN_TIMEOUT_S)
    except (subprocess.TimeoutExpired, OSError):
        _kill_tree(proc)
        return None
    if proc.returncode != 0 or not out or not out.strip():
        return None
    return out


def _r(x: float) -> int:
    return int(x + 0.5)


def line(usage: dict) -> str:
    usage = usage if isinstance(usage, dict) else {}
    parts = []
    model = usage.get("model") or {}
    name = model.get("display_name") or model.get("id")
    if name:
        parts.append(str(name))
    ctx = (usage.get("context_window") or {}).get("used_percentage")
    if _num(ctx):
        parts.append(f"ctx {_r(ctx)}%")
    limits = usage.get("rate_limits") or {}
    for key, label in (("five_hour", "5h"), ("seven_day", "7d")):
        pct = (limits.get(key) or {}).get("used_percentage")
        if _num(pct):
            parts.append(f"{label} {_r(pct)}%")
    return " | ".join(parts) or "Hivemind"


def read(path: Path) -> dict | None:
    try:
        with open(path, "rb") as fh:
            raw = fh.read(MAX_FILE + 1)
        if len(raw) > MAX_FILE:
            return None
        data = json.loads(raw.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    term, at = data.get("term"), data.get("received_at")
    if not isinstance(term, str) or not TERM_RE.match(term) or not _num(at):
        return None
    return trim(data, term, at)


def main() -> None:
    from hivemind import hook

    root = None
    printed = False
    try:
        raw = sys.stdin.buffer.read(MAX_STDIN + 1)
        data = parse(raw)
        ws = data.get("workspace")
        project = ws.get("project_dir") if isinstance(ws, dict) else None
        cwd = data.get("cwd")
        start = project if isinstance(project, str) and project else cwd if isinstance(cwd, str) else ""
        root = hook.find_root({"cwd": start})
        now = time.time()
        term = os.environ.get("HIVEMIND_TERM_ID", "")
        usage = None
        if root is not None and TERM_RE.match(term):
            usage = trim(data, term, now)
            try:
                save(root, term, usage)
            except Exception:
                hook.log_error(root, hook._tb())
        out = None
        try:
            user = user_status_line(root)
            if user:
                out = chain(user["command"], raw)
        except Exception:
            hook.log_error(root, hook._tb())
        text = out[:MAX_OUT] if out else line(usage or trim(data, "", now)).encode("ascii", "replace") + b"\n"
        sys.stdout.buffer.write(text)
        printed = True
        sys.stdout.buffer.flush()
    except Exception:
        hook.log_error(root, hook._tb())
        if not printed:
            try:
                sys.stdout.buffer.write(b"Hivemind\n")
                sys.stdout.buffer.flush()
            except Exception:
                pass
