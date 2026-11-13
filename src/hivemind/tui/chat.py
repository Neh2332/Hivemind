from __future__ import annotations

from pathlib import Path

from rich.text import Text
from textual import events
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.message import Message
from textual.widget import Widget
from textual.widgets import Button, Static

from hivemind.tui.terminal import ClaudeSession, TerminalView
from hivemind.uiprefs import (
    _ws_key,
    autostart_enabled,
    save_ui_prefs,
    save_workspace_prefs,
    ui_prefs,
    workspace_prefs,
)

__all__ = [
    "LAYOUTS",
    "ChatPanel",
    "Divider",
    "_ws_key",
    "autostart_enabled",
    "save_ui_prefs",
    "save_workspace_prefs",
    "ui_prefs",
    "workspace_prefs",
]

LAYOUTS = ["split", "chat", "dash"]


class Divider(Widget):
    DEFAULT_CSS = """
    Divider { width: 1; height: 1fr; background: $panel; }
    Divider:hover { background: $accent; }
    """

    class Moved(Message):
        def __init__(self, screen_x: int, done: bool = False, reset: bool = False) -> None:
            super().__init__()
            self.screen_x = screen_x
            self.done = done
            self.reset = reset

    def __init__(self, **kw) -> None:
        super().__init__(**kw)
        self._dragging = False
        self.tooltip = "Drag to resize the chat. Double-click to reset."

    def render(self) -> Text:
        return Text("┃" * 1)

    def on_mouse_down(self, event: events.MouseDown) -> None:
        self._dragging = True
        self.capture_mouse()

    def on_mouse_move(self, event: events.MouseMove) -> None:
        if self._dragging:
            self.post_message(self.Moved(event.screen_x))

    def on_mouse_up(self, event: events.MouseUp) -> None:
        if self._dragging:
            self._dragging = False
            self.release_mouse()
            self.post_message(self.Moved(event.screen_x, done=True))

    def on_click(self, event: events.Click) -> None:
        if event.chain >= 2:
            self.post_message(self.Moved(0, done=True, reset=True))


