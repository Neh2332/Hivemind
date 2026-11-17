from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from fastapi import WebSocket, WebSocketDisconnect

from hivemind import __version__, approvals
from hivemind.paths import global_home
from hivemind.registry import load_registry

HEARTBEAT_S = 2.0
IGNORED_NAMES = {"ui-heartbeat", "runtime.json", "taskstate.json", "usage-today.json", "ambient.json", "ambient-last.txt"}
TOPIC_RULES: tuple[tuple[str, str], ...] = (
    ("/pending/", "approvals"),
    ("/decided/", "approvals"),
    ("/tasks/", "tasks"),
    ("/plans/", "tasks"),
    ("/channels/", "channels"),
    ("/workers/", "workers"),
    ("/memory/", "memory"),
    ("/research/", "memory"),
    ("/notes/", "notes"),
    ("/shells/", "shells"),
    ("/.hivemind/watch/", "watch"),
    ("/.hivemind/reviews/", "reviews"),
    ("/.hivemind/usage/", "statusline"),
    ("/chat/", "chat"),
)
NAME_TOPICS = {
    "events.jsonl": ("events", "agents"),
    "team.yaml": ("team", "agents"),
    "security.jsonl": ("security",),
    "security-resolved.json": ("security",),
    "state.json": ("control", "agents"),
    "session.json": ("session",),
    "layout.yaml": ("team",),
    "workspaces.yaml": ("workspaces",),
    "defaults.yaml": ("workspaces",),
    "toolkit.json": ("toolkit",),
    "mcp.json": ("toolkit",),
    "autopilot.json": ("autopilot",),
}


def keep(path: str) -> bool:
    name = Path(path).name
    norm = path.replace("\\", "/")
    if name in IGNORED_NAMES or name.startswith(".claimed-") or name.endswith(".lock") or "/watch/state/" in norm:
        return False
    return not (name.endswith((".tmp", "-journal", ".db", ".db-wal", ".db-shm")) or "/wt/" in norm or "/refs/" in norm)


def topics_for(paths: set[str]) -> set[str]:
    out: set[str] = set()
    for p in paths:
        norm = p.replace("\\", "/")
        name = Path(p).name
        out.update(NAME_TOPICS.get(name, ()))
        for needle, topic in TOPIC_RULES:
            if needle in norm:
                out.add(topic)
    return out


@dataclass(eq=False)
class Client:
    ws: WebSocket
    subs: set[str] = field(default_factory=set)
    queue: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(maxsize=512))

    def push(self, msg: dict) -> None:
        try:
            self.queue.put_nowait(msg)
        except asyncio.QueueFull:
            pass


@dataclass
class Watch:
    slug: str
    root: Path
    refs: int = 0
    task: asyncio.Task | None = None
    stop: asyncio.Event = field(default_factory=asyncio.Event)


