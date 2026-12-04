from __future__ import annotations

import asyncio
import atexit
import copy
import json
import logging
import os
import subprocess
import sys
import threading
import time
import traceback
import uuid
import weakref
from collections import deque
from dataclasses import dataclass
from pathlib import Path

from hivemind import accounts, hook, launch, shells
from hivemind.agent import attachments as att
from hivemind.agent import chatfile, history
from hivemind.agent.coalesce import Coalescer
from hivemind.agent.normalize import ABORTED, Normalizer
from hivemind.agent.requests import Requests, clear_grants
from hivemind.server import terms
from hivemind.store.files import load_json

CLOUD_FLAGS = (
    "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD", "CLAUDE_CODE_USE_MANTLE", "CLAUDE_CODE_USE_GATEWAY",
)
OFF_VALUES = ("", "0", "false")
IS_WINDOWS = sys.platform == "win32"
NOT_STOPPED = "Claude did not stop. Press Force stop."
STOP_WAIT_S = 10.0
DROP_WAIT_S = 5.0
KILL_WAIT_S = 3.0
JOB_POLL_S = 30.0
JOB_POLL_STEP_S = 0.01
START_SLOP_S = 5.0
EVENT_WAIT_S = 2.0
USAGE_EVERY_S = 1.0
EVENTS_KEEP = 1000
REPLAY_GAP = 500
QUEUE_MAX = 5000
SEND_QUEUE_MAX = 20
STREAM_MODES = ("default", "acceptEdits", "plan")
STDERR_LINES = 50
EVENTS_TAIL_BYTES = 65_536
MAX_MESSAGE_BYTES = 64 * 1024 * 1024
CLAUDE_IMAGES = ("claude.exe", "claude")
SHIMS = (".cmd", ".bat", ".ps1")
OVERFLOW = {"t": "overflow"}
log = logging.getLogger("hivemind.agent")


class ChatError(Exception):
    pass


class ChatEnvError(ChatError):
    pass


class ChatRefused(ChatError):
    pass


class ChatBusy(ChatError):
    pass


async def _stream(content: list[dict]):
    yield {"type": "user", "message": {"role": "user", "content": content}, "parent_tool_use_id": None}


def sdk_env(config_dir: str, chat_id: str) -> dict[str, str]:
    want = {**terms.child_env(config_dir), "HIVEMIND_CHAT_ID": chat_id}
    removed = sorted(k for k in os.environ if k not in want)
    if removed:
        raise ChatEnvError(f"The chat cannot start because Hivemind's environment has {', '.join(removed)}, which Claude must not see. "
                           "Restart Hivemind from the Start menu.")
    return {k: v for k, v in want.items() if os.environ.get(k) != v}


def _credential(name: str, value) -> bool:
    return name.startswith("ANTHROPIC_") and name.endswith(("_KEY", "_TOKEN")) and bool(str(value or "").strip())


def _cloud(name: str, value) -> bool:
    return name in CLOUD_FLAGS and str(value or "").strip().lower() not in OFF_VALUES


def billing_risks(root: Path, home: Path) -> list[str]:
    found = {f"{name} in Hivemind's environment" for name, value in os.environ.items() if _credential(name, value) or _cloud(name, value)}
    for path in (Path(root) / ".claude" / "settings.local.json", Path(root) / ".claude" / "settings.json", Path(home) / "settings.json"):
        try:
            data = json.loads(path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict):
            continue
        env = data.get("env")
        for name, value in (env.items() if isinstance(env, dict) else ()):
            if _credential(name, value) or _cloud(name, value):
                found.add(f"{name} in {path}")
        helper = data.get("apiKeyHelper")
        if isinstance(helper, str) and helper.strip():
            found.add(f"apiKeyHelper in {path}")
    return sorted(found)


def refusal_message(findings: list[str]) -> str:
    return f"The chat will not start because {', '.join(findings)} could make Claude bill outside your subscription. Remove it and press Retry."


def api_key_source(msg) -> str:
    if type(msg).__name__ != "SystemMessage" or getattr(msg, "subtype", None) != "init":
        return ""
    source = (getattr(msg, "data", None) or {}).get("apiKeySource")
    return source if isinstance(source, str) and source not in ("", "none") else ""


def api_key_refusal(source: str) -> str:
    return (f"Claude Code reported an API key source ({source}), so this chat could be billed outside your subscription. Hivemind stopped it. "
            "Remove the key from your environment or Claude settings and press Retry.")


def pid_alive(pid) -> bool:
    from hivemind.server.run import parent_alive

    return isinstance(pid, int) and pid > 0 and parent_alive(pid)


