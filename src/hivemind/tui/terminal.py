from __future__ import annotations

import base64
import copy
import os
import re
import threading
import time
from collections import deque
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path

import pyte
from pyte.screens import Margins
from rich.cells import cell_len
from rich.segment import Segment
from rich.style import Style
from textual import events
from textual.geometry import Region, Size
from textual.message import Message
from textual.strip import Strip
from textual.widget import Widget

IS_WINDOWS = os.name == "nt"

SPECIAL_KEYS = {
    "enter": "\r",
    "tab": "\t",
    "shift+tab": "\x1b[Z",
    "backspace": "\x7f",
    "ctrl+h": "\x08",
    "escape": "\x1b",
    "up": "\x1b[A",
    "down": "\x1b[B",
    "right": "\x1b[C",
    "left": "\x1b[D",
    "home": "\x1b[H",
    "end": "\x1b[F",
    "pageup": "\x1b[5~",
    "pagedown": "\x1b[6~",
    "insert": "\x1b[2~",
    "delete": "\x1b[3~",
    "shift+enter": "\x1b\r",
    "alt+enter": "\x1b\r",
    "ctrl+j": "\n",
    "ctrl+space": "\x00",
    "ctrl+at": "\x00",
    "f1": "\x1bOP", "f2": "\x1bOQ", "f3": "\x1bOR", "f4": "\x1bOS",
    "f5": "\x1b[15~", "f7": "\x1b[18~", "f9": "\x1b[20~", "f10": "\x1b[21~", "f11": "\x1b[23~", "f12": "\x1b[24~",
}
ARROW_CODE = {"up": "A", "down": "B", "right": "C", "left": "D", "home": "H", "end": "F"}
MOD_CODE = {"shift": 2, "alt": 3, "shift+alt": 4, "ctrl": 5, "shift+ctrl": 6, "ctrl+shift": 6, "alt+ctrl": 7, "ctrl+alt": 7}
NAMED_COLORS = {
    "black": "black", "red": "red", "green": "green", "brown": "yellow", "yellow": "yellow",
    "blue": "blue", "magenta": "magenta", "cyan": "cyan", "white": "white",
}
UNSUPPORTED_CSI = re.compile(r"\x1b\[[<>=][0-9;:]*[ -/]*[@-~]|\x1b\[\?[0-9;]*[$][@-~]|\x1b\[[0-9;]*[ ][@-~]")
COLON_SGR = re.compile(r"\x1b\[([0-9;]*:[0-9:;]*)m")
OSC52 = re.compile(r"\x1b\]52;[^;\x07\x1b]*;([^\x07\x1b]*)(?:\x07|\x1b\\)")
COMPLETE_ESC = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|P[^\x1b]*\x1b\\|[^\[\]P])", re.S)
MODE_SYNC = 2026 << 5
MOUSE_MODES = {1000 << 5, 1002 << 5, 1003 << 5}
MODE_SGR_MOUSE = 1006 << 5
MODE_ALT = {1049 << 5, 1047 << 5, 47 << 5}
STRIP_ENV = ("CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SSE_PORT", "CLAUDE_PROJECT_DIR")


def key_to_sequence(key: str, character: str | None) -> str | None:
    if key in SPECIAL_KEYS:
        return SPECIAL_KEYS[key]
    if "+" in key:
        mods, _, base = key.rpartition("+")
        if base in ARROW_CODE and mods in MOD_CODE:
            return f"\x1b[1;{MOD_CODE[mods]}{ARROW_CODE[base]}"
        if mods == "ctrl" and len(base) == 1 and base.isalpha():
            return chr(ord(base.lower()) - 96)
        if mods == "ctrl" and base == "left_square_bracket":
            return "\x1b"
        if mods == "ctrl" and base == "backslash":
            return "\x1c"
        if mods == "alt" and character and len(character) == 1:
            return "\x1b" + character
        if mods == "alt" and len(base) == 1:
            return "\x1b" + base
        if mods == "ctrl" and base == "backspace":
            return "\x17"
    if character and (character.isprintable() or character == "\t"):
        return character
    return None


