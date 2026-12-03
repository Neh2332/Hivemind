from __future__ import annotations

import asyncio
from collections.abc import Callable


class Coalescer:
    def __init__(self, flush: Callable[[str, str], None], delay: float = 0.05, loop=None):
        self._flush = flush
        self.delay = delay
        self._loop = loop
        self._buf: dict[str, list[str]] = {}
        self._timer = None

    def add(self, item_id: str, text: str) -> None:
        if not text:
            return
        self._buf.setdefault(item_id, []).append(text)
        if self._timer is None:
            loop = self._loop or asyncio.get_running_loop()
            self._timer = loop.call_later(self.delay, self.flush_all)

    def flush_item(self, item_id: str) -> None:
        parts = self._buf.pop(item_id, None)
        if not self._buf:
            self._stop_timer()
        if parts:
            self._flush(item_id, "".join(parts))

    def flush_all(self) -> None:
        self._stop_timer()
        buf, self._buf = self._buf, {}
        for item_id, parts in buf.items():
            self._flush(item_id, "".join(parts))

    def discard(self, item_id: str) -> None:
        self._buf.pop(item_id, None)
        if not self._buf:
            self._stop_timer()

    def _stop_timer(self) -> None:
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
