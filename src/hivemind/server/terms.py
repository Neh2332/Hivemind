from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path

from hivemind import resume
from hivemind.server.security import TOKEN_ENV_NAMES
from hivemind.store.files import load_json

IS_WINDOWS = sys.platform == "win32"
REPLAY_CHARS = 2_000_000
MAX_SESSIONS = 16
STRIP_ENV = (
    "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SSE_PORT", "CLAUDE_PROJECT_DIR", "HIVEMIND_TERM_ID",
    *TOKEN_ENV_NAMES,
)


class TermError(Exception):
    pass


def child_env(config_dir: str = "") -> dict[str, str]:
    from hivemind import accounts

    env = {k: v for k, v in os.environ.items() if k not in STRIP_ENV}
    env.update({"TERM": "xterm-256color", "COLORTERM": "truecolor", "PYTHONUTF8": "1", "HIVEMIND_DESKTOP": "1"})
    return accounts.apply_env(env, config_dir)


def default_shell() -> list[str]:
    from hivemind.paths import comspec, safe_which

    if IS_WINDOWS:
        for name in ("pwsh", "powershell"):
            found = safe_which(name)
            if found:
                return [found, "-NoLogo"]
        return [comspec()]
    return [os.environ.get("SHELL") or "/bin/bash", "-l"]


def chat_busy(session) -> bool:
    data = load_json(session.root / ".hivemind" / "chat" / f"{session.id}.json", {})
    return isinstance(data, dict) and data.get("busy") is True


def manager_argv(root: Path, fresh: bool = False, session_id: str | None = None, remote_control: str | None = None,
                 home: Path | None = None) -> list[str]:
    from hivemind import launch, statusline

    argv = [*launch.claude_args(root, resume=not fresh, session_id=session_id), "--settings", statusline.settings_arg(root, home)]
    if remote_control is not None:
        argv = [*argv, "--remote-control", *([remote_control] if remote_control else [])]
    return argv


def _resume_target(argv: list[str], root: Path) -> str | None:
    from hivemind.transcripts import list_session_files

    if "--resume" in argv[:-1]:
        return argv[argv.index("--resume") + 1]
    if "--continue" in argv:
        files = list_session_files(root)
        return files[0].stem if files else None
    return None