def _fix_colon_sgr(m: re.Match) -> str:
    out = []
    for part in m.group(1).split(";"):
        if ":" not in part:
            out.append(part)
            continue
        bits = part.split(":")
        if bits[0] in ("38", "48") and len(bits) >= 3:
            if bits[1] == "2":
                rgb = [b for b in bits[2:] if b != ""][-3:]
                out.append(";".join([bits[0], "2", *rgb]))
            elif bits[1] == "5":
                out.append(";".join([bits[0], "5", bits[2]]))
        else:
            out.append(bits[0])
    return "\x1b[" + ";".join(out) + "m"


def clean_output(data: str) -> tuple[str, list[str]]:
    clips: list[str] = []
    for m in OSC52.finditer(data):
        payload = m.group(1)
        if payload and payload != "?":
            try:
                clips.append(base64.b64decode(payload).decode("utf-8", "replace"))
            except Exception:
                pass
    data = OSC52.sub("", data)
    data = UNSUPPORTED_CSI.sub("", data)
    data = COLON_SGR.sub(_fix_colon_sgr, data)
    return data, clips


def split_incomplete(data: str) -> tuple[str, str]:
    idx = data.rfind("\x1b")
    if idx < 0:
        return data, ""
    tail = data[idx:]
    if COMPLETE_ESC.match(tail):
        return data, ""
    if len(tail) > 1_000_000:
        return data, ""
    return data[:idx], tail


def _color(name: str) -> str | None:
    if not name or name == "default":
        return None
    if len(name) == 6 and all(c in "0123456789abcdefABCDEF" for c in name):
        return "#" + name
    if name.startswith("bright"):
        base = NAMED_COLORS.get(name[6:])
        return f"bright_{base}" if base else None
    return NAMED_COLORS.get(name)


@lru_cache(maxsize=8192)
def char_style(fg: str, bg: str, bold: bool, italics: bool, underscore: bool, strike: bool, reverse: bool) -> Style:
    try:
        return Style(color=_color(fg), bgcolor=_color(bg), bold=bold or None, italic=italics or None,
                     underline=underscore or None, strike=strike or None, reverse=reverse or None)
    except Exception:
        return Style()


Cell = tuple[str, Style, bool]
ALT_SCREEN_MODES = {1049, 1047, 47}
WIDE_PLACEHOLDER: Cell = ("", Style(), False)
HINT_STYLE = Style(reverse=True, bold=True)


@lru_cache(maxsize=8192)
def _wc(ch: str) -> int:
    from wcwidth import wcwidth

    return wcwidth(ch)


@lru_cache(maxsize=8192)
def _char_kind(ch: str) -> str:
    import unicodedata

    cp = ord(ch)
    if cp == 0xFE0F:
        return "emoji_vs"
    if cp == 0x200D:
        return "zwj"
    if 0x1F3FB <= cp <= 0x1F3FF or 0xE0020 <= cp <= 0xE007F:
        return "drop"
    width = _wc(ch)
    if width < 0:
        return "drop"
    if width == 0 and not unicodedata.combining(ch):
        return "drop"
    return "normal"