class Hub:
    def __init__(self) -> None:
        self.clients: set[Client] = set()
        self.watches: dict[str, Watch] = {}
        self.listeners: list[Callable[[str | None, set[str]], None]] = []
        self._global: asyncio.Task | None = None
        self._beat: asyncio.Task | None = None
        self._global_stop = asyncio.Event()

    def add_listener(self, fn: Callable[[str | None, set[str]], None]) -> None:
        if fn not in self.listeners:
            self.listeners.append(fn)

    def remove_listener(self, fn: Callable[[str | None, set[str]], None]) -> None:
        with contextlib.suppress(ValueError):
            self.listeners.remove(fn)

    def broadcast(self, slug: str | None, topics: set[str]) -> None:
        if not topics:
            return
        msg = {"type": "changed", "workspace": slug, "topics": sorted(topics)}
        for c in list(self.clients):
            if slug is None or slug in c.subs:
                c.push(msg)
        for fn in list(self.listeners):
            try:
                fn(slug, set(topics))
            except Exception:
                logging.getLogger("hivemind.server").exception("hub listener failed")

    def _ensure_background(self) -> None:
        if self._global is None or self._global.done():
            self._global_stop = asyncio.Event()
            self._global = asyncio.create_task(self._watch_global())
        if self._beat is None or self._beat.done():
            self._beat = asyncio.create_task(self._heartbeat())

    async def _watch_global(self) -> None:
        from watchfiles import awatch

        home = global_home()
        home.mkdir(parents=True, exist_ok=True)
        targets = [p for p in (home / "workspaces.yaml", home / "defaults.yaml") if p.exists()] or [home]
        try:
            async for changes in awatch(*targets, debounce=80, step=40, stop_event=self._global_stop, recursive=False):
                changed = {p for _c, p in changes if keep(p)}
                if topics_for(changed) & {"workspaces"} or targets == [home]:
                    self.broadcast(None, {"workspaces"})
        except (FileNotFoundError, RuntimeError):
            return

    async def _heartbeat(self) -> None:
        while self.clients:
            for w in list(self.watches.values()):
                if w.refs > 0:
                    approvals.touch_heartbeat(w.root / ".hivemind")
            await asyncio.sleep(HEARTBEAT_S)

    async def _watch_root(self, w: Watch) -> None:
        from watchfiles import awatch

        hm = w.root / ".hivemind"
        queue = approvals.queue_dir(hm)
        for d in (queue / "pending", queue / "decided"):
            d.mkdir(parents=True, exist_ok=True)
        try:
            async for changes in awatch(hm, queue, debounce=60, step=30, stop_event=w.stop, recursive=True):
                changed = {p for _c, p in changes if keep(p)}
                self.broadcast(w.slug, topics_for(changed))
        except (FileNotFoundError, RuntimeError):
            return

    def subscribe(self, client: Client, slug: str) -> bool:
        if slug in client.subs:
            return True
        entry = next((e for e in load_registry() if e.slug == slug), None)
        if entry is None:
            return False
        root = Path(entry.path).expanduser()
        if not (root / ".hivemind").is_dir():
            return False
        client.subs.add(slug)
        w = self.watches.get(slug)
        if w is None:
            w = Watch(slug, root)
            self.watches[slug] = w
        w.refs += 1
        if w.task is None or w.task.done():
            w.stop = asyncio.Event()
            w.task = asyncio.create_task(self._watch_root(w))
        approvals.touch_heartbeat(root / ".hivemind")
        return True

    def unsubscribe(self, client: Client, slug: str) -> None:
        if slug not in client.subs:
            return
        client.subs.discard(slug)
        w = self.watches.get(slug)
        if w is None:
            return
        w.refs -= 1
        if w.refs <= 0:
            w.stop.set()
            self.watches.pop(slug, None)

    async def serve(self, ws: WebSocket) -> None:
        client = Client(ws)
        self.clients.add(client)
        self._ensure_background()
        sender = asyncio.create_task(self._sender(client))
        client.push({"type": "hello", "version": __version__})
        try:
            while True:
                msg = await ws.receive_json()
                if not isinstance(msg, dict):
                    continue
                kind = msg.get("type")
                slugs = [str(s) for s in (msg.get("workspaces") or []) if isinstance(s, str)][:50]
                if kind == "subscribe":
                    ok = [s for s in slugs if self.subscribe(client, s)]
                    client.push({"type": "subscribed", "workspaces": sorted(client.subs), "refused": sorted(set(slugs) - set(ok))})
                elif kind == "unsubscribe":
                    for s in slugs:
                        self.unsubscribe(client, s)
                    client.push({"type": "subscribed", "workspaces": sorted(client.subs), "refused": []})
                elif kind == "ping":
                    client.push({"type": "pong"})
        except (WebSocketDisconnect, RuntimeError, ValueError):
            pass
        finally:
            for s in list(client.subs):
                self.unsubscribe(client, s)
            self.clients.discard(client)
            sender.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await sender
            if not self.clients:
                self._global_stop.set()

    async def _sender(self, client: Client) -> None:
        while True:
            msg = await client.queue.get()
            await client.ws.send_json(msg)

    async def close(self) -> None:
        self._global_stop.set()
        for w in list(self.watches.values()):
            w.stop.set()
        self.watches.clear()
        for t in (self._global, self._beat):
            if t is not None:
                t.cancel()