def free_background_chat(argv: list[str], root: Path, config_dir: str = "") -> None:
    sid = _resume_target(argv, root)
    if not sid:
        return
    run = dict(capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=15, stdin=subprocess.DEVNULL,
               env=child_env(config_dir), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    try:
        rows = json.loads(subprocess.run([argv[0], "agents", "--json", "--cwd", str(root)], **run).stdout or "[]")
    except (OSError, ValueError, subprocess.SubprocessError):
        return
    for row in rows if isinstance(rows, list) else []:
        if not (isinstance(row, dict) and row.get("kind") == "background" and row.get("sessionId") == sid):
            continue
        bg = str(row.get("id") or "")
        if not re.fullmatch(r"[0-9A-Za-z]{1,64}", bg):
            return
        if row.get("status") == "busy":
            raise TermError(f"This chat is still working as a background session. Wait for it to finish, or open it in a terminal with: claude attach {bg}")
        try:
            subprocess.run([argv[0], "stop", bg], **run)
        except (OSError, subprocess.SubprocessError):
            pass
        return


@dataclass(eq=False)
class Listener:
    loop: asyncio.AbstractEventLoop
    queue: asyncio.Queue


@dataclass(eq=False)
class TermSession:
    slug: str
    root: Path
    kind: str
    title: str
    argv: list[str]
    rows: int = 30
    cols: int = 100
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    created: float = field(default_factory=time.time)
    proc: object = None
    exited: bool = False
    exited_at: float = 0.0
    exit_code: int | None = None
    error: str = ""
    remote_control: bool = False
    account: str = ""
    config_dir: str = ""
    last_output: float = field(default_factory=time.monotonic)
    last_input: float = 0.0
    last_hm_write: float = 0.0
    last_typed: float = 0.0
    _chunks: deque = field(default_factory=deque)
    _size: int = 0
    _lock: threading.RLock = field(default_factory=threading.RLock)
    _listeners: set = field(default_factory=set)

    def info(self) -> dict:
        return {
            "id": self.id,
            "workspace": self.slug,
            "kind": self.kind,
            "title": self.title,
            "argv": self.argv,
            "rows": self.rows,
            "cols": self.cols,
            "created": self.created,
            "alive": not self.exited,
            "exit_code": self.exit_code,
            "error": self.error,
            "remote_control": self.remote_control,
            "account": self.account,
        }

    def start(self) -> None:
        from hivemind.paths import safe_which

        exe = self.argv[0] if os.path.isabs(self.argv[0]) else safe_which(self.argv[0])
        if exe is None:
            self._fail(f"{self.argv[0]} is not on PATH.")
            return
        argv = [exe, *self.argv[1:]]
        env = child_env(self.config_dir)
        if self.kind == "manager":
            env["HIVEMIND_TERM_ID"] = self.id
        try:
            if IS_WINDOWS:
                from winpty import PtyProcess
            else:
                from ptyprocess import PtyProcessUnicode as PtyProcess
            self.proc = PtyProcess.spawn(argv, cwd=str(self.root), env=env, dimensions=(self.rows, self.cols))
        except Exception as exc:
            self._fail(f"Could not start {' '.join(self.argv)}: {exc}")
            return
        threading.Thread(target=self._reader, name=f"hivemind-term-{self.id}", daemon=True).start()

    def _fail(self, message: str) -> None:
        self.error = message
        self.exited_at = time.time()
        self.exited = True
        text = f"\r\n\x1b[31m{message}\x1b[0m\r\n"
        self._append(text)
        self._emit({"t": "o", "d": text})
        self._emit({"t": "x", "code": None, "error": message})

    def _reader(self) -> None:
        proc = self.proc
        while True:
            try:
                data = proc.read(65536)
            except EOFError:
                break
            except Exception:
                if not proc.isalive():
                    break
                time.sleep(0.02)
                continue
            if not data:
                if not proc.isalive():
                    break
                time.sleep(0.01)
                continue
            if isinstance(data, bytes):
                data = data.decode("utf-8", "replace")
            self._append(data)
            self._emit({"t": "o", "d": data})
        self.exited_at = time.time()
        self.exited = True
        try:
            self.exit_code = proc.exitstatus
        except Exception:
            self.exit_code = None
        self._emit({"t": "x", "code": self.exit_code})

    def _append(self, data: str) -> None:
        with self._lock:
            self.last_output = time.monotonic()
            self._chunks.append(data)
            self._size += len(data)
            while self._size > REPLAY_CHARS and len(self._chunks) > 1:
                self._size -= len(self._chunks.popleft())

    def replay(self) -> str:
        with self._lock:
            return "".join(self._chunks)

    def _emit(self, msg: dict) -> None:
        with self._lock:
            listeners = list(self._listeners)
        for li in listeners:
            try:
                li.loop.call_soon_threadsafe(li.queue.put_nowait, msg)
            except RuntimeError:
                self._listeners.discard(li)

    def attach(self, listener: Listener) -> str:
        with self._lock:
            self._listeners.add(listener)
            return "".join(self._chunks)

    def detach(self, listener: Listener) -> None:
        with self._lock:
            self._listeners.discard(listener)

    def write(self, data: str) -> None:
        if self.exited or self.proc is None or not data:
            return
        try:
            self.proc.write(data)
        except Exception:
            pass

    def note_input(self, data: str) -> None:
        self.last_input = time.monotonic()
        if resume.typed(data):
            self.last_typed = time.time()

    def claim(self, quiet_s: float) -> bool:
        with self._lock:
            now = time.monotonic()
            if self.last_hm_write and now - self.last_hm_write < quiet_s:
                return False
            self.last_hm_write = now
            return True

    def submit(self, text: str) -> None:
        self.last_hm_write = time.monotonic()
        self.write("\x1b[200~" + text.replace("\x1b[201~", "") + "\x1b[201~\r")

    def resize(self, rows: int, cols: int) -> None:
        rows, cols = max(5, min(int(rows), 500)), max(20, min(int(cols), 1000))
        self.rows, self.cols = rows, cols
        if self.exited or self.proc is None:
            return
        try:
            self.proc.setwinsize(rows, cols)
        except Exception:
            pass

    def kill(self) -> None:
        proc = self.proc
        if proc is None:
            return
        try:
            if proc.isalive():
                proc.terminate(force=True)
        except Exception:
            pass


class TermManager:
    def __init__(self) -> None:
        self.sessions: dict[str, TermSession] = {}
        self._lock = threading.Lock()

    def list(self, slug: str | None = None) -> list[TermSession]:
        with self._lock:
            return [s for s in self.sessions.values() if slug is None or s.slug == slug]

    def get(self, sid: str) -> TermSession | None:
        return self.sessions.get(sid)

    def manager_for(self, slug: str) -> TermSession | None:
        return next((s for s in self.list(slug) if s.kind == "manager" and not s.exited), None)

    def create(self, slug: str, root: Path, kind: str, rows: int = 30, cols: int = 100, fresh: bool = False,
               session_id: str | None = None, remote_control: str | None = None, replace: bool = False,
               title: str | None = None, argv: list[str] | None = None, account=None) -> TermSession:
        from hivemind import accounts

        if kind not in ("manager", "shell", "command"):
            raise TermError("kind must be manager, shell or command.")
        if kind == "command" and not argv:
            raise TermError("A command terminal needs a program to run.")
        self._prune()
        acc = account or accounts.active()
        folder = accounts.exists(acc)
        config_dir = acc.env_dir() if folder else ""
        if kind == "manager":
            running = self.manager_for(slug)
            if running is not None and not replace:
                return running
            if not folder:
                raise TermError(f"The Claude account {acc.name} has no folder ({acc.dir}). Repair it in Settings > Accounts or switch to another account.")
            if running is not None:
                self.close(running.id)
            argv = manager_argv(root, fresh=fresh, session_id=session_id, remote_control=remote_control, home=acc.home)
            free_background_chat(argv, root, config_dir)
            name = title or "Claude"
        elif kind == "command":
            name = title or argv[0]
        else:
            argv = default_shell()
            count = sum(1 for s in self.list(slug) if s.kind == "shell") + 1
            name = title or f"Shell {count}"
        if sum(1 for s in self.sessions.values() if not s.exited) >= MAX_SESSIONS:
            raise TermError(f"Too many terminals open ({MAX_SESSIONS}). Close one first.")
        session = TermSession(slug, root, kind, name, argv, rows=max(5, rows), cols=max(20, cols), remote_control=remote_control is not None,
                              account=acc.name, config_dir=config_dir)
        with self._lock:
            self.sessions[session.id] = session
        session.start()
        return session

    def _prune(self) -> None:
        with self._lock:
            dead = [sid for sid, s in self.sessions.items() if s.exited and time.time() - s.exited_at > 3600 and not s._listeners]
            gone = [(sid, self.sessions.pop(sid)) for sid in dead]
        for sid, session in gone:
            self._drop_chat_state(session, sid)

    def close(self, sid: str) -> bool:
        with self._lock:
            session = self.sessions.pop(sid, None)
        if session is None:
            return False
        session.kill()
        self._drop_chat_state(session, sid)
        return True

    @staticmethod
    def _drop_chat_state(session, sid: str) -> None:
        try:
            (session.root / ".hivemind" / "chat" / f"{sid}.json").unlink(missing_ok=True)
        except OSError:
            pass

    def close_all(self) -> None:
        for sid in list(self.sessions):
            self.close(sid)