class TermScreen(pyte.Screen):
    def __init__(self, columns: int, lines: int, history: int = 5000) -> None:
        self.history: deque = deque(maxlen=history)
        self.scrolled_off = 0
        self.alt_saved = None
        self.last_char = " "
        super().__init__(columns, lines)

    @property
    def in_alt(self) -> bool:
        return self.alt_saved is not None

    def reset(self) -> None:
        super().reset()
        self.history.clear()
        self.alt_saved = None

    def _push_history(self, row) -> None:
        if self.alt_saved is None:
            self.history.append(row)
            self.scrolled_off += 1

    def index(self) -> None:
        top, bottom = self.margins or Margins(0, self.lines - 1)
        if self.cursor.y == bottom and top == 0:
            self._push_history(self.buffer[0])
        super().index()

    def scroll_up(self, count: int | None = None, *args, **kwargs) -> None:
        top, bottom = self.margins or Margins(0, self.lines - 1)
        for _ in range(min(max(1, count or 1), bottom - top + 1)):
            if top == 0:
                self._push_history(self.buffer[0])
            for y in range(top, bottom):
                self.buffer[y] = self.buffer[y + 1]
            self.buffer.pop(bottom, None)
        self.dirty.update(range(self.lines))

    def scroll_down(self, count: int | None = None, *args, **kwargs) -> None:
        top, bottom = self.margins or Margins(0, self.lines - 1)
        for _ in range(min(max(1, count or 1), bottom - top + 1)):
            for y in range(bottom, top, -1):
                self.buffer[y] = self.buffer[y - 1]
            self.buffer.pop(top, None)
        self.dirty.update(range(self.lines))

    def draw(self, data: str) -> None:
        if not data:
            return
        if data.isascii():
            super().draw(data)
            self.last_char = data[-1]
            return
        run: list[str] = []
        skip_next = False
        for ch in data:
            if skip_next:
                skip_next = False
                if _char_kind(ch) != "zwj":
                    continue
            kind = _char_kind(ch)
            if kind == "normal":
                run.append(ch)
                continue
            if run:
                super().draw("".join(run))
                self.last_char = run[-1]
                run = []
            if kind == "emoji_vs":
                self._widen_previous()
            elif kind == "zwj":
                skip_next = True
        if run:
            super().draw("".join(run))
            self.last_char = run[-1]

    def _widen_previous(self) -> None:
        x, y = self.cursor.x, self.cursor.y
        if x <= 0 or x >= self.columns:
            return
        line = self.buffer[y]
        prev = line[x - 1]
        if prev.data == "" or _wc(prev.data[0]) != 1:
            return
        line[x] = prev._replace(data="")
        self.cursor.x = x + 1
        self.dirty.add(y)

    def repeat_last(self, count: int | None = None, *args, **kwargs) -> None:
        self.draw(self.last_char * min(max(1, count or 1), self.columns * self.lines))

    def erase_in_display(self, how: int = 0, *args, **kwargs) -> None:
        super().erase_in_display(how, *args, **kwargs)
        if how == 3:
            self.history.clear()

    def set_mode(self, *modes, **kwargs) -> None:
        if kwargs.get("private") and self.alt_saved is None and any(m in ALT_SCREEN_MODES for m in modes):
            self.alt_saved = (dict(self.buffer), copy.copy(self.cursor), self.margins)
            self.buffer.clear()
            self.dirty.update(range(self.lines))
        super().set_mode(*modes, **kwargs)

    def reset_mode(self, *modes, **kwargs) -> None:
        if kwargs.get("private") and self.alt_saved is not None and any(m in ALT_SCREEN_MODES for m in modes):
            buffer, cursor, margins = self.alt_saved
            self.alt_saved = None
            self.buffer.clear()
            self.buffer.update({y: row for y, row in buffer.items() if y < self.lines})
            self.cursor = cursor
            self.margins = margins if margins is None or margins.bottom < self.lines else None
            self.ensure_hbounds()
            self.ensure_vbounds()
            self.dirty.update(range(self.lines))
        super().reset_mode(*modes, **kwargs)


class TermStream(pyte.Stream):
    csi = {**pyte.Stream.csi, "S": "scroll_up", "T": "scroll_down", "b": "repeat_last"}


@lru_cache(maxsize=4096)
def _width(data: str) -> int:
    return cell_len(data)