def image_name(pid: int) -> str:
    try:
        if IS_WINDOWS:
            exe = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "tasklist.exe")
            out = subprocess.run([exe, "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"], capture_output=True, text=True, timeout=10,
                                 creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout
            line = out.strip().splitlines()[0] if out.strip() else ""
            return line.split('","')[0].strip('"')
        return subprocess.run(["ps", "-p", str(pid), "-o", "comm="], capture_output=True, text=True, timeout=10).stdout.strip()
    except (OSError, subprocess.SubprocessError, IndexError):
        return ""


def process_started(pid: int) -> float | None:
    try:
        if IS_WINDOWS:
            import ctypes
            from ctypes import wintypes

            k = _kernel32()
            k.OpenProcess.restype = wintypes.HANDLE
            handle = k.OpenProcess(0x1000, False, pid)
            if not handle:
                return None
            try:
                times = [wintypes.FILETIME() for _ in range(4)]
                if not k.GetProcessTimes(wintypes.HANDLE(handle), *(ctypes.byref(t) for t in times)):
                    return None
                ticks = (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
                return ticks / 1e7 - 11644473600
            finally:
                k.CloseHandle(wintypes.HANDLE(handle))
        out = subprocess.run(["ps", "-p", str(pid), "-o", "etime="], capture_output=True, text=True, timeout=10).stdout.strip()
        days, _, clock = out.rpartition("-")
        secs = 0
        for part in clock.split(":"):
            secs = secs * 60 + int(part)
        return time.time() - secs - (int(days) * 86400 if days else 0)
    except (OSError, ValueError, subprocess.SubprocessError, AttributeError):
        return None


def _record_time(value) -> float | None:
    from datetime import datetime

    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def _stat_of(path: Path) -> list[int]:
    stat = path.stat()
    return [stat.st_size, stat.st_mtime_ns]


def _valid_stat(value) -> list[int] | None:
    ok = isinstance(value, list) and len(value) == 2 and all(isinstance(v, int) and not isinstance(v, bool) for v in value)
    return list(value) if ok else None


def is_ours(pid: int, recorded) -> bool:
    started, written = process_started(pid), _record_time(recorded)
    return started is None or written is None or started <= written + START_SLOP_S


def _kernel32():
    import ctypes

    return ctypes.WinDLL("kernel32", use_last_error=True)


_job = None
_job_guard = threading.Lock()
JOB_KILL_ON_CLOSE = 0x2000
JOB_EXTENDED_LIMITS = 9
PROCESS_JOB_RIGHTS = 0x0001 | 0x0100


def _make_job(k):
    import ctypes
    from ctypes import wintypes

    class Basic(ctypes.Structure):
        _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64), ("LimitFlags", wintypes.DWORD),
                    ("MinimumWorkingSetSize", ctypes.c_size_t), ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
                    ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD), ("SchedulingClass", wintypes.DWORD)]

    class Counters(ctypes.Structure):
        _fields_ = [(n, ctypes.c_uint64) for n in ("ReadOps", "WriteOps", "OtherOps", "ReadBytes", "WriteBytes", "OtherBytes")]

    class Extended(ctypes.Structure):
        _fields_ = [("Basic", Basic), ("Io", Counters), ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                    ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t)]

    k.CreateJobObjectW.restype = wintypes.HANDLE
    handle = k.CreateJobObjectW(None, None)
    if not handle:
        raise OSError("CreateJobObjectW failed")
    info = Extended()
    info.Basic.LimitFlags = JOB_KILL_ON_CLOSE
    if not k.SetInformationJobObject(wintypes.HANDLE(handle), JOB_EXTENDED_LIMITS, ctypes.byref(info), ctypes.sizeof(info)):
        raise OSError("SetInformationJobObject failed")
    return handle


def _job_assign(pid) -> None:
    global _job
    if not IS_WINDOWS or not isinstance(pid, int) or pid <= 0:
        return
    try:
        from ctypes import wintypes

        k = _kernel32()
        with _job_guard:
            if _job is None:
                _job = _make_job(k)
        k.OpenProcess.restype = wintypes.HANDLE
        process = k.OpenProcess(PROCESS_JOB_RIGHTS, False, pid)
        if not process:
            raise OSError(f"OpenProcess failed for {pid}")
        try:
            if not k.AssignProcessToJobObject(wintypes.HANDLE(_job), wintypes.HANDLE(process)):
                raise OSError(f"AssignProcessToJobObject failed for {pid}")
        finally:
            k.CloseHandle(wintypes.HANDLE(process))
    except Exception:
        hook.log_error(None, f"chat job object:\n{traceback.format_exc()}")


@dataclass(eq=False)
class ChatListener:
    queue: asyncio.Queue


