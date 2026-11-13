from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from hivemind import atomicio

ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
SESSION_RE = re.compile(r"^[A-Za-z0-9-]{1,80}$")
ANSI_RE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]")
FIRST_READ = 64_000
MAX_READ = 512_000
START_SLACK = 10.0
SHELL_TOOLS = ("Bash", "PowerShell")

KINDS: tuple[tuple[str, str, re.Pattern[str]], ...] = (
    ("metro", "Metro bundler", re.compile(r"\b(react-native|rn)\s+start\b|\bexpo\s+start\b|\bmetro\b", re.I)),
    ("emulator", "Emulator", re.compile(r"\bemulator(\.exe)?\s+(-avd|@)|\bsimctl\s+boot\b|open\s+-a\s+simulator", re.I)),
    ("build", "Android app", re.compile(r"\brun-android\b|\bexpo\s+run:android\b", re.I)),
    ("build", "iOS app", re.compile(r"\brun-ios\b|\bexpo\s+run:ios\b", re.I)),
    ("database", "Database", re.compile(
        r"\b(postgres|pg_ctl|mongod|mysqld|mariadbd|redis-server|cockroach|surreal)\b|\bsupabase\s+start\b|\bprisma\s+studio\b"
        r"|\bdocker(-compose|\s+compose)?\b[^\n]*\b(up|run)\b[^\n]*\b(db|database|postgres|mysql|mongo|redis)\b", re.I)),
    ("worker", "Worker", re.compile(r"\bcelery\b[^\n]*\bworker\b|\b(rq|arq|dramatiq|sidekiq|huey)\b|\b(npm|pnpm|yarn|bun)\s+(run\s+)?worker\b|\bworker\.(js|ts|py)\b", re.I)),
    ("docker", "Docker services", re.compile(r"\bdocker(-compose|\s+compose)\b[^\n]*\bup\b", re.I)),
    ("server", "Dev server", re.compile(r"\b(vite|next\s+dev|nuxt\s+dev|astro\s+dev|remix\s+dev|webpack\s+serve|wrangler\s+dev)\b|\b(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|serve)\b", re.I)),
    ("server", "API server", re.compile(r"\b(uvicorn|gunicorn|hypercorn|nodemon|flask\s+run|runserver|rails\s+s(erver)?|hm\s+serve|fastapi\s+(dev|run))\b", re.I)),
    ("tests", "Tests (watching)", re.compile(r"\b(jest|vitest)\b[^\n]*--watch|\bvitest\b(?![^\n]*\brun\b)|\bptw\b|pytest-watch", re.I)),
    ("tests", "Tests", re.compile(r"\b(pytest|jest|vitest|mocha|playwright\s+test|cargo\s+test|go\s+test)\b|\b(npm|pnpm|yarn)\s+(run\s+)?test\b", re.I)),
    ("watch", "Type checker (watching)", re.compile(r"\btsc\b[^\n]*(--watch|-w)\b", re.I)),
    ("build", "Build", re.compile(r"\b(cargo|tauri|gradlew?|xcodebuild)\b[^\n]*\bbuild\b|\b(npm|pnpm|yarn)\s+(run\s+)?build\b|\bhm-dev\s+desktop-update\b", re.I)),
    ("logs", "Log follower", re.compile(r"\btail\s+-[fF]\b|Get-Content\b[^\n]*-Wait\b|\badb\s+logcat\b", re.I)),
    ("wait", "Wait", re.compile(r"^\s*(sleep|Start-Sleep)\b", re.I)),
)


def classify(command: str) -> tuple[str, str]:
    for kind, label, rx in KINDS:
        if rx.search(command or ""):
            return kind, label
    return "shell", ""


def title_for(command: str, description: str = "") -> str:
    desc = " ".join(str(description or "").split())
    if desc:
        return desc[:80]
    _, label = classify(command)
    if label:
        return label
    first = " ".join(str(command or "").split())
    return (first[:60] + "…") if len(first) > 60 else (first or "Shell")


def shells_dir(hm: Path) -> Path:
    return Path(hm) / "shells"


def _write(path: Path, data: dict) -> None:
    atomicio.write_json(path, data, indent=1)


