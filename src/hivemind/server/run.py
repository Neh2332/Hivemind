from __future__ import annotations

import asyncio
import json
import os
import sys
import threading
import time

from hivemind import __version__, accounts
from hivemind.server import security, terms
from hivemind.server.app import create_app

DEV_PORT = 8787
PARENT_POLL_S = 1.5
STD_INPUT_HANDLE = -10
SYNCHRONIZE = 0x00100000
WAIT_TIMEOUT = 0x102


def _read_token() -> str:
    line = sys.stdin.readline().strip()
    if len(line) < 24:
        raise SystemExit("hm serve: expected a token of at least 24 characters on the first line of stdin.")
    return line


def _detach_stdin() -> None:
    fd = os.open(os.devnull, os.O_RDONLY)
    os.dup2(fd, 0)
    os.close(fd)
    sys.stdin = open(os.devnull, encoding="utf-8")
    if sys.platform == "win32":
        import ctypes
        import msvcrt

        ctypes.windll.kernel32.SetStdHandle(STD_INPUT_HANDLE, msvcrt.get_osfhandle(0))


def parent_alive(pid: int) -> bool:
    if pid <= 0:
        return True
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


def _watch_parent(server, pid: int) -> None:
    def run() -> None:
        while not server.should_exit:
            if not parent_alive(pid):
                server.should_exit = True
                return
            time.sleep(PARENT_POLL_S)

    threading.Thread(target=run, name="hivemind-parent-watch", daemon=True).start()


async def _serve(app, port: int, dev: bool, token: str, token_stdin: bool, parent_pid: int) -> None:
    import uvicorn

    config = uvicorn.Config(
        app,
        host=security.LOOPBACK,
        port=port,
        log_level="warning",
        access_log=False,
        lifespan="on",
        ws_max_size=4 * 1024 * 1024,
    )
    server = uvicorn.Server(config)
    task = asyncio.create_task(server.serve())
    while not server.started:
        if task.done():
            await task
            return
        await asyncio.sleep(0.02)
    bound = server.servers[0].sockets[0].getsockname()[1]
    app.state.port = bound
    ready = {"event": "ready", "port": bound, "version": __version__, "pid": os.getpid()}
    print(json.dumps(ready), flush=True)
    if dev and not token_stdin:
        print(f"Hivemind API on http://{security.LOOPBACK}:{bound}  docs: http://{security.LOOPBACK}:{bound}/docs", flush=True)
        print(f"UI: http://127.0.0.1:1420/?port={bound}#token={token}", flush=True)
    if parent_pid:
        _watch_parent(server, parent_pid)
    await task


AGENT_ENV = ("CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "HIVEMIND_DESKTOP")


def started_by_agent() -> str | None:
    return next((name for name in AGENT_ENV if os.environ.get(name)), None)


def clean_environment() -> None:
    for name in terms.STRIP_ENV:
        os.environ.pop(name, None)
    accounts.normalize_process_env()


def serve(port: int | None = None, dev: bool = False, token_stdin: bool = False, parent_pid: int = 0) -> int:
    marker = started_by_agent()
    if marker:
        print(f"hm serve refuses to start inside a Claude Code or Hivemind terminal ({marker} is set). Only Hivemind Desktop starts it.", file=sys.stderr)
        return 3
    clean_environment()
    if token_stdin:
        token = _read_token()
        _detach_stdin()
    elif dev:
        token = security.new_token()
    else:
        print("hm serve needs --token-stdin (used by Hivemind Desktop) or --dev.", file=sys.stderr)
        return 2
    chosen = port if port is not None else (DEV_PORT if dev else 0)
    app = create_app(token, dev=dev)
    try:
        asyncio.run(_serve(app, chosen, dev, token, token_stdin, parent_pid))
    except KeyboardInterrupt:
        pass
    return 0