class ChatSession:
    BUSY = ("starting", "running", "waiting")

    def __init__(self, manager, slug: str, root, account: str = "", config_dir: str = "", chat: dict | None = None):
        self.manager = manager
        self.slug = slug
        self.root = Path(root)
        self.account = account
        self.config_dir = config_dir
        self._guard = threading.Lock()
        self.lock = asyncio.Lock()
        self.listeners: set[ChatListener] = set()
        self.last_output = time.monotonic()
        self.last_input = 0.0
        self.last_hm_write = 0.0
        self.last_typed = 0.0
        self.created = 0.0
        self.closed = False
        self.model = launch.manager_model(self.root)
        self.mode = "default"
        self._stderr: deque = deque(maxlen=STDERR_LINES)
        self._bg: set[asyncio.Task] = set()
        self._stop_lock = asyncio.Lock()
        self._reset(chat or {})

    @staticmethod
    def _chat_id_of(chat: dict) -> str:
        chat_id = chat.get("chat_id")
        return chat_id if isinstance(chat_id, str) and chatfile.TERM_RE.match(chat_id) else uuid.uuid4().hex[:12]

    def _reset(self, chat: dict, loaded=None) -> None:
        self.chat_id = self._chat_id_of(chat)
        self.session_id = chat.get("session_id") or ""
        self.known = bool(self.session_id)
        self.title = chat.get("title") or ""
        self.born = chat.get("created") or hook.now_iso()
        self.transcript_stat = _valid_stat(chat.get("transcript_stat"))
        self.items, self.order = loaded or chatfile.load(self.root, self.chat_id)
        turns = [i.get("turn") for i in self.items.values() if isinstance(i.get("turn"), int)]
        self.epoch = uuid.uuid4().hex[:8]
        self.seq = 0
        self.events: deque = deque(maxlen=EVENTS_KEEP)
        self.queue: list[dict] = []
        self.state = "idle"
        self.connected = False
        self.pid = None
        self._jobbed = None
        self.error = ""
        self.refused = ""
        self.force_stop = False
        self.billing = None
        self.limit = None
        self.needs_provision = True
        self.coalescer = Coalescer(self._delta)
        self.norm = Normalizer(self.chat_id, self.coalescer, turn=max(turns, default=-1) + 1)
        self._task = None
        self._inbox = None
        self._cmds: set = set()
        self._dropping = False
        self._stopping = False
        self.restart_after_turn = False
        self._stop_waiter = None
        self._turn_open = False
        self._turn_no = 0
        self._turn_ts = ""
        self._turn_text = ""
        self._framed = False
        self._prompt_task = None
        self._usage_next: dict | None = None
        self._usage_task: asyncio.Task | None = None
        self._usage_at = -USAGE_EVERY_S
        self.norm.seed(self._saved_usage())
        self._published = self.public_state()
        self._record_key = None
        self.requests = Requests(self)
        self.attention = None
        self._reported_mode = None
        for item_id, item in list(self.items.items()):
            req = item.get("request")
            if item.get("kind") == "request" and isinstance(req, dict) and req.get("state") == "pending":
                self.items[item_id] = {**item, "request": {**req, "state": "withdrawn"}}

    @property
    def id(self) -> str:
        return self.chat_id

    @property
    def exited(self) -> bool:
        return self.closed

    def bind(self) -> None:
        if self.manager.loop is None:
            self.manager.loop = asyncio.get_running_loop()

    def _busy(self) -> bool:
        return self.state in self.BUSY

    def public_state(self) -> dict:
        ns = self.norm.state
        return {
            "state": self.state, "connected": self.connected, "model": self.model, "answered_model": ns.get("answered_model"),
            "mode": self.mode, "session_id": self.session_id or None, "chat_id": self.chat_id, "slash_commands": ns.get("slash_commands", []),
            "queued": [{"id": q["id"], "text": q["text"], "attachments": list(q.get("attachments", ()))} for q in self.queue], "force_stop": self.force_stop, "error": self.error or None,
            "refused": self.refused or None, "context": ns.get("context"), "billing": self.billing, "title": self.title,
            "restart_after_turn": self.restart_after_turn,
        }

    def record_path(self) -> Path:
        return chatfile.chat_dir(self.root) / f"{self.chat_id}.json"

    def _record(self, force: bool = False) -> None:
        busy = self.state in ("running", "waiting")
        key = (busy, self.connected, self.pid, self.session_id, json.dumps(self.limit, sort_keys=True), json.dumps(self.attention, sort_keys=True))
        if not force and key == self._record_key:
            return
        self._record_key = key
        try:
            from hivemind import atomicio

            record = {
                "term": self.chat_id, "session_id": self.session_id, "source": "chat",
                "busy": busy, "attention": self.attention, "limit": self.limit, "ts": hook.now_iso(),
                "pid": self.pid, "connected": self.connected,
            }
            atomicio.write_json(self.record_path(), record, indent=None, retry_s=0.5)
        except OSError:
            hook.log_error(self.root, traceback.format_exc())

    def _emit(self, event: dict) -> None:
        self.seq += 1
        event = {**event, "seq": self.seq}
        self.events.append(event)
        self._broadcast({"t": "event", **event})

    def _broadcast(self, msg: dict) -> None:
        for li in list(self.listeners):
            try:
                li.queue.put_nowait(msg)
            except asyncio.QueueFull:
                self.listeners.discard(li)
                while not li.queue.empty():
                    li.queue.get_nowait()
                li.queue.put_nowait(OVERFLOW)

    def attach(self, listener: ChatListener) -> None:
        self.listeners.add(listener)

    def detach(self, listener: ChatListener) -> None:
        self.listeners.discard(listener)

    def snapshot(self) -> dict:
        items = [copy.deepcopy(self.items[i]) for i in self.order if i in self.items]
        return {"t": "snapshot", "epoch": self.epoch, "seq": self.seq, "items": items, "order": [i["id"] for i in items], "state": self.public_state()}

    def replay(self, after_seq) -> list[dict] | None:
        if not isinstance(after_seq, int) or after_seq < 0 or after_seq > self.seq or self.seq - after_seq > REPLAY_GAP:
            return None
        if after_seq < self.seq and (not self.events or self.events[0]["seq"] > after_seq + 1):
            return None
        return [{"t": "event", **e} for e in self.events if e["seq"] > after_seq]

    def _publish(self) -> None:
        new = self.public_state()
        diff = {k: v for k, v in new.items() if self._published.get(k) != v}
        if diff:
            self._published = new
            self._emit({"type": "state", "state": diff})
        self._record()

    def _put(self, item: dict) -> None:
        if item["id"] not in self.items:
            self.order.append(item["id"])
        self.items[item["id"]] = copy.deepcopy(item)
        self._emit({"type": "upsert", "item": item})
        tool = item.get("tool")
        if not item.get("streaming") and not (isinstance(tool, dict) and tool.get("status") == "running"):
            try:
                chatfile.append(self.root, self.chat_id, item)
            except OSError:
                hook.log_error(self.root, traceback.format_exc())

    def _apply(self, events: list[dict]) -> None:
        for ev in events:
            kind = ev.get("type")
            if kind == "upsert":
                self._put(ev["item"])
            elif kind == "limit":
                self.limit = ev["limit"]
            elif kind == "billing" and not (self.billing and self.billing["kind"] == "spend_limit" and ev["billing"]["kind"] == "extra_usage"):
                self.billing = ev["billing"]
        self._publish()

    async def _write_usage(self) -> None:
        while self._usage_next is not None:
            wait = self._usage_at + USAGE_EVERY_S - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
            usage, self._usage_next = self._usage_next, None
            self._usage_at = time.monotonic()
            await asyncio.to_thread(self._save_usage, usage)

    def _save_usage(self, usage: dict) -> None:
        from hivemind import statusline

        try:
            statusline.save(self.root, self.chat_id, statusline.trim(usage, self.chat_id, time.time()))
        except OSError as e:
            hook.log_error(self.root, f"chat usage save failed: {e}")

    def _saved_usage(self) -> dict | None:
        from hivemind import statusline

        return statusline.read(self.root / ".hivemind" / "usage" / f"{self.chat_id}.json")

    def _swap_limits(self, limits: dict, seen_at) -> None:
        from hivemind import statusline

        current = self._saved_usage()
        if current is None and not limits:
            return
        data = {k: v for k, v in (current or {}).items() if k != "rate_limits"}
        if limits:
            data["rate_limits"] = limits
        at = seen_at if limits else data.get("received_at")
        try:
            statusline.save(self.root, self.chat_id, statusline.trim(data, self.chat_id, at or time.time()))
        except OSError as e:
            hook.log_error(self.root, f"chat usage save failed: {e}")

    def dismiss_billing(self) -> None:
        self.billing = None
        self._publish()

    async def rename(self, title: str) -> None:
        self.title = title
        self._publish()
        if self.session_id:
            await self._index_put(self._index_args())

    def adopt(self, items: list[dict]) -> None:
        chatfile.replace(self.root, self.chat_id, items)
        self.items = {i["id"]: copy.deepcopy(i) for i in items}
        self.order = [i["id"] for i in items]
        self.norm.turn = max((i["turn"] for i in items if isinstance(i.get("turn"), int)), default=-1) + 1
        self.epoch = uuid.uuid4().hex[:8]
        self.seq = 0
        self.events.clear()
        self._broadcast(self.snapshot())

    def _delta(self, item_id: str, text: str) -> None:
        item = self.items.get(item_id)
        if item is None:
            return
        item["text"] = item.get("text", "") + text
        self._emit({"type": "delta", "id": item_id, "text": text})

    def _user_item(self, text: str, item_id: str | None = None, names=()) -> None:
        item = {"id": item_id or f"user:{uuid.uuid4().hex}", "kind": "user", "ts": hook.now_iso(), "turn": self.norm.turn, "text": text}
        if names:
            item["attachments"] = list(names)
        self._put(item)

    def _notice(self, level: str, text: str) -> None:
        self._put({"id": f"notice:{uuid.uuid4().hex[:12]}", "kind": "notice", "ts": hook.now_iso(), "turn": self.norm.turn, "level": level,
                   "text": hook.redact(text)[:2000]})

    def _spawn(self, coro) -> asyncio.Task:
        task = asyncio.create_task(coro)
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)
        return task

    def _on_stderr(self, line: str) -> None:
        self._stderr.append(line.rstrip())

    def options(self):
        from claude_agent_sdk import ClaudeAgentOptions

        from hivemind.paths import safe_which

        kw = dict(
            cwd=str(self.root), model=self.model, permission_mode=self.mode, can_use_tool=self.manager.can_use_tool or self.requests.can_use_tool, include_partial_messages=True,
            setting_sources=["user", "project", "local"], system_prompt={"type": "preset", "preset": "claude_code"},
            env=sdk_env(self.config_dir, self.chat_id), stderr=self._on_stderr, max_buffer_size=MAX_MESSAGE_BYTES,
        )
        kw["resume" if self.known else "session_id"] = self.session_id
        mcp = launch.mcp_config(self.root)
        if mcp:
            kw["mcp_servers"] = mcp
        cli = safe_which("claude")
        if cli and not cli.lower().endswith(SHIMS):
            kw["cli_path"] = cli
        return ClaudeAgentOptions(**kw)

    def refuse(self, text: str) -> None:
        self.refused = text
        self.error = text
        self.state = "error"
        self._publish()

    def _fail(self, text: str) -> None:
        self.error = text
        self.state = "error"
        self._publish()

    def sync_waiting(self) -> None:
        pending = self.requests.pending()
        if pending and self.state == "running":
            self.state = "waiting"
        elif not pending and self.state == "waiting":
            self.state = "running"
        self.attention = pending[0].attention if pending else None
        self._publish()

    def _clear_grants(self) -> None:
        clear_grants(self.root, self.chat_id)

    def set_mode(self, mode: str) -> None:
        self.mode = mode
        self._clear_grants()
        self._publish()

    def _live(self) -> bool:
        return self.connected and self._inbox is not None and not self._dropping and self._task is not None and not self._task.done()

    async def set_model(self, model: str) -> None:
        if model == self.model:
            return
        self.model = model
        self._publish()
        if self._live():
            try:
                await self._cmd("model", model)
            except Exception:
                self._notice("warn", f"Claude did not switch to {model} right now. It uses {model} the next time it starts.")

    async def set_permission_mode(self, mode: str) -> None:
        if mode == self.mode:
            return
        self.set_mode(mode)
        if not self._live():
            return
        if mode == "bypassPermissions":
            await self._restart_for_mode("Bypass mode starts with your next message. Claude restarts to enter it.")
            return
        try:
            await self._cmd("mode", mode)
        except Exception:
            await self._restart_for_mode(f"Claude cannot switch to {mode} mode while it runs. Claude restarts to enter {mode} mode.")

    async def _restart_for_mode(self, text: str) -> None:
        if not self._live():
            return
        self._notice("info", text)
        if self._busy():
            self.restart_after_turn = True
            self._publish()
            return
        async with self._stop_lock:
            if self._live() and not self._busy():
                await self._drop_process()

    async def _restart_after_turn(self, drain: bool) -> None:
        async with self._stop_lock:
            if self._busy() or not self.connected:
                return
            dropped = await self._drop_process()
        if dropped and drain:
            await self._send_next()

    async def _connect(self) -> None:
        loop = asyncio.get_running_loop()
        client = None
        self._clear_grants()
        self._reported_mode = None
        try:
            if not self.session_id:
                self.session_id = str(uuid.uuid4())
            self._record(force=True)
            client = self.manager.make_client(self.options())
            self._inbox = asyncio.Queue()
            self._dropping = False
            self._stderr.clear()
            ready = loop.create_future()
            self._task = asyncio.create_task(self._run(client, ready, self._inbox))
            self._spawn(self._assign_when_started(client, ready))
            await ready
        except Exception as e:
            if self._task is not None:
                self._task.cancel()
            self._task = self._inbox = None
            self.pid = self._jobbed = None
            text = str(e) if isinstance(e, ChatError) else f"Claude could not start: {e}"
            self._fail(text)
            raise (e if isinstance(e, ChatError) else ChatError(text)) from e
        self._assign(client)
        self.connected = True
        self.created = time.time()
        self._publish()
        self._record(force=True)

    def _assign(self, client) -> None:
        pid = getattr(getattr(getattr(client, "_transport", None), "_process", None), "pid", None)
        if not pid:
            return
        self.pid = pid
        if self._jobbed != pid:
            self._jobbed = pid
            _job_assign(pid)

    async def _assign_when_started(self, client, ready) -> None:
        end = time.monotonic() + JOB_POLL_S
        while not ready.done() and time.monotonic() < end:
            self._assign(client)
            if self._jobbed:
                self._record()
                return
            await asyncio.sleep(JOB_POLL_STEP_S)

    async def _run(self, client, ready, inbox) -> None:
        reader = None
        try:
            await client.connect()
            reader = asyncio.create_task(self._read(client))
            ready.set_result(None)
            while True:
                kind, arg, fut = await inbox.get()
                if kind == "drop":
                    break
                try:
                    if kind == "interrupt":
                        await client.interrupt()
                    elif kind == "query":
                        await client.query(arg)
                    elif kind == "model":
                        await client.set_model(arg)
                    else:
                        await client.set_permission_mode(arg)
                    fut.set_result(None)
                except Exception as e:
                    if not fut.done():
                        fut.set_exception(e)
        except asyncio.CancelledError:
            raise
        except BaseException as e:
            if not ready.done():
                ready.set_exception(e)
        finally:
            if reader is not None:
                reader.cancel()
            try:
                await asyncio.wait_for(client.disconnect(), DROP_WAIT_S)
            except BaseException:
                pass

    async def _read(self, client) -> None:
        try:
            async for msg in client.receive_messages():
                try:
                    self._on_message(msg)
                except Exception:
                    hook.log_error(self.root, f"chat message:\n{traceback.format_exc()}")
        except asyncio.CancelledError:
            raise
        except Exception as e:
            self._spawn(self._crashed(f"{type(e).__name__}: {e}"))
            return
        self._spawn(self._crashed("The Claude process ended."))

    def _on_message(self, msg) -> None:
        self.last_output = time.monotonic()
        name = type(msg).__name__
        source = api_key_source(msg)
        if source and not self.refused:
            self.refused = api_key_refusal(source)
            self._spawn(self._api_key_stop())
        if not self._framed and self._turn_open and name in ("AssistantMessage", "StreamEvent"):
            self._framed = True
            self._prompt_task = self._ensure_event("prompt")
        self._track_requests(name, msg)
        self._apply(self.norm.feed(msg))
        usage = self.norm.take_usage()
        if usage is not None:
            self._usage_next = usage
            if self._usage_task is None or self._usage_task.done():
                self._usage_task = self._spawn(self._write_usage())
        if name == "ResultMessage":
            self._turn_end(msg)

    def _track_requests(self, name: str, msg) -> None:
        if name == "SystemMessage" and getattr(msg, "subtype", None) in ("init", "status"):
            reported = (getattr(msg, "data", None) or {}).get("permissionMode")
            if isinstance(reported, str):
                if reported != (self._reported_mode or self.mode):
                    self._clear_grants()
                self._reported_mode = reported
                if msg.subtype == "status" and reported in STREAM_MODES and self.mode in STREAM_MODES and reported != self.mode:
                    self.set_mode(reported)
        elif name == "UserMessage" and isinstance(getattr(msg, "content", None), list):
            for block in msg.content:
                tool_use_id = getattr(block, "tool_use_id", None)
                if isinstance(tool_use_id, str):
                    self.requests.moved_on(tool_use_id)

    def _turn_end(self, msg) -> None:
        self.requests.withdraw_all()
        self.coalescer.flush_all()
        aborted = getattr(msg, "terminal_reason", None) in ABORTED
        self._turn_open = False
        waiter = self._stop_waiter
        if waiter is not None and not waiter.done():
            waiter.set_result(None)
        if self._stopping or self.refused:
            return
        if self.state in ("running", "waiting"):
            self.state = "idle"
        self._publish()
        if self.session_id:
            self._spawn(self._index_fresh())
        self._ensure_event("stop", after=self._prompt_task)
        if self.restart_after_turn:
            self._spawn(self._restart_after_turn(bool(self.queue) and not aborted))
        elif self.queue and not aborted:
            self._spawn(self._send_next())

    def _abort_start(self, before: str) -> None:
        self.state = before
        if self.queue and not self._busy():
            self._spawn(self._send_next())

    async def _send_next(self) -> None:
        if self._busy() or self.refused or not self.queue:
            return
        entry = self.queue.pop(0)
        self._publish()
        try:
            await self._start_turn(entry["text"], entry["id"], entry.get("attachments", ()))
        except (ChatError, att.AttachmentError):
            hook.log_error(self.root, f"queued chat message not sent:\n{traceback.format_exc()}")

    def _index_args(self) -> tuple:
        return (self.root, self.chat_id, self.session_id, self.title, self.born, hook.now_iso(), self.transcript_stat)

    def _index(self) -> None:
        if self.session_id:
            self._spawn(self._index_put(self._index_args()))

    async def _index_fresh(self) -> None:
        chat_id = self.chat_id
        await asyncio.sleep(EVENT_WAIT_S)
        stat = await asyncio.to_thread(self.manager.transcript_stat, self)
        if self.chat_id != chat_id:
            return
        self.transcript_stat = stat
        await self._index_put(self._index_args())

    async def _index_put(self, args: tuple) -> None:
        try:
            await asyncio.to_thread(chatfile.index_put, *args)
        except Exception:
            hook.log_error(self.root, f"chat index:\n{traceback.format_exc()}")

    def _final_text(self) -> str:
        for item_id in reversed(self.order):
            item = self.items.get(item_id)
            if item and item.get("kind") == "assistant" and item.get("turn") == self._turn_no and item.get("text"):
                return item["text"]
        return ""

    def _has_event(self, kind: str, sid8: str, since: str) -> bool:
        try:
            with open(self.root / ".hivemind" / "events.jsonl", "rb") as fh:
                size = fh.seek(0, 2)
                fh.seek(max(0, size - EVENTS_TAIL_BYTES))
                lines = fh.read().decode("utf-8", "replace").splitlines()
        except OSError:
            return False
        for line in lines:
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if isinstance(ev, dict) and ev.get("type") == kind and ev.get("session") == sid8 and str(ev.get("ts") or "") >= since:
                return True
        return False

    def _ensure_event(self, kind: str, after=None) -> asyncio.Task:
        text = self._turn_text if kind == "prompt" else self._final_text()
        return self._spawn(self._write_event(kind, text, self._turn_ts, self.session_id[:8], after))

    async def _write_event(self, kind: str, text: str, since: str, sid8: str, after) -> None:
        if after is not None:
            await asyncio.wait({after})
        await asyncio.sleep(EVENT_WAIT_S)
        if self._has_event(kind, sid8, since):
            return
        ev = {"ts": hook.now_iso(), "type": kind, "agent": "manager", "task": hook.find_task(text),
              "detail": hook.redact(hook.short(text, 200 if kind == "prompt" else 160)), "tool": "", "session": sid8}
        if kind == "stop":
            ev["tail"] = hook.redact(text[-300:])
        hook.append(self.root / ".hivemind" / "events.jsonl", json.dumps(ev, ensure_ascii=False) + "\n")

    def _turn_begin(self, text: str) -> None:
        self._turn_ts = hook.now_iso()
        self._turn_text = text
        self._turn_no = self.norm.turn
        self._turn_open = True
        self._framed = False

    async def _cmd(self, kind: str, arg=None) -> None:
        if not self.connected or self._inbox is None or self._dropping or self._task is None or self._task.done():
            raise ChatError("Claude is not running.")
        fut = asyncio.get_running_loop().create_future()
        self._cmds.add(fut)
        fut.add_done_callback(self._cmds.discard)
        self._inbox.put_nowait((kind, arg, fut))
        await fut

    def _sendable(self) -> None:
        if self.refused:
            raise ChatRefused(self.refused)
        if self.closed:
            raise ChatError("This chat is closed.")
        if self.force_stop:
            raise ChatError("Press Force stop first.")

    async def send(self, text: str, attachments=(), mode: str = "start", item_id: str | None = None) -> None:
        self.bind()
        self._sendable()
        names = [att.check_stored(n) for n in attachments]
        for name in names:
            att.locate(self.root, name)
        self.last_input = time.monotonic()
        if not self._busy():
            await self._start_turn(text, item_id, names)
        elif mode == "start":
            raise ChatBusy("Claude is already working on a message. Queue it or steer.")
        elif mode == "queue" or self.state == "starting":
            if len(self.queue) >= SEND_QUEUE_MAX:
                raise ChatBusy(f"Up to {SEND_QUEUE_MAX} messages can wait in the queue.")
            self.queue.append({"id": item_id or f"user:{uuid.uuid4().hex}", "text": text, "attachments": names})
            self._publish()
        else:
            await self.stop()
            await self._start_turn(text, item_id, names)

    async def unqueue(self, item_id: str, send: bool = False, steer: bool = False) -> None:
        entry = next((q for q in self.queue if q["id"] == item_id), None)
        if entry is None:
            raise LookupError("That message is no longer queued.")
        if not (send or steer):
            self.queue.remove(entry)
            self._publish()
            return
        self._sendable()
        if send and not steer and self._busy():
            raise ChatBusy("Claude is already working on a message.")
        index = self.queue.index(entry)
        self.queue.remove(entry)
        self._publish()
        try:
            await self.send(entry["text"], entry.get("attachments", ()), "steer" if steer else "start", entry["id"])
        except (ChatError, att.AttachmentError):
            if entry not in self.queue and not any(i.get("id") == entry["id"] for i in self.items.values()):
                self.queue.insert(index, entry)
                self._publish()
            raise

    async def _start_turn(self, text: str, item_id: str | None = None, names=()) -> None:
        before, self.state = self.state, "starting"
        payload = text
        if names:
            try:
                payload = _stream(await asyncio.to_thread(att.content_for, self.root, text, names))
            except BaseException:
                self._abort_start(before)
                raise
        if not self.connected and self.known:
            try:
                await self.manager.rebuild_if_newer(self)
            except Exception as e:
                self._abort_start(before)
                raise ChatError(f"Couldn't read the earlier conversation: {e}") from e
        self._user_item(text, item_id, names)
        self.error = ""
        self._publish()
        self._index()
        try:
            if not self.connected:
                await self.manager.ensure_started(self.slug)
            self._turn_begin(text)
            self.state = "running"
            self._publish()
            await self._cmd("query", payload)
            self.known = True
        except Exception as e:
            self._turn_open = False
            if self.state in self.BUSY:
                self._fail(str(e))
            raise e if isinstance(e, ChatError) else ChatError(str(e)) from e

    def _mark_interrupted(self) -> None:
        if not self._turn_open:
            return
        self.coalescer.flush_all()
        for item in list(self.items.values()):
            tool = item.get("tool")
            running = isinstance(tool, dict) and tool.get("status") == "running"
            if item.get("streaming") or running:
                new = copy.deepcopy(item)
                new["streaming"] = False
                if running:
                    new["tool"]["status"] = "interrupted"
                self._put(new)
        fresh = Normalizer(self.chat_id, self.coalescer, turn=self.norm.turn + 1)
        fresh.state = dict(self.norm.state)
        fresh.usage = copy.deepcopy(self.norm.usage)
        fresh._durations = list(self.norm._durations)
        self.norm = fresh
        self._turn_open = False

    async def stop(self, force: bool = False) -> None:
        self.bind()
        if self.state == "starting":
            async with self.lock:
                pass
        async with self._stop_lock:
            running = self.state in ("running", "waiting")
            if not running and not (force and (self.connected or self.force_stop)):
                return
            self._stopping = True
            self.requests.withdraw_all()
            try:
                if running and not force:
                    try:
                        await asyncio.wait_for(self._interrupt_and_wait(), STOP_WAIT_S)
                    except (TimeoutError, ChatError):
                        self._mark_interrupted()
                        self._notice("info", "Stopped.")
                else:
                    self._mark_interrupted()
                dropped = await self._drop_process()
                if dropped and running:
                    self._ensure_event("stop", after=self._prompt_task)
            finally:
                self._stopping = False

    async def _interrupt_and_wait(self) -> None:
        self._stop_waiter = asyncio.get_running_loop().create_future()
        await self._cmd("interrupt")
        await self._stop_waiter

    async def _drop_process(self) -> bool:
        task, pid = self._task, self.pid
        self._dropping = True
        self.requests.withdraw_all()
        for fut in list(self._cmds):
            if not fut.done():
                fut.set_exception(ChatError("Claude stopped."))
        if self._inbox is not None:
            self._inbox.put_nowait(("drop", None, None))
        if task is not None:
            await asyncio.wait({task}, timeout=DROP_WAIT_S + 1)
        if pid and pid_alive(pid):
            await asyncio.to_thread(shells.kill, [{"pid": pid}])
            for _ in range(int(KILL_WAIT_S / 0.1)):
                if not pid_alive(pid):
                    break
                await asyncio.sleep(0.1)
        if pid and pid_alive(pid):
            self.force_stop = True
            self.error = NOT_STOPPED
            self.state = "error"
            self._publish()
            return False
        if task is not None and not task.done():
            task.cancel()
        self.transcript_stat = await asyncio.to_thread(self.manager.transcript_stat, self)
        if self.session_id:
            await self._index_put(self._index_args())
        self._task = self._inbox = None
        self.pid = None
        self.connected = False
        self.restart_after_turn = False
        if self.force_stop:
            self.error = ""
        self.force_stop = False
        self.state = "idle"
        self._publish()
        self._record(force=True)
        return True

    async def _crashed(self, reason: str) -> None:
        if self._dropping or self.closed or self._task is None:
            return
        self._mark_interrupted()
        tail = "\n".join(line for line in list(self._stderr)[-5:] if line)
        self._notice("error", f"Claude stopped unexpectedly. {reason}" + (f"\n{tail}" if tail else ""))
        waiter = self._stop_waiter
        if waiter is not None and not waiter.done():
            waiter.set_result(None)
        await self._drop_process()
        self._ensure_event("stop", after=self._prompt_task)

    async def _api_key_stop(self) -> None:
        self._stopping = True
        try:
            try:
                await asyncio.wait_for(self._cmd("interrupt"), 3)
            except (TimeoutError, ChatError):
                pass
            self._mark_interrupted()
            await self._drop_process()
            self._ensure_event("stop", after=self._prompt_task)
        finally:
            self._stopping = False
        self.refuse(self.refused)

    def clear_error(self) -> None:
        self.refused = ""
        if not self.force_stop:
            self.error = ""
            if self.state == "error":
                self.state = "idle"
        self._publish()

    async def _flush_usage(self) -> None:
        task = self._usage_task
        if task is not None and not task.done():
            await asyncio.gather(task, return_exceptions=True)
        if self._usage_next is not None:
            usage, self._usage_next = self._usage_next, None
            await asyncio.to_thread(self._save_usage, usage)

    async def reset(self, chat: dict) -> None:
        await self.stop(force=True)
        if self.force_stop:
            raise ChatError(NOT_STOPPED)
        self.requests.withdraw_all()
        self._clear_grants()
        await self._flush_usage()
        self.record_path().unlink(missing_ok=True)
        chat = {**chat, "chat_id": self._chat_id_of(chat)}
        loaded = await asyncio.to_thread(chatfile.load, self.root, chat["chat_id"])
        self._reset(chat, loaded)
        self.bind()
        self._broadcast(self.snapshot())

    async def close(self) -> None:
        if self.closed:
            return
        await self.stop(force=True)
        self.requests.withdraw_all()
        self.closed = True
        self._clear_grants()
        self.record_path().unlink(missing_ok=True)
        for task in list(self._bg):
            task.cancel()
        await asyncio.gather(*self._bg, return_exceptions=True)
        await self._flush_usage()

    def claim(self, quiet_s: float) -> bool:
        with self._guard:
            now = time.monotonic()
            if self.last_hm_write and now - self.last_hm_write < quiet_s:
                return False
            self.last_hm_write = now
            return True

    async def send_or_queue(self, text: str) -> None:
        await self.send(text, mode="queue" if self._busy() else "start")