def row_cells(row, cols: int) -> list[Cell]:
    cells: list[Cell] = []
    append = cells.append
    x = 0
    while x < cols:
        ch = row[x]
        data = ch.data
        if data == "":
            append((" ", Style(), False))
            x += 1
            continue
        if "\ufe0f" in data:
            data = data.replace("\ufe0f", "") or " "
        width = _width(data)
        if width > 2:
            data = data[0]
            width = _width(data)
        style = char_style(ch.fg, ch.bg, ch.bold, ch.italics, ch.underscore, ch.strikethrough, False)
        if width == 2:
            if x + 1 < cols and row[x + 1].data == "":
                append((data, style, ch.reverse))
                append(WIDE_PLACEHOLDER)
                x += 2
                continue
            append((" ", style, ch.reverse))
        elif width == 0:
            append((" ", style, ch.reverse))
        else:
            append((data, style, ch.reverse))
        x += 1
    return cells


def row_text(row, cols: int) -> str:
    return "".join(c[0] for c in row_cells(row, cols)).rstrip()


class ClaudeSession:
    def __init__(self, root: Path, args: list[str], rows: int = 30, cols: int = 100) -> None:
        self.root = root
        self.args = args
        self.rows = max(5, rows)
        self.cols = max(20, cols)
        self.screen = TermScreen(self.cols, self.rows, history=5000)
        self.stream = TermStream(self.screen)
        self.view_offset = 0
        self._seen_scrolled = 0
        self._was_scrolled = False
        self.lock = threading.RLock()
        self.proc = None
        self.version = 0
        self.exited = False
        self.error = ""
        self.started = 0.0
        self.on_clipboard: Callable[[str], None] | None = None
        self._carry = ""
        self._dirty = True
        self._sync_since = 0.0
        self.frame: list[list[Cell]] = []
        self.frame_cursor: tuple[int, int, bool] = (0, 0, True)
        self.frame_version = -1
        self.changed_rows: set[int] | None = None
        self.on_output: Callable[[], None] | None = None
        self._wake_pending = False
        self._thread: threading.Thread | None = None

    @property
    def alive(self) -> bool:
        return self.proc is not None and not self.exited

    def start(self) -> None:
        from hivemind.paths import safe_which

        exe = self.args[0] if os.path.isabs(self.args[0]) else safe_which(self.args[0])
        argv = [exe or self.args[0], *self.args[1:]]
        env = {k: v for k, v in os.environ.items() if k not in STRIP_ENV}
        env.update({"TERM": "xterm-256color", "COLORTERM": "truecolor", "PYTHONUTF8": "1"})
        try:
            if exe is None:
                raise FileNotFoundError(f"{self.args[0]} is not on PATH")
            if IS_WINDOWS:
                from winpty import PtyProcess

                self.proc = PtyProcess.spawn(argv, cwd=str(self.root), env=env, dimensions=(self.rows, self.cols))
            else:
                from ptyprocess import PtyProcess

                self.proc = PtyProcess.spawn(argv, cwd=str(self.root), env=env, dimensions=(self.rows, self.cols))
        except Exception as exc:
            self.error = f"Could not start {' '.join(self.args)}: {exc}"
            self.exited = True
            self.version += 1
            return
        self.screen.write_process_input = self.write
        self.started = time.time()
        self.exited = False
        self._thread = threading.Thread(target=self._reader, name="hivemind-claude-reader", daemon=True)
        self._thread.start()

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
            self.feed(data)
        self.exited = True
        self.version += 1
        self.notify()

    def notify(self) -> None:
        callback = self.on_output
        if callback is None or self._wake_pending:
            return
        self._wake_pending = True
        try:
            callback()
        except Exception:
            self._wake_pending = False

    def woke(self) -> None:
        self._wake_pending = False

    def feed(self, data: str) -> None:
        data, self._carry = split_incomplete(self._carry + data)
        if not data:
            return
        data, clips = clean_output(data)
        with self.lock:
            try:
                self.stream.feed(data)
            except Exception:
                pass
            self._dirty = True
            self.version += 1
        self.notify()
        for text in clips:
            if self.on_clipboard:
                self.on_clipboard(text)

    def mode(self, flag: int) -> bool:
        return flag in self.screen.mode

    @property
    def mouse_tracking(self) -> bool:
        return any(m in self.screen.mode for m in MOUSE_MODES)

    @property
    def pending(self) -> bool:
        return self._dirty

    def snapshot(self, force: bool = False) -> bool:
        with self.lock:
            if not self._dirty and not force:
                return False
            if MODE_SYNC in self.screen.mode and not force:
                now = time.monotonic()
                if not self._sync_since:
                    self._sync_since = now
                if now - self._sync_since < 0.25:
                    return False
            self._sync_since = 0.0
            screen = self.screen
            cols = screen.columns
            new_lines = screen.scrolled_off - self._seen_scrolled
            self._seen_scrolled = screen.scrolled_off
            if screen.in_alt or not screen.history:
                self.view_offset = 0
            elif self.view_offset:
                self.view_offset = min(len(screen.history), self.view_offset + new_lines)
            if self.view_offset:
                self._was_scrolled = True
                self.frame = self._scrolled_frame(cols)
                self.frame_cursor = (0, 0, True)
                screen.dirty.clear()
                self.frame_version = self.version
                self.changed_rows = None
                self._dirty = False
                return True
            full = force or self._was_scrolled or len(self.frame) != screen.lines or (self.frame and len(self.frame[0]) != cols)
            self._was_scrolled = False
            if full:
                targets = range(screen.lines)
                frame: list[list[Cell]] = [[] for _ in range(screen.lines)]
            else:
                targets = sorted(y for y in screen.dirty if 0 <= y < screen.lines)
                frame = list(self.frame)
            for y in targets:
                frame[y] = row_cells(screen.buffer[y], cols)
            screen.dirty.clear()
            old_cursor = self.frame_cursor[1]
            self.frame = frame
            self.frame_cursor = (screen.cursor.x, screen.cursor.y, screen.cursor.hidden)
            self.frame_version = self.version
            if full:
                self.changed_rows = None
            elif self.changed_rows is not None:
                self.changed_rows.update(targets)
                self.changed_rows.update((old_cursor, screen.cursor.y))
            self._dirty = False
            return True

    def _scrolled_frame(self, cols: int) -> list[list[Cell]]:
        screen = self.screen
        history = screen.history
        lines = screen.lines
        total = len(history) + lines
        end = total - self.view_offset
        start = max(0, end - lines)
        frame: list[list[Cell]] = []
        for i in range(start, end):
            row = history[i] if i < len(history) else screen.buffer[i - len(history)]
            frame.append(row_cells(row, cols))
        while len(frame) < lines:
            frame.append([(" ", Style(), False)] * cols)
        hint = f" Scrolled up {self.view_offset} line{'s' if self.view_offset != 1 else ''}. Scroll down or type to go back to the live chat. "
        hint = hint[:cols]
        frame[-1] = [(ch, HINT_STYLE, False) for ch in hint] + [(" ", Style(), False)] * (cols - len(hint))
        return frame

    @property
    def scrolled(self) -> bool:
        return self.view_offset > 0

    def take_changed(self) -> set[int] | None:
        with self.lock:
            rows = self.changed_rows
            self.changed_rows = set()
            return rows

    def write(self, data: str) -> None:
        if not self.alive or not data:
            return
        try:
            if IS_WINDOWS:
                self.proc.write(data)
            else:
                self.proc.write(data.encode("utf-8"))
        except Exception:
            pass

    def resize(self, rows: int, cols: int) -> None:
        rows, cols = max(5, rows), max(20, cols)
        if (rows, cols) == (self.rows, self.cols):
            return
        self.rows, self.cols = rows, cols
        with self.lock:
            self.screen.resize(rows, cols)
            self._dirty = True
            self.version += 1
        if self.alive:
            try:
                self.proc.setwinsize(rows, cols)
            except Exception:
                pass

    def scroll(self, lines: int) -> None:
        with self.lock:
            if self.screen.in_alt:
                return
            new = max(0, min(len(self.screen.history), self.view_offset - lines))
            if new == self.view_offset:
                return
            self.view_offset = new
            self._dirty = True
            self.version += 1

    def to_bottom(self) -> None:
        with self.lock:
            if self.view_offset:
                self.view_offset = 0
                self._dirty = True
                self.version += 1

    def stop(self) -> None:
        if self.proc is not None:
            try:
                if self.proc.isalive():
                    self.proc.terminate(force=True)
            except Exception:
                pass
        self.exited = True
        self.version += 1

    def text(self) -> str:
        with self.lock:
            cols = self.screen.columns
            return "\n".join(row_text(self.screen.buffer[y], cols) for y in range(self.screen.lines))

    def all_text(self) -> str:
        with self.lock:
            cols = self.screen.columns
            lines = [] if self.screen.in_alt else [row_text(row, cols) for row in self.screen.history]
            lines.extend(row_text(self.screen.buffer[y], cols) for y in range(self.screen.lines))
        while lines and not lines[-1]:
            lines.pop()
        return "\n".join(lines)

    def frame_text(self, start: tuple[int, int], end: tuple[int, int]) -> str:
        (x0, y0), (x1, y1) = sorted([start, end], key=lambda p: (p[1], p[0]))
        out = []
        frame = self.frame
        for y in range(y0, y1 + 1):
            if y >= len(frame):
                break
            row = frame[y]
            a = x0 if y == y0 else 0
            b = x1 if y == y1 else len(row) - 1
            out.append("".join(c[0] for c in row[a: b + 1]).rstrip())
        return "\n".join(out)