def _read(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def record(hm: Path, task_id: str, *, tool: str, command: str, description: str = "", session_id: str = "", cwd: str = "",
           agent: str = "manager", task: int | None = None, started: float | None = None) -> dict | None:
    if not ID_RE.match(str(task_id or "")):
        return None
    kind, label = classify(command)
    entry = {
        "id": task_id,
        "tool": tool,
        "command": str(command or "")[:4000],
        "description": str(description or "")[:300],
        "title": title_for(command, description),
        "kind": kind,
        "label": label,
        "session_id": session_id if SESSION_RE.match(str(session_id or "")) else "",
        "cwd": str(cwd or ""),
        "agent": agent,
        "task": task,
        "started": float(started if started is not None else time.time()),
        "stopped": None,
        "stopped_by": None,
        "ended": None,
    }
    _write(shells_dir(hm) / f"{task_id}.json", entry)
    return entry


def get(hm: Path, task_id: str) -> dict | None:
    if not ID_RE.match(str(task_id or "")):
        return None
    return _read(shells_dir(hm) / f"{task_id}.json")


def update(hm: Path, task_id: str, **changes) -> dict | None:
    entry = get(hm, task_id)
    if entry is None:
        return None
    entry.update(changes)
    _write(shells_dir(hm) / f"{task_id}.json", entry)
    return entry


def mark_stopped(hm: Path, task_id: str, by: str) -> dict | None:
    entry = get(hm, task_id)
    if entry is None or entry.get("stopped"):
        return entry
    return update(hm, task_id, stopped=time.time(), stopped_by=by)


def remove(hm: Path, task_id: str) -> bool:
    if not ID_RE.match(str(task_id or "")):
        return False
    try:
        (shells_dir(hm) / f"{task_id}.json").unlink()
        return True
    except OSError:
        return False


def load(hm: Path) -> list[dict]:
    d = shells_dir(hm)
    if not d.is_dir():
        return []
    out = []
    for p in d.glob("*.json"):
        data = _read(p)
        if data and ID_RE.match(str(data.get("id", ""))) and p.stem == data["id"]:
            out.append(data)
    out.sort(key=lambda e: float(e.get("started") or 0), reverse=True)
    return out


def temp_roots() -> list[Path]:
    roots: list[Path] = []
    for base in {tempfile.gettempdir(), os.environ.get("TMPDIR", ""), os.environ.get("TEMP", ""), "/tmp"}:
        if not base:
            continue
        b = Path(base)
        if b.is_dir():
            roots.extend(sorted(p for p in b.glob("claude*") if p.is_dir()))
    custom = os.environ.get("CLAUDE_CODE_TMPDIR", "")
    if custom and Path(custom).is_dir():
        roots.append(Path(custom))
    seen: set[str] = set()
    unique = []
    for r in roots:
        key = os.path.normcase(str(r.resolve()))
        if key not in seen:
            seen.add(key)
            unique.append(r)
    return unique


def output_path(entry: dict, roots: list[Path] | None = None) -> Path | None:
    tid = str(entry.get("id", ""))
    sid = str(entry.get("session_id", ""))
    if not ID_RE.match(tid):
        return None
    for root in roots if roots is not None else temp_roots():
        patterns = [f"*/{sid}/tasks/{tid}.output", f"{sid}/tasks/{tid}.output"] if sid else []
        patterns.append(f"*/*/tasks/{tid}.output")
        for pattern in patterns:
            for hit in root.glob(pattern):
                if hit.is_file():
                    return hit
    return None


def stored_output(entry: dict, roots: list[Path] | None = None) -> Path | None:
    tid = str(entry.get("id", ""))
    raw = entry.get("output")
    if not raw or not isinstance(raw, str) or not ID_RE.match(tid):
        return None
    path = Path(raw)
    if not path.is_absolute() or not path.as_posix().endswith(f"/tasks/{tid}.output"):
        return None
    try:
        real = path.resolve()
        if not real.is_file():
            return None
        for root in roots if roots is not None else temp_roots():
            try:
                real.relative_to(root.resolve())
                return path
            except ValueError:
                continue
    except OSError:
        return None
    return None


def clean_output(text: str) -> str:
    text = ANSI_RE.sub("", text.replace("\r\n", "\n"))
    if "\r" in text:
        text = "\n".join(line.rsplit("\r", 1)[-1] if "\r" in line.rstrip("\r") else line.rstrip("\r") for line in text.split("\n"))
    return text


def read_output(path: Path, offset: int | None = None) -> dict:
    size = path.stat().st_size
    if offset is None or offset < 0 or offset > size:
        start = max(0, size - FIRST_READ)
    else:
        start = offset
    length = min(size - start, MAX_READ)
    with open(path, "rb") as fh:
        fh.seek(start)
        data = fh.read(length)
    text = data.decode("utf-8", errors="replace")
    return {"text": clean_output(text), "offset": start + len(data), "size": size, "start": start, "more": start + len(data) < size}


def _filetime_to_epoch(high: int, low: int) -> float:
    return (((high << 32) | low) - 116444736000000000) / 1e7


def _win_holders(path: Path) -> list[dict]:
    import ctypes
    from ctypes import wintypes

    class RM_UNIQUE_PROCESS(ctypes.Structure):
        _fields_ = [("dwProcessId", wintypes.DWORD), ("ProcessStartTime", wintypes.FILETIME)]

    class RM_PROCESS_INFO(ctypes.Structure):
        _fields_ = [
            ("Process", RM_UNIQUE_PROCESS),
            ("strAppName", ctypes.c_wchar * 256),
            ("strServiceShortName", ctypes.c_wchar * 64),
            ("ApplicationType", ctypes.c_int),
            ("AppStatus", wintypes.ULONG),
            ("TSSessionId", wintypes.DWORD),
            ("bRestartable", wintypes.BOOL),
        ]

    rm = ctypes.WinDLL("rstrtmgr")
    session = wintypes.DWORD()
    key = ctypes.create_unicode_buffer(34)
    if rm.RmStartSession(ctypes.byref(session), 0, key):
        return []
    try:
        files = (ctypes.c_wchar_p * 1)(str(path))
        if rm.RmRegisterResources(session, 1, files, 0, None, 0, None):
            return []
        needed = wintypes.UINT()
        count = wintypes.UINT(0)
        reasons = wintypes.DWORD()
        rc = rm.RmGetList(session, ctypes.byref(needed), ctypes.byref(count), None, ctypes.byref(reasons))
        if rc not in (0, 234) or not needed.value:
            return []
        arr = (RM_PROCESS_INFO * (needed.value + 4))()
        count = wintypes.UINT(needed.value + 4)
        if rm.RmGetList(session, ctypes.byref(needed), ctypes.byref(count), arr, ctypes.byref(reasons)):
            return []
        out = []
        for i in range(count.value):
            info = arr[i]
            ft = info.Process.ProcessStartTime
            pid = int(info.Process.dwProcessId)
            out.append({"pid": pid, "name": _win_image(pid) or info.strAppName, "start": _filetime_to_epoch(ft.dwHighDateTime, ft.dwLowDateTime)})
        return out
    finally:
        rm.RmEndSession(session)


def _win_image(pid: int) -> str:
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = wintypes.HANDLE
    handle = kernel.OpenProcess(0x1000, False, pid)
    if not handle:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(1024)
        size = wintypes.DWORD(1024)
        if kernel.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
            return os.path.basename(buf.value)
        return ""
    finally:
        kernel.CloseHandle(handle)


def _etime_seconds(text: str) -> float | None:
    m = re.match(r"^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$", text or "")
    if not m:
        return None
    days, hours, mins, secs = (int(x) if x else 0 for x in m.groups())
    return float(((days * 24 + hours) * 60 + mins) * 60 + secs)


def _posix_start(pid: int) -> float | None:
    try:
        out = subprocess.run(["ps", "-o", "etime=", "-p", str(pid)], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    secs = _etime_seconds(out.strip())
    return None if secs is None else time.time() - secs


def _posix_name(pid: int) -> str:
    try:
        return Path(f"/proc/{pid}/comm").read_text(encoding="utf-8").strip()
    except OSError:
        pass
    try:
        return subprocess.run(["ps", "-o", "comm=", "-p", str(pid)], capture_output=True, text=True, timeout=5).stdout.strip().rsplit("/", 1)[-1]
    except (OSError, subprocess.SubprocessError):
        return ""


def _posix_holders(path: Path) -> list[dict]:
    target = os.path.realpath(path)
    pids: set[int] = set()
    proc = Path("/proc")
    if proc.is_dir():
        for d in proc.iterdir():
            if not d.name.isdigit():
                continue
            try:
                for fd in (d / "fd").iterdir():
                    try:
                        if os.readlink(fd) == target:
                            pids.add(int(d.name))
                            break
                    except OSError:
                        continue
            except OSError:
                continue
    else:
        from hivemind.paths import safe_which

        lsof = safe_which("lsof")
        if lsof:
            try:
                out = subprocess.run([lsof, "-t", "--", target], capture_output=True, text=True, timeout=10).stdout
                pids = {int(x) for x in out.split() if x.isdigit()}
            except (OSError, subprocess.SubprocessError):
                pids = set()
    return [{"pid": pid, "name": _posix_name(pid), "start": _posix_start(pid)} for pid in sorted(pids)]


def holders(path: Path) -> list[dict]:
    try:
        return _win_holders(path) if sys.platform == "win32" else _posix_holders(path)
    except Exception:
        return []


def shell_processes(entry: dict, path: Path | None) -> list[dict]:
    if path is None:
        return []
    started = float(entry.get("started") or 0)
    me = {os.getpid(), os.getppid()}
    out = []
    for h in holders(path):
        name = str(h.get("name") or "").lower()
        if h["pid"] in me or name.rsplit(".", 1)[0] == "claude":
            continue
        start = h.get("start")
        if start is None or start < started - START_SLACK:
            continue
        out.append(h)
    return out


def status(entry: dict, path: Path | None) -> tuple[str, list[dict]]:
    procs = shell_processes(entry, path)
    if procs:
        return "running", procs
    if entry.get("stopped"):
        return "stopped", []
    if path is None:
        return "unknown", []
    return "finished", []


def kill(procs: list[dict]) -> list[int]:
    killed = []
    if sys.platform == "win32":
        taskkill = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "taskkill.exe")
        for p in procs:
            res = subprocess.run([taskkill, "/T", "/F", "/PID", str(p["pid"])], capture_output=True, timeout=15,
                                 creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if res.returncode == 0:
                killed.append(p["pid"])
        return killed
    for p in procs:
        try:
            os.kill(p["pid"], signal.SIGTERM)
            killed.append(p["pid"])
        except OSError:
            pass
    deadline = time.time() + 2.0
    while time.time() < deadline:
        alive = [p for p in procs if _alive(p["pid"])]
        if not alive:
            break
        time.sleep(0.1)
    for p in procs:
        if _alive(p["pid"]):
            try:
                os.kill(p["pid"], getattr(signal, "SIGKILL", signal.SIGTERM))
            except OSError:
                pass
    return killed


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False