_live: weakref.WeakSet = weakref.WeakSet()


def _kill_live() -> None:
    for manager in list(_live):
        manager.kill_all_sync()


atexit.register(_kill_live)


class ChatManager:
    def __init__(self, term_manager=None, loop=None, client_factory=None, can_use_tool=None):
        self.term_manager = term_manager
        self.loop = loop
        self.client_factory = client_factory
        self.can_use_tool = can_use_tool
        self.sessions: dict[str, ChatSession] = {}
        self._lock = threading.Lock()
        _live.add(self)
        self.sweep()

    def make_client(self, options):
        if self.client_factory is not None:
            return self.client_factory(options)
        from claude_agent_sdk import ClaudeSDKClient

        return ClaudeSDKClient(options)

    def sweep(self) -> None:
        from hivemind import registry

        try:
            entries = registry.load_registry()
        except Exception:
            return
        for entry in entries:
            clear_grants(Path(entry.path))
            folder = chatfile.chat_dir(Path(entry.path))
            try:
                files = [p for p in folder.glob("*.json") if chatfile.TERM_RE.match(p.stem)]
            except OSError:
                continue
            for path in files:
                pid = load_json(path, {}).get("pid")
                if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
                    continue
                if pid_alive(pid) and image_name(pid).lower() in CLAUDE_IMAGES and is_ours(pid, load_json(path, {}).get("ts")):
                    try:
                        shells.kill([{"pid": pid}])
                    except Exception:
                        hook.log_error(None, f"chat sweep kill {pid}:\n{traceback.format_exc()}")
                try:
                    path.unlink()
                except OSError:
                    pass

    def get(self, slug: str) -> ChatSession | None:
        return self.sessions.get(slug)

    def list(self) -> list[ChatSession]:
        with self._lock:
            return list(self.sessions.values())

    def _latest(self, root: Path) -> dict:
        from hivemind import transcripts
        from hivemind.paths import WorkspacePaths

        for entry in chatfile.index_get(root):
            if chatfile.TERM_RE.match(str(entry.get("chat_id"))):
                return entry
        sid = load_json(WorkspacePaths(root).session, {}).get("session_id")
        if isinstance(sid, str) and sid and (transcripts.project_dir(root) / f"{sid}.jsonl").exists():
            return {"session_id": sid}
        return {}

    def _transcript_path(self, session: ChatSession) -> Path | None:
        from hivemind import transcripts
        from hivemind.paths import WorkspacePaths

        sid = session.session_id
        if not sid or Path(sid).name != sid:
            return None
        record = load_json(WorkspacePaths(session.root).session, {})
        if record.get("session_id") == sid and record.get("transcript_path"):
            return Path(record["transcript_path"])
        return transcripts.project_dir_for(session.root, self._account(session).home) / f"{sid}.jsonl"

    def transcript_stat(self, session: ChatSession) -> list[int] | None:
        path = self._transcript_path(session)
        try:
            return _stat_of(path) if path is not None else None
        except OSError:
            return None

    def _history_for(self, session: ChatSession, newer_than: bool = False) -> list[dict] | None:
        path = self._transcript_path(session)
        try:
            if path is None or not path.is_file():
                return None
            stat = _stat_of(path)
        except OSError:
            return None
        if newer_than and (session.transcript_stat is None or stat == session.transcript_stat):
            return None
        session.transcript_stat = stat
        return history.load_transcript(path)

    async def rebuild_if_newer(self, session: ChatSession) -> None:
        rebuilt = await asyncio.to_thread(self._history_for, session, True)
        if rebuilt:
            session.adopt(rebuilt)

    def _needs_history(self, session: ChatSession) -> bool:
        return bool(session.session_id) and not chatfile.items_path(session.root, session.chat_id).exists()

    def _fill(self, session: ChatSession, items: list[dict] | None) -> None:
        if items:
            session.adopt(items)
            return
        session._put({"id": "notice:history", "kind": "notice", "level": "info", "ts": hook.now_iso(), "turn": session.norm.turn,
                      "text": "The earlier messages of this session could not be found."})

    def get_or_create(self, slug: str, root) -> ChatSession:
        session = self.sessions.get(slug)
        if session is None:
            acc = accounts.active()
            built = ChatSession(self, slug, Path(root), acc.name, acc.env_dir(), self._latest(Path(root)))
            if self._needs_history(built):
                self._fill(built, self._history_for(built))
            with self._lock:
                session = self.sessions.setdefault(slug, built)
        return session

    def _account(self, session: ChatSession) -> accounts.Account:
        return accounts.get(session.account) or accounts.Account(accounts.DEFAULT)

    def _preflight(self, session: ChatSession) -> None:
        findings = billing_risks(session.root, self._account(session).home)
        if findings:
            session.refuse(refusal_message(findings))
            raise ChatRefused(session.refused)

    async def ensure_started(self, slug: str) -> None:
        session = self.sessions[slug]
        async with session.lock:
            if session.connected:
                return
            self._preflight(session)
            acc = self._account(session)
            if not accounts.exists(acc):
                raise ChatError(f"The Claude account {acc.name} has no folder ({acc.dir}). Repair it in Settings > Accounts or switch to another account.")
            alive = sum(1 for t in (self.term_manager.list() if self.term_manager else []) if not t.exited)
            alive += sum(1 for s in self.list() if s.connected and s is not session)
            if alive >= terms.MAX_SESSIONS:
                raise ChatError(f"Too many terminals open ({terms.MAX_SESSIONS}). Close one first.")
            if session.needs_provision:
                from hivemind.server import terms_api

                await asyncio.to_thread(terms_api._provision, session.root)
                session.needs_provision = False
            if session.known:
                from hivemind.paths import safe_which

                argv = [safe_which("claude") or "claude", "--resume", session.session_id]
                try:
                    await asyncio.to_thread(terms.free_background_chat, argv, session.root, session.config_dir)
                except terms.TermError as e:
                    raise ChatError(str(e)) from e
            await session._connect()

    async def retry(self, slug: str) -> dict:
        session = self.sessions[slug]
        self._preflight(session)
        session.clear_error()
        return session.public_state()

    async def new(self, slug: str, root=None) -> dict:
        from hivemind.server import terms_api

        session = self.get(slug) or await asyncio.to_thread(self.get_or_create, slug, root)
        await session.reset({})
        terms_api.drop_resume(session.root, True, None)
        return session.public_state()

    async def resume(self, slug: str, session_id: str, root=None) -> dict:
        from hivemind.server import terms_api

        session = self.get(slug) or await asyncio.to_thread(self.get_or_create, slug, root)
        if session.session_id != session_id:
            known = chatfile.chat_for_session(session.root, session_id)
            await session.reset(known or {"session_id": session_id})
            if self._needs_history(session):
                self._fill(session, await asyncio.to_thread(self._history_for, session))
        terms_api.drop_resume(session.root, False, session_id)
        return session.public_state()

    async def restart(self, slug: str, root=None) -> dict:
        session = self.get(slug) or await asyncio.to_thread(self.get_or_create, slug, root)
        await session.stop()
        await session.stop(force=True)
        session.needs_provision = True
        if session.known:
            await self.ensure_started(slug)
        return session.public_state()

    async def switch_account(self, slug: str, acc: accounts.Account) -> bool:
        session = self.sessions.get(slug)
        if session is None:
            return False
        if not accounts.exists(acc):
            raise ChatError(f"The Claude account {acc.name} has no folder ({acc.dir}). Repair it in Settings > Accounts or switch to another account.")
        await session.stop()
        await session.stop(force=True)
        if session.force_stop:
            raise ChatError(NOT_STOPPED)
        async with session.lock:
            if session._usage_task is not None:
                await session._usage_task
            session.account, session.config_dir = acc.name, acc.env_dir()
            session.needs_provision = True
            seen = await asyncio.to_thread(accounts.usage_map)
            limits = {w: seen[acc.name][w] for w in accounts.WINDOWS if isinstance(seen.get(acc.name, {}).get(w), dict)}
            session.norm.usage.pop("rate_limits", None)
            if limits:
                session.norm.usage["rate_limits"] = limits
            await asyncio.to_thread(session._swap_limits, limits, seen.get(acc.name, {}).get("received_at"))
        if session.connected:
            await session.stop()
            await session.stop(force=True)
            if session.force_stop:
                raise ChatError(NOT_STOPPED)
        label = await asyncio.to_thread(accounts.email, acc) or acc.name
        session._notice("info", f"Switched to {label}. Your next message continues this chat on that account.")
        session._publish()
        return True

    async def close(self, slug: str) -> None:
        session = self.sessions.pop(slug, None)
        if session is not None:
            await session.close()

    async def close_all(self) -> None:
        sessions = list(self.sessions.values())
        self.sessions.clear()
        try:
            await asyncio.wait_for(asyncio.gather(*(s.close() for s in sessions), return_exceptions=True), 8)
        except TimeoutError:
            pass
        pids = [{"pid": s.pid} for s in sessions if s.pid]
        if pids:
            try:
                await asyncio.to_thread(shells.kill, pids)
            except Exception:
                hook.log_error(None, f"chat close_all kill:\n{traceback.format_exc()}")

    def kill_all_sync(self) -> None:
        for session in self.list():
            if session.pid:
                try:
                    shells.kill([{"pid": session.pid}])
                except Exception:
                    pass
                session.pid = None
            try:
                session.record_path().unlink(missing_ok=True)
            except OSError:
                pass