def conversation_text(transcript: Path) -> str:
    import json

    out = []
    try:
        with open(transcript, encoding="utf-8") as fh:
            for raw in fh:
                try:
                    obj = json.loads(raw)
                except Exception:
                    continue
                kind = obj.get("type")
                if kind not in ("user", "assistant") or obj.get("isMeta"):
                    continue
                content = (obj.get("message") or {}).get("content")
                parts = []
                if isinstance(content, str):
                    parts.append(content)
                elif isinstance(content, list):
                    for p in content:
                        if isinstance(p, dict) and p.get("type") == "text":
                            parts.append(str(p.get("text", "")))
                text = "\n".join(t for t in parts if t.strip())
                if not text or text.startswith("<"):
                    continue
                out.append(("You: " if kind == "user" else "Claude: ") + text)
    except OSError:
        return ""
    return "\n\n".join(out)


class TerminalView(Widget, can_focus=True):
    DEFAULT_CSS = """
    TerminalView { width: 1fr; height: 1fr; background: $background; }
    """
    SELECT_STYLE = Style(reverse=True)

    class Exited(Message):
        pass

    class MenuRequested(Message):
        def __init__(self, screen_x: int, screen_y: int) -> None:
            super().__init__()
            self.screen_x = screen_x
            self.screen_y = screen_y

    class Copied(Message):
        def __init__(self, text: str) -> None:
            super().__init__()
            self.text = text

    def __init__(self, session: ClaudeSession, **kw) -> None:
        super().__init__(**kw)
        self.session = session
        self._seen = -1
        self._exited_sent = False
        self._sel_start: tuple[int, int] | None = None
        self._sel_end: tuple[int, int] | None = None
        self._selecting = False
        self._sel_moved = False
        self._left_down = False
        self._lines: dict[int, Strip] = {}
        self._last_paint = 0.0
        self._paint_timer = None
        self._cursor_row = -1
        self.tooltip = None

    FRAME_GAP = 1 / 60

    def on_mount(self) -> None:
        import asyncio
        import contextvars

        loop = asyncio.get_running_loop()
        ctx = contextvars.copy_context()

        def wake() -> None:
            try:
                loop.call_soon_threadsafe(self._wake, context=ctx)
            except RuntimeError:
                pass

        self.session.on_output = wake
        self.session.woke()
        self.set_interval(1.0, self._safety)
        self._sync_size()
        self.session.snapshot(force=True)
        self.session.take_changed()

    def on_unmount(self) -> None:
        if self.session.on_output is not None:
            self.session.on_output = None

    def _wake(self) -> None:
        self.session.woke()
        if self._paint_timer is not None:
            return
        wait = self.FRAME_GAP - (time.monotonic() - self._last_paint)
        if wait <= 0:
            self._paint()
        else:
            self._paint_timer = self.set_timer(wait, self._timed_paint)

    def _timed_paint(self) -> None:
        self._paint_timer = None
        self._paint()

    def _safety(self) -> None:
        if self.session.pending or (self.session.exited and not self._exited_sent):
            self._paint()

    def _paint(self) -> None:
        if not self.is_attached:
            return
        if self.session.snapshot():
            self._last_paint = time.monotonic()
            self._repaint(self.session.take_changed())
        elif self.session.pending and self._paint_timer is None:
            self._paint_timer = self.set_timer(0.03, self._timed_paint)
        if self.session.exited and not self._exited_sent:
            self._exited_sent = True
            self.session.snapshot(force=True)
            self.session.take_changed()
            self._repaint(None)
            self.post_message(self.Exited())

    def _repaint(self, rows: set[int] | None) -> None:
        height = self.size.height
        cursor_row = self.session.frame_cursor[1]
        if rows is None or len(rows) > max(4, height // 2):
            self._lines.clear()
            self.refresh()
        else:
            rows = set(rows)
            rows.update((cursor_row, self._cursor_row))
            width = self.size.width
            for y in rows:
                self._lines.pop(y, None)
                if 0 <= y < height:
                    self.refresh(Region(0, y, width, 1))
        self._cursor_row = cursor_row

    def full_repaint(self) -> None:
        self._lines.clear()
        self.refresh()

    def on_resize(self, _event: events.Resize) -> None:
        self._sync_size()
        self.session.snapshot(force=True)
        self.session.take_changed()
        self.full_repaint()

    def _sync_size(self) -> None:
        w, h = self.size.width, self.size.height
        if w > 0 and h > 0:
            self.session.resize(h, w)

    def get_content_width(self, container: Size, viewport: Size) -> int:
        return container.width

    def get_content_height(self, container: Size, viewport: Size, width: int) -> int:
        return container.height

    def _selected(self, x: int, y: int) -> bool:
        if self._sel_start is None or self._sel_end is None or not self._sel_moved:
            return False
        (x0, y0), (x1, y1) = sorted([self._sel_start, self._sel_end], key=lambda p: (p[1], p[0]))
        if y < y0 or y > y1:
            return False
        if y0 == y1:
            return x0 <= x <= x1
        if y == y0:
            return x >= x0
        if y == y1:
            return x <= x1
        return True

    def render_line(self, y: int) -> Strip:
        width = self.size.width
        frame = self.session.frame
        if y >= len(frame):
            return Strip.blank(width)
        cx, cy, hidden = self.session.frame_cursor
        show_cursor = self.has_focus and not hidden and cy == y
        selecting = self._sel_moved and self._sel_start is not None
        plain = not show_cursor and not selecting
        if plain:
            cached = self._lines.get(y)
            if cached is not None and cached.cell_length == width:
                return cached
        strip = self._build_line(frame[y], y, width, cx if show_cursor else -1, selecting)
        if plain:
            self._lines[y] = strip
        return strip

    def _build_line(self, row: list[Cell], y: int, width: int, cx: int, selecting: bool) -> Strip:
        show_cursor = cx >= 0
        segments: list[Segment] = []
        run: list[str] = []
        run_style: Style | None = None
        for x, (data, style, reverse) in enumerate(row[:width]):
            if data == "":
                continue
            flip = reverse != (show_cursor and x == cx)
            if selecting and self._selected(x, y):
                flip = not flip
            st = style + self.SELECT_STYLE if flip else style
            if st != run_style and run:
                segments.append(Segment("".join(run), run_style))
                run = []
            run_style = st
            run.append(data)
        if run:
            segments.append(Segment("".join(run), run_style))
        return Strip(segments).adjust_cell_length(width)

    def on_key(self, event: events.Key) -> None:
        seq = key_to_sequence(event.key, event.character)
        if seq is None:
            return
        event.stop()
        event.prevent_default()
        self._clear_selection()
        self.session.to_bottom()
        self.session.write(seq)

    def on_paste(self, event: events.Paste) -> None:
        event.stop()
        event.prevent_default()
        self.paste(event.text)

    def paste(self, text: str) -> None:
        if not text:
            return
        text = text.replace("\r\n", "\n").replace("\x1b[200~", "").replace("\x1b[201~", "")
        self.session.to_bottom()
        self.session.write("\x1b[200~" + text + "\x1b[201~")

    def _mouse_report(self, button: int, x: int, y: int, release: bool = False) -> None:
        if not self.session.mouse_tracking:
            return
        if self.session.mode(MODE_SGR_MOUSE):
            self.session.write(f"\x1b[<{button};{x + 1};{y + 1}{'m' if release else 'M'}")
        else:
            if x > 222 or y > 222:
                return
            code = 3 if release else button
            self.session.write("\x1b[M" + chr(32 + code) + chr(33 + x) + chr(33 + y))

    def on_mouse_scroll_up(self, event: events.MouseScrollUp) -> None:
        event.stop()
        if self.session.mouse_tracking:
            self._mouse_report(64, event.x, event.y)
        else:
            self.session.scroll(-3)
            self._paint()

    def on_mouse_scroll_down(self, event: events.MouseScrollDown) -> None:
        event.stop()
        if self.session.mouse_tracking:
            self._mouse_report(65, event.x, event.y)
        else:
            self.session.scroll(3)
            self._paint()

    def on_mouse_down(self, event: events.MouseDown) -> None:
        if event.button == 3:
            event.stop()
            self._sel_start = self._sel_end = (event.x, event.y)
            self._selecting = True
            self._sel_moved = False
            self.capture_mouse()
            return
        if event.button == 1:
            self.focus()
            self._clear_selection()
            self._left_down = True
            self._mouse_report(0, event.x, event.y)

    def on_mouse_move(self, event: events.MouseMove) -> None:
        if self._selecting:
            pos = (max(0, min(event.x, self.size.width - 1)), max(0, min(event.y, self.size.height - 1)))
            if pos != self._sel_end:
                self._sel_end = pos
                self._sel_moved = True
                self.refresh()
            return
        if self._left_down and self.session.mouse_tracking:
            self._mouse_report(32, event.x, event.y)

    def on_mouse_up(self, event: events.MouseUp) -> None:
        if event.button == 3 and self._selecting:
            event.stop()
            self._selecting = False
            self.release_mouse()
            if self._sel_moved and self._sel_start and self._sel_end:
                text = self.session.frame_text(self._sel_start, self._sel_end)
                if text.strip():
                    self.post_message(self.Copied(text))
                self.set_timer(1.2, self._clear_selection)
            else:
                self._clear_selection()
                self.post_message(self.MenuRequested(event.screen_x, event.screen_y))
            return
        if event.button == 1 and self._left_down:
            self._left_down = False
            self._mouse_report(0, event.x, event.y, release=True)

    def on_click(self, event: events.Click) -> None:
        if event.button == 1:
            self.focus()

    def _clear_selection(self) -> None:
        if self._sel_start is not None:
            self._sel_start = self._sel_end = None
            self._sel_moved = False
            self.refresh()

    def on_focus(self) -> None:
        self.refresh()

    def on_blur(self) -> None:
        self.refresh()
