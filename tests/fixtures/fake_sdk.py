from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

FIXTURES = Path(__file__).parent / "chat"
SKIP_OUT = {"control_request", "control_response", "control_cancel_request", "transcript_mirror"}
CONTROL_KINDS = {"interrupt": "interrupt", "set_model": "set_model", "set_permission_mode": "set_permission_mode"}


class FakeSdkMismatch(AssertionError):
    pass


def load(name: str) -> list[dict]:
    return [json.loads(line) for line in (FIXTURES / f"{name}.ndjson").read_text(encoding="utf-8").splitlines() if line.strip()]


def prompts(rows: list[dict]) -> list:
    return [r["msg"]["message"]["content"] for r in rows if r["dir"] == "in" and r["msg"].get("type") == "user"]


def kind_of(msg: dict) -> str | None:
    if msg.get("type") == "user":
        return "query"
    if msg.get("type") == "control_request":
        return CONTROL_KINDS.get(msg.get("request", {}).get("subtype"))
    return None


class FakeClaudeSDKClient:
    def __init__(self, options, script: list[dict], *, pid: int = 900001, hang_on_interrupt: bool = False, die_after: int | None = None,
                 exit_on_disconnect: bool = True, strict: bool = True, reject_modes: tuple[str, ...] = ()):
        self.options = options
        self.rows = script
        self.hang_on_interrupt = hang_on_interrupt
        self.die_after = die_after
        self.exit_on_disconnect = exit_on_disconnect
        self.strict = strict
        self.reject_modes = tuple(reject_modes)
        self._transport = SimpleNamespace(_process=SimpleNamespace(pid=pid, returncode=None))
        self.calls: list[tuple] = []
        self.answers: list = []
        self.cancelled: list[str] = []
        self.connected = False
        self.disconnected = False
        self._out: asyncio.Queue = asyncio.Queue()
        self._actions: asyncio.Queue = asyncio.Queue()
        self._pending: dict[str, asyncio.Future] = {}
        self._by_request: dict[str, str] = {}
        self._task: asyncio.Task | None = None

    async def connect(self, prompt=None) -> None:
        self.connected = True
        self.calls.append(("connect",))
        self._task = asyncio.ensure_future(self._run())

    async def query(self, prompt, session_id: str = "default") -> None:
        self.calls.append(("query", prompt))
        if isinstance(prompt, str):
            self._actions.put_nowait(("query", prompt))
            return
        async for msg in prompt:
            self._actions.put_nowait(("query", msg["message"]["content"]))

    async def interrupt(self) -> None:
        self.calls.append(("interrupt",))
        self._actions.put_nowait(("interrupt", None))

    async def set_model(self, model: str | None = None) -> None:
        self.calls.append(("set_model", model))
        self._actions.put_nowait(("set_model", model))

    async def set_permission_mode(self, mode: str) -> None:
        self.calls.append(("set_permission_mode", mode))
        if mode in self.reject_modes:
            raise Exception(f"Cannot set permission mode to {mode} because the session was not launched with --dangerously-skip-permissions")
        self._actions.put_nowait(("set_permission_mode", mode))

    async def receive_messages(self):
        sent = 0
        while True:
            item = await self._out.get()
            if isinstance(item, BaseException):
                raise item
            if item is None:
                return
            yield item
            sent += 1
            if self.die_after is not None and sent >= self.die_after:
                from claude_agent_sdk._errors import ProcessError

                self._transport._process.returncode = 1
                raise ProcessError("Command failed with exit code 1", exit_code=1, stderr="fake process died")

    async def disconnect(self) -> None:
        self.calls.append(("disconnect",))
        self.disconnected = True
        self._out.put_nowait(None)
        if self._task:
            self._task.cancel()
        for fut in self._pending.values():
            fut.cancel()
        if self.exit_on_disconnect:
            self._transport._process.returncode = 0

    async def _run(self) -> None:
        from claude_agent_sdk._internal.message_parser import parse_message

        try:
            for row in self.rows:
                kind = row.get("dir")
                if kind == "out":
                    raw = row["raw"]
                    if raw.get("type") == "control_request" and raw.get("request", {}).get("subtype") == "can_use_tool":
                        self._start_callback(raw)
                    elif raw.get("type") == "control_cancel_request":
                        self._cancel_request(raw.get("request_id"))
                    elif raw.get("type") not in SKIP_OUT and not raw.get("sdk_host_only"):
                        msg = parse_message(raw)
                        if msg is not None:
                            self._out.put_nowait(msg)
                elif kind == "in":
                    await self._expect(row["msg"])
                elif kind == "can_use_tool":
                    await self._settle(row)
        except asyncio.CancelledError:
            raise
        except BaseException as e:
            self._out.put_nowait(e)

    def _start_callback(self, raw: dict) -> None:
        from claude_agent_sdk.types import ToolPermissionContext

        req = raw["request"]
        ctx = ToolPermissionContext(tool_use_id=req.get("tool_use_id"), agent_id=req.get("agent_id"), blocked_path=req.get("blocked_path"),
                                    decision_reason=req.get("decision_reason"), title=req.get("title"), display_name=req.get("display_name"),
                                    description=req.get("description"))
        key = req.get("tool_use_id") or raw["request_id"]
        self._by_request[raw["request_id"]] = key
        self._pending[key] = asyncio.ensure_future(self.options.can_use_tool(req["tool_name"], req["input"], ctx))

    def _cancel_request(self, request_id: str | None) -> None:
        fut = self._pending.get(self._by_request.get(request_id or "", ""))
        if fut is not None and not fut.done():
            fut.cancel()

    async def _settle(self, row: dict) -> None:
        key = (row.get("context") or {}).get("tool_use_id")
        fut = self._pending.pop(key, None)
        if row.get("cancelled"):
            if fut is None:
                return
            await asyncio.sleep(0)
            fut.cancel()
            await asyncio.gather(fut, return_exceptions=True)
            self.cancelled.append(row["tool"])
            return
        if fut is None:
            return
        answer = await fut
        self.answers.append(answer)
        want = (row.get("answer") or {}).get("behavior")
        if self.strict and want and answer.behavior != want:
            raise FakeSdkMismatch(f"{row['tool']}: fixture answered {want}, the session answered {answer.behavior}")

    async def _expect(self, msg: dict) -> None:
        kind = kind_of(msg)
        if kind is None:
            return
        got, value = await self._actions.get()
        if kind == "query":
            want = msg["message"]["content"]
        elif kind == "set_model":
            want = msg["request"].get("model")
        elif kind == "set_permission_mode":
            want = msg["request"].get("mode")
        else:
            want = None
        if self.strict and (got != kind or value != want):
            raise FakeSdkMismatch(f"fixture expected {kind} {want!r}, the session sent {got} {value!r}")
        if kind == "interrupt" and self.hang_on_interrupt:
            await asyncio.Event().wait()


class FakeSdk:
    def __init__(self):
        self.scripts: list[list[dict]] = []
        self.flags: dict = {}
        self.options: list = []
        self.clients: list[FakeClaudeSDKClient] = []

    def use(self, *names: str, **flags) -> FakeSdk:
        self.scripts = [load(n) for n in names]
        self.flags = flags
        return self

    def __call__(self, options=None, *args, **kwargs) -> FakeClaudeSDKClient:
        index = len(self.clients)
        script = self.scripts[min(index, len(self.scripts) - 1)] if self.scripts else []
        client = FakeClaudeSDKClient(options, script, pid=900001 + index, **self.flags)
        self.options.append(options)
        self.clients.append(client)
        return client