class ChatPanel(Vertical):
    DEFAULT_CSS = """
    ChatPanel { height: 1fr; }
    ChatPanel #chat-bar { height: 1; background: $panel; }
    ChatPanel #chat-bar Static { width: 1fr; min-width: 8; height: 1; padding: 0 1; text-wrap: nowrap; text-overflow: ellipsis; }
    ChatPanel #chat-bar Button { height: 1; min-width: 6; border: none; margin: 0 0 0 1; }
    ChatPanel #chat-empty { height: 1fr; align: center middle; }
    ChatPanel #chat-empty Static { width: auto; height: auto; text-align: center; margin-bottom: 1; }
    ChatPanel #chat-empty Button { margin: 0 1; }
    ChatPanel #chat-empty Horizontal { width: auto; height: auto; }
    """

    class Request(Message):
        def __init__(self, action: str) -> None:
            super().__init__()
            self.action = action

    def __init__(self, root: Path, **kw) -> None:
        super().__init__(**kw)
        self.root = root

    def compose(self) -> ComposeResult:
        with Horizontal(id="chat-bar"):
            yield Static(Text("Manager chat", style="bold"), id="chat-title")
            yield Button("Focus (F6)", id="chat-focus", tooltip="Move the keyboard between the chat and the dashboard")
            yield Button("Layout (F8)", id="chat-layout", tooltip="Split, chat only, or dashboard only")
            yield Button("New chat", id="chat-new", tooltip="Start a fresh manager chat")
            yield Button("Copy", id="chat-copy", tooltip="Copy the screen, all output or the whole conversation. Right-drag in the chat to copy a selection.")
            yield Button("Restart", id="chat-restart", tooltip="Restart claude, resuming the last chat")

    @property
    def session(self) -> ClaudeSession | None:
        return self.app.sessions.get(str(self.root))

    def show(self) -> None:
        for w in list(self.query("#chat-empty, TerminalView")):
            w.remove()
        s = self.session
        if s is not None and s.started:
            s.on_clipboard = lambda text: self.app.call_from_thread(self.copy_text, text, "Claude copied")
            self.mount(TerminalView(s, id="chat-term"))
            self._status()
            return
        msg = s.error if s and s.error else "The manager chat is not running."
        box = Vertical(id="chat-empty")
        self.mount(box)
        box.mount(Static(Text(msg + "\nIt runs the real claude CLI here, on your subscription.", style="dim")))
        row = Horizontal()
        box.mount(row)
        row.mount(Button("Start manager", id="chat-start", variant="primary"))
        row.mount(Button("New chat", id="chat-start-new"))
        self._status()

    def _status(self) -> None:
        s = self.session
        if s is None:
            state = "not started"
        elif s.exited:
            state = "exited"
        else:
            state = "running"
        args = " ".join(s.args[1:]) if s else ""
        plain = getattr(self.app, "plain", False)
        symbol = "" if plain else {"running": "● ", "exited": "○ ", "not started": "· "}[state]
        title = self.query_one("#chat-title", Static)
        title.update(Text.assemble(("Chat ", "bold"), (f"{symbol}{state}", "dim")))
        title.tooltip = f"Manager chat: {state}" + (f"\nclaude {args}" if args else "")

    def copy_text(self, text: str, what: str = "Copied") -> None:
        from hivemind.clipboard import set_clipboard

        if not text.strip():
            self.notify("Nothing to copy.", timeout=2)
            return
        if not set_clipboard(text):
            self.app.copy_to_clipboard(text)
        lines = text.count("\n") + 1
        self.notify(f"{what} {len(text)} characters ({lines} line{'s' if lines != 1 else ''}) to the clipboard.", timeout=2)

    def on_terminal_view_copied(self, event: TerminalView.Copied) -> None:
        event.stop()
        self.copy_text(event.text)

    def on_terminal_view_menu_requested(self, event: TerminalView.MenuRequested) -> None:
        event.stop()
        self.copy_menu(event.screen_x, event.screen_y)

    def copy_menu(self, x: int, y: int) -> None:
        from hivemind.tui.widgets import ContextMenu

        s = self.session
        if s is None:
            return
        items = [
            ("Copy visible screen", "screen"),
            ("Copy all output", "all"),
            ("Copy whole conversation", "conversation"),
            ("Paste", "paste"),
        ]

        def done(key: str | None) -> None:
            if key == "screen":
                self.copy_text(s.text())
            elif key == "all":
                self.copy_text(s.all_text())
            elif key == "conversation":
                self.copy_conversation()
            elif key == "paste":
                from hivemind.clipboard import get_clipboard

                terms = list(self.query(TerminalView))
                if terms:
                    terms[0].paste(get_clipboard())
                    terms[0].focus()

        self.app.push_screen(ContextMenu(items, x, y), done)

    def copy_conversation(self) -> None:
        import json

        from hivemind.tui.terminal import conversation_text

        try:
            sess = json.loads((self.root / ".hivemind" / "session.json").read_text(encoding="utf-8"))
        except Exception:
            sess = {}
        tp = sess.get("transcript_path")
        text = conversation_text(Path(tp)) if tp and Path(tp).exists() else ""
        if not text and self.session is not None:
            text = self.session.all_text()
        self.copy_text(text, "Copied the conversation:")

    def on_terminal_view_exited(self, _event: TerminalView.Exited) -> None:
        self._status()
        self.notify("The manager chat exited. Use Restart or New chat to open it again.", timeout=6)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        mapping = {
            "chat-focus": "focus", "chat-layout": "layout", "chat-new": "new", "chat-restart": "restart",
            "chat-start": "start", "chat-start-new": "new",
        }
        if event.button.id == "chat-copy":
            event.stop()
            region = event.button.region
            self.copy_menu(region.x, region.y + 1)
            return
        action = mapping.get(event.button.id or "")
        if action:
            event.stop()
            self.post_message(self.Request(action))

    def focus_terminal(self) -> bool:
        terms = list(self.query(TerminalView))
        if terms:
            terms[0].focus()
            return True
        return False
