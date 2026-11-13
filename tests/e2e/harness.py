from __future__ import annotations

import os
import re
import time
from dataclasses import dataclass, field
from pathlib import Path

KEYS = {
    "enter": "\r", "esc": "\x1b", "tab": "\t", "backspace": "\x7f", "space": " ",
    "up": "\x1b[A", "down": "\x1b[B", "right": "\x1b[C", "left": "\x1b[D",
    "home": "\x1b[H", "end": "\x1b[F", "delete": "\x1b[3~", "pageup": "\x1b[5~", "pagedown": "\x1b[6~",
    "f1": "\x1bOP", "f2": "\x1bOQ", "f5": "\x1b[15~", "f6": "\x1b[17~", "f8": "\x1b[19~",
    "ctrl+p": "\x10", "ctrl+s": "\x13", "ctrl+l": "\x0c", "ctrl+q": "\x11", "ctrl+w": "\x17",
}


@dataclass
class Step:
    name: str
    ok: bool
    ms: float


@dataclass
class TermDriver:
    home: Path
    cols: int = 160
    rows: int = 45
    args: list[str] = field(default_factory=lambda: ["lobby"])
    steps: list[Step] = field(default_factory=list)

    def __post_init__(self) -> None:
        from hivemind.paths import safe_which
        from hivemind.tui.terminal import ClaudeSession

        os.environ.update(
            HIVEMIND_HOME=str(self.home / "home"),
            HIVEMIND_WORKSPACES_ROOT=str(self.home / "Hivemind"),
            CLAUDE_CONFIG_DIR=str(self.home / "claude"),
            HIVEMIND_NO_AUTOSTART="1",
            HIVEMIND_NO_SOUND="1",
            HIVEMIND_REDUCED_MOTION="1",
        )
        os.environ.pop("NO_COLOR", None)
        hm = safe_which("hm")
        if hm is None:
            raise RuntimeError("hm is not installed on PATH (uv tool install --editable .)")
        self.session = ClaudeSession(self.home, [hm, *self.args], rows=self.rows, cols=self.cols)

    def start(self, expect: str = "Lobby", timeout: float = 30.0) -> float:
        t = time.perf_counter()
        self.session.start()
        ok = self.wait_for(expect, timeout)
        ms = (time.perf_counter() - t) * 1000
        self.steps.append(Step(f"start ({expect})", ok, ms))
        if not ok:
            raise AssertionError(f"'{expect}' never appeared. Screen:\n{self.text()}")
        self.settle()
        return ms

    def stop(self) -> None:
        self.session.stop()

    def text(self) -> str:
        return "\n".join(self.session.screen.display)

    def lines(self) -> list[str]:
        return list(self.session.screen.display)

    def wait_for(self, needle: str | re.Pattern, timeout: float = 10.0, absent: bool = False) -> bool:
        end = time.perf_counter() + timeout
        while time.perf_counter() < end:
            screen = self.text()
            found = bool(needle.search(screen)) if isinstance(needle, re.Pattern) else needle in screen
            if found != absent:
                return True
            if self.session.exited:
                return absent
            time.sleep(0.005)
        return False

    def settle(self, quiet_ms: float = 300, timeout: float = 5.0) -> None:
        end = time.perf_counter() + timeout
        last = self.text()
        stable_since = time.perf_counter()
        while time.perf_counter() < end:
            time.sleep(0.02)
            now = self.text()
            if now != last:
                last = now
                stable_since = time.perf_counter()
            elif (time.perf_counter() - stable_since) * 1000 >= quiet_ms:
                return

    def wait_change(self, before: str, timeout: float = 5.0) -> bool:
        end = time.perf_counter() + timeout
        while time.perf_counter() < end:
            if self.text() != before:
                return True
            time.sleep(0.003)
        return False

    def press(self, *keys: str) -> None:
        for k in keys:
            self.session.write(KEYS.get(k, k))
            time.sleep(0.01)

    def type(self, text: str) -> None:
        for ch in text:
            self.session.write(ch)
            time.sleep(0.005)

    def find(self, label: str) -> tuple[int, int] | None:
        for y, line in enumerate(self.lines()):
            x = line.find(label)
            if x >= 0:
                return x + len(label) // 2, y
        return None

    def click(self, x: int, y: int, button: int = 0) -> None:
        self.session.write(f"\x1b[<{button};{x + 1};{y + 1}M")
        time.sleep(0.02)
        self.session.write(f"\x1b[<{button};{x + 1};{y + 1}m")

    def right_click(self, x: int, y: int) -> None:
        self.click(x, y, button=2)

    def click_label(self, label: str, right: bool = False) -> bool:
        pos = self.find(label)
        if pos is None:
            return False
        (self.right_click if right else self.click)(*pos)
        return True

    def step(self, name: str, action, expect: str | re.Pattern | None = None, timeout: float = 8.0, absent: bool = False) -> Step:
        before = self.text()
        t = time.perf_counter()
        action()
        ok = self.wait_for(expect, timeout, absent) if expect is not None else self.wait_change(before, timeout)
        s = Step(name, ok, (time.perf_counter() - t) * 1000)
        self.steps.append(s)
        if ok:
            self.settle(150, timeout=2.0)
        return s

    def report(self) -> str:
        return "\n".join(f"{'ok  ' if s.ok else 'FAIL'} {s.ms:8.0f} ms  {s.name}" for s in self.steps)
