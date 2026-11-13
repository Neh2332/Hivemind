from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

from rich.text import Text
from textual import events, work
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen, Screen
from textual.widgets import Button, Footer, Label, OptionList, RichLog, Static, TabbedContent, TabPane, Tabs, TextArea
from textual.widgets.option_list import Option

from hivemind import actions, gitops
from hivemind.actions import ActionError
from hivemind.actions import quarantine_source as quarantine_source
from hivemind.editor import label as editor_label
from hivemind.gen.agents import generate
from hivemind.scan import scan_text
from hivemind.store.files import (
    load_task,
    now_iso,
    read_text,
    save_team,
)
from hivemind.store.models import BOARD_COLUMNS, COLUMN_STATUS
from hivemind.tui.agent_form import AgentForm
from hivemind.tui.chat import LAYOUTS, ChatPanel, Divider, autostart_enabled, save_ui_prefs, save_workspace_prefs, ui_prefs, workspace_prefs
from hivemind.tui.devtools import FilesPane, ShellPane, TestsPane
from hivemind.tui.git_pane import GitPane
from hivemind.tui.github import GitHubPane
from hivemind.tui.panes import (
    ActivityPane,
    AnalyticsPane,
    BoardPane,
    ChannelsPane,
    ChatsPane,
    HelpPane,
    MemoryPane,
    ReviewPane,
    SecurityPane,
    TaskCard,
    TeamPane,
    WorkersPane,
)
from hivemind.tui.state import WorkspaceState, describe, display_path, parse_ts
from hivemind.tui.terminal import ClaudeSession, TerminalView
from hivemind.tui.widgets import ConfirmDialog, ContextMenu, TextPrompt, TextViewer
from hivemind.workflow import sync_snapshot

TABS = [
    ("team", "1 Team"),
    ("board", "2 Board"),
    ("activity", "3 Activity"),
    ("channels", "4 Channels"),
    ("review", "5 Review"),
    ("git", "6 Git"),
    ("files", "Files"),
    ("tests", "Tests"),
    ("shell", "Shell"),
    ("memory", "Memory"),
    ("security", "Security"),
    ("chats", "Chats"),
    ("analytics", "Analytics"),
    ("workers", "Workers"),
    ("github", "GitHub"),
    ("help", "? Help"),
]
TAB_KEYS = {"1": "team", "2": "board", "3": "activity", "4": "channels", "5": "review", "6": "git"}
TAB_ACTIONS = {
    "team": {"new_agent", "edit_agent", "delete_agent", "pause_agent", "stop_run", "graph"},
    "board": {"filter", "move_card", "open_focused"},
    "activity": {"filter_agent", "pause_feed"},
    "channels": {"graph"},
    "review": {"approve", "approve_override", "request_changes", "next_file", "prev_file"},
}
SCANNED = ("/channels/", "/research/", "/plans/", "/tasks/", "/memory/log/")


class ReplayScreen(ModalScreen[None]):
    DEFAULT_CSS = """
    ReplayScreen { align: center middle; }
    ReplayScreen > Vertical { width: 92%; height: 90%; border: thick $accent; background: $surface; padding: 0 1; }
    ReplayScreen #replay-controls { height: auto; }
    ReplayScreen #replay-controls Button { margin-right: 1; }
    ReplayScreen RichLog { height: 1fr; }
    """
    BINDINGS = [Binding("escape", "close", "Close"), Binding("space", "toggle", "Play/Pause"), Binding("right", "step", "Step")]

    def __init__(self, state: WorkspaceState, task_id: int) -> None:
        super().__init__()
        self.state = state
        self.task_id = task_id
        self.items = self._collect()
        self.pos = 0
        self.speed = 4.0
        self.playing = False
        self._timer = None

    def _collect(self) -> list[tuple[float, str, str]]:
        out = []
        for ev in self.state.events:
            if ev.task == self.task_id:
                out.append((parse_ts(ev.ts), ev.ts, f"{ev.agent:<16} {describe(ev)}"))
        for msgs in self.state.channels.values():
            for m in msgs:
                if m.task == self.task_id:
                    body = m.body.splitlines()[0] if m.body else ""
                    out.append((parse_ts(m.ts), m.ts, f"{m.sender:<16} ✉ → {m.recipient}: {body[:80]}"))
        out.sort(key=lambda x: x[0])
        return out

    def compose(self) -> ComposeResult:
        t = self.state.task(self.task_id)
        with Vertical():
            yield Label(Text(f"Replay: task {self.task_id} {t.title if t else ''} ({len(self.items)} steps)", style="bold"))
            with Horizontal(id="replay-controls"):
                yield Button("Play (Space)", id="play", variant="primary")
                yield Button("Step (→)", id="step")
                yield Button("Restart", id="restart")
                yield Button("1x", id="s1")
                yield Button("4x", id="s4")
                yield Button("16x", id="s16")
                yield Button("All", id="all")
                yield Button("Close (Esc)", id="replay-close")
                yield Static("", id="replay-pos")
            yield RichLog(id="replay-log", markup=False, wrap=True)

    def on_mount(self) -> None:
        self._timer = self.set_interval(0.1, self._tick, pause=True)
        self._update_pos()

    def _emit(self) -> None:
        if self.pos >= len(self.items):
            self.playing = False
            self._timer.pause()
            return
        _, ts, text = self.items[self.pos]
        log = self.query_one(RichLog)
        line = Text()
        line.append(f"{ts[11:19]} ", style="dim")
        line.append(text)
        log.write(line)
        self.pos += 1
        self._next_at = time.monotonic() + self._gap()
        self._update_pos()

    def _gap(self) -> float:
        if self.pos >= len(self.items) or self.pos == 0:
            return 0.2
        delta = self.items[self.pos][0] - self.items[self.pos - 1][0]
        return min(3.0, max(0.05, delta / self.speed))

    def _tick(self) -> None:
        if self.playing and time.monotonic() >= getattr(self, "_next_at", 0):
            self._emit()

    def _update_pos(self) -> None:
        self.query_one("#replay-pos", Static).update(f"  {self.pos}/{len(self.items)}  speed {self.speed:g}x")

    def action_toggle(self) -> None:
        self.playing = not self.playing
        self.query_one("#play", Button).label = "Pause (Space)" if self.playing else "Play (Space)"
        if self.playing:
            self._next_at = 0
            self._timer.resume()
        else:
            self._timer.pause()

    def action_step(self) -> None:
        self._emit()

    def action_close(self) -> None:
        self.dismiss(None)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id
        if bid == "play":
            self.action_toggle()
        elif bid == "step":
            self.action_step()
        elif bid == "restart":
            self.pos = 0
            self.query_one(RichLog).clear()
            self._update_pos()
        elif bid in ("s1", "s4", "s16"):
            self.speed = float(bid[1:])
            self._update_pos()
        elif bid == "all":
            while self.pos < len(self.items):
                self._emit()
        elif bid == "replay-close":
            self.action_close()


class WorkspaceSwitcher(ModalScreen[str | None]):
    DEFAULT_CSS = """
    WorkspaceSwitcher { align: center middle; }
    WorkspaceSwitcher > Vertical { width: 70; height: auto; max-height: 80%; border: thick $accent; background: $surface; padding: 0 1; }
    WorkspaceSwitcher OptionList { height: auto; max-height: 20; }
    WorkspaceSwitcher Horizontal { height: auto; align-horizontal: right; }
    """
    BINDINGS = [Binding("escape", "close", "Close")]

    def compose(self) -> ComposeResult:
        from hivemind.registry import load_registry

        with Vertical():
            yield Label(Text("Switch workspace", style="bold"))
            opts = [Option("◂ Lobby", id="__lobby__")]
            for e in load_registry():
                if not e.archived:
                    opts.append(Option(f"{e.icon} {e.name}  ({e.path})", id=e.path))
            yield OptionList(*opts)
            with Horizontal():
                yield Button("Cancel (Esc)", id="switch-cancel")

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "switch-cancel":
            self.dismiss(None)

    def on_mount(self) -> None:
        self.query_one(OptionList).focus()

    def on_option_list_option_selected(self, event: OptionList.OptionSelected) -> None:
        self.dismiss(event.option.id)

    def action_close(self) -> None:
        self.dismiss(None)


NARROW_WIDTH = 110
PRIMARY_TABS = ("team","board", "activity", "review", "git")
SECONDARY_TABS = ("channels", "files", "tests", "shell", "memory", "security", "chats", "analytics", "workers", "github", "help")


class DashboardScreen(Screen):
    DEFAULT_CSS = """
    DashboardScreen #main { layers: base overlay; }
    DashboardScreen #tabs ContentTabs { margin-right: 11; }
    DashboardScreen #hdr-path { height: 1; overflow: hidden; }
    DashboardScreen #tabs-more { layer: overlay; dock: right; width: auto; min-width: 10; height: 1; border: none; margin: 0; padding: 0 1; }
    """
    BINDINGS = [
        *[Binding(k, f"tab('{v}')", v.capitalize(), show=False) for k, v in TAB_KEYS.items()],
        Binding("question_mark", "tab('help')", "Help", key_display="?"),
        Binding("escape", "back", "Back", show=False),
        Binding("f6", "toggle_chat_focus", "Chat/Dashboard", priority=True),
        Binding("f8", "cycle_layout", "Layout", priority=True),
        Binding("ctrl+w", "switch_workspace", "Workspaces"),
        Binding("ctrl+l", "lobby", "Lobby", show=False),
        Binding("n", "new_agent", "New agent"),
        Binding("e", "edit_agent", "Edit"),
        Binding("d", "delete_agent", "Delete"),
        Binding("p", "pause_agent", "Pause agent"),
        Binding("x", "stop_run", "Stop run"),
        Binding("g", "graph", "Graph"),
        Binding("slash", "filter", "Filter", key_display="/"),
        Binding("m", "move_card", "Move card"),
        Binding("enter", "open_focused", "Open", show=False),
        Binding("f", "filter_agent", "Filter agent"),
        Binding("p", "pause_feed", "Pause feed"),
        Binding("a", "approve", "Approve"),
        Binding("A", "approve_override", "Override", key_display="Shift+A"),
        Binding("r", "request_changes", "Request changes"),
        Binding("right_square_bracket", "next_file", "Next file", key_display="]"),
        Binding("left_square_bracket", "prev_file", "Prev file", key_display="["),
        Binding("j", "cursor_down", "Down", show=False),
        Binding("k", "cursor_up", "Up", show=False),
    ]

    def __init__(self, root: Path, plain: bool = False, start_tab: str | None = None, start_chat: bool = False) -> None:
        super().__init__()
        self.root = root
        self.force_chat = start_chat
        self._last_dash_focus = None
        self.layout_mode = "split"
        self.chat_width = 0.5
        self.plain = plain
        saved_tab = workspace_prefs(root).get("tab")
        valid = {t for t, _ in TABS}
        self.start_tab = start_tab if start_tab in valid else (saved_tab if saved_tab in valid else "team")
        self.state = WorkspaceState(root)
        self.state.reload()
        self.drag_task: int | None = None
        self._move_pending = False
        self._known_needs: set[str] = set(self.state.needs_you())
        self._scanned: set[tuple[str, float]] = set()

    def compose(self) -> ComposeResult:
        from hivemind.registry import find_entry

        entry = find_entry(self.root)
        name = entry.name if entry else self.root.name
        icon = entry.icon if entry and not self.plain else ""
        with Horizontal(id="header"):
            yield Button("☰" if not self.plain else "Menu", id="hdr-menu", tooltip="Command palette (Ctrl+P)")
            yield Button("◂ Lobby" if not self.plain else "Lobby", id="hdr-lobby", tooltip="Back to the Lobby (Ctrl+L)")
            yield Button("Workspaces (Ctrl+W)", id="hdr-switch")
            yield Static(Text(f" {icon} {name}  ", style="bold"), id="hdr-title")
            yield Static("", id="hdr-path")
            yield Button("", id="hdr-needs", variant="warning", tooltip="Things waiting for you")
            yield Button("Chat (F6)", id="hdr-launch", variant="primary", tooltip="Jump to the manager chat (starts it if needed)")
        with Horizontal(id="body"):
            yield ChatPanel(self.root, id="chat-panel")
            yield Divider(id="divider")
            with Vertical(id="main"):
                yield Button("More \u25be", id="tabs-more", tooltip="Channels (4), Files, Tests, Shell, Memory, Security, Chats, Analytics, Workers, GitHub, Help (?)")
                with TabbedContent(initial=self.start_tab, id="tabs"):
                    panes = {
                        "team": TeamPane, "board": BoardPane, "activity": ActivityPane,
                        "channels": ChannelsPane, "review": ReviewPane, "git": GitPane, "memory": MemoryPane, "security": SecurityPane,
                        "chats": ChatsPane, "analytics": AnalyticsPane, "workers": WorkersPane, "github": GitHubPane, "files": FilesPane, "tests": TestsPane, "shell": ShellPane, "help": HelpPane,
                    }
                    for tid, title in TABS:
                        with TabPane(title, id=tid):
                            yield panes[tid](self.state, plain=self.plain, id=f"pane-{tid}")
        yield Footer()

    def on_mount(self) -> None:
        self._branch_shown = None
        self._sync_tab_headers()
        self._update_branch()
        self._update_header()
        if self.start_tab == "git":
            self.call_after_refresh(self.pane("git").activate)
        self.watch_files()
        self.set_interval(1.0, self._tick)
        self.set_interval(15.0, self._slow_tick)
        self._slow_tick()
        sync_snapshot(self.root, actor="agent")
        self.set_timer(3.0, self.refresh_generated)
        prefs = ui_prefs()
        self.layout_mode = prefs.get("chat_layout") if prefs.get("chat_layout") in LAYOUTS else "split"
        try:
            self.chat_width = float(prefs.get("chat_width", 0.5) or 0.5)
        except (TypeError, ValueError):
            self.chat_width = 0.5
        self.apply_layout()
        self.chat_panel.show()
        session = self.app.sessions.get(str(self.root))
        resume = os.environ.pop("HIVEMIND_RESUME_SESSION", None)
        if resume and self.force_chat:
            self.call_after_refresh(lambda: self.start_chat(session_id=resume))
        elif session is None and (autostart_enabled() or self.force_chat):
            fresh = os.environ.pop("HIVEMIND_FRESH_CHAT", None) == "1"
            self.call_after_refresh(lambda: self.start_chat(fresh=fresh))
        elif session is not None and self.layout_mode != "dash":
            self.call_after_refresh(self.chat_panel.focus_terminal)
        else:
            self.call_after_refresh(self._focus_dashboard)

    @property
    def chat_panel(self) -> ChatPanel:
        return self.query_one("#chat-panel", ChatPanel)

    def effective_layout(self) -> str:
        mode = self.layout_mode
        if mode == "split" and 0 < self.size.width < NARROW_WIDTH:
            return "chat" if getattr(self, "_narrow_chat", False) else "dash"
        return mode

    def on_resize(self, event) -> None:
        try:
            self.apply_layout()
            self.query_one("#hdr-path").display = event.size.width >= 120
        except Exception:
            pass

    def apply_layout(self) -> None:
        chat = self.chat_panel
        main = self.query_one("#main")
        divider = self.query_one("#divider")
        mode = self.effective_layout()
        chat.display = mode != "dash"
        divider.display = mode == "split"
        main.display = mode != "chat"
        if mode == "split":
            chat.styles.width = f"{int(max(0.2, min(0.8, self.chat_width)) * 100)}%"
        elif mode == "chat":
            chat.styles.width = "1fr"

    def action_cycle_layout(self) -> None:
        self.layout_mode = LAYOUTS[(LAYOUTS.index(self.layout_mode) + 1) % len(LAYOUTS)]
        save_ui_prefs(chat_layout=self.layout_mode)
        self.apply_layout()
        names = {"split": "chat and dashboard side by side", "chat": "chat only", "dash": "dashboard only"}
        self.notify(f"Layout: {names[self.layout_mode]} (F8 to change)", timeout=2)
        if self.layout_mode == "chat":
            self.chat_panel.focus_terminal()
        elif self.layout_mode == "dash" and isinstance(self.app.focused, TerminalView):
            self._focus_dashboard()

    def _focus_dashboard(self) -> None:
        target = self._last_dash_focus
        if target is None or not target.is_attached or not target.display:
            target = self.query_one("#tabs").query("Tabs").first()
        target.focus()

    def action_toggle_chat_focus(self) -> None:
        if self.layout_mode == "split" and 0 < self.size.width < NARROW_WIDTH:
            self._narrow_chat = not getattr(self, "_narrow_chat", False)
            self.apply_layout()
            if self._narrow_chat:
                if not self.chat_panel.focus_terminal():
                    self.start_chat()
            else:
                self._focus_dashboard()
            return
        if isinstance(self.app.focused, TerminalView):
            if self.layout_mode == "chat":
                self.layout_mode = "split"
                self.apply_layout()
            self._focus_dashboard()
            return
        self._last_dash_focus = self.app.focused
        if self.layout_mode == "dash":
            self.layout_mode = "split"
            self.apply_layout()
        if not self.chat_panel.focus_terminal():
            self.start_chat()

    def on_divider_moved(self, event: Divider.Moved) -> None:
        body = self.query_one("#body")
        total = max(1, body.size.width)
        if event.reset:
            self.chat_width = 0.5
        else:
            self.chat_width = max(0.2, min(0.8, (event.screen_x - body.region.x) / total))
        self.apply_layout()
        if event.done:
            save_ui_prefs(chat_width=round(self.chat_width, 3))

    def start_chat(self, session_id: str | None = None, fresh: bool = False) -> None:
        from hivemind import launch

        old = self.app.sessions.get(str(self.root))
        if old is not None:
            old.stop()
        args = launch.claude_args(self.root, resume=not fresh, session_id=session_id)
        panel = self.chat_panel
        rows = max(10, panel.size.height - 1) if panel.size.height else 30
        cols = max(40, panel.size.width) if panel.size.width else 100
        session = ClaudeSession(self.root, args, rows=rows, cols=cols)
        self.app.sessions[str(self.root)] = session
        session.start()
        if self.layout_mode == "dash":
            self.layout_mode = "split"
            self.apply_layout()
        panel.show()
        self.call_after_refresh(panel.focus_terminal)
        if session.error:
            self.notify(session.error, severity="error", timeout=8)

    def on_chat_panel_request(self, event: ChatPanel.Request) -> None:
        action = event.action
        if action == "focus":
            self.action_toggle_chat_focus()
        elif action == "layout":
            self.action_cycle_layout()
        elif action == "start":
            self.start_chat()
        elif action == "restart":
            self.launch_manager()
        elif action == "new":
            self.new_chat()

    @property
    def active_tab(self) -> str:
        try:
            return self.query_one("#tabs", TabbedContent).active
        except Exception:
            return "team"

    def check_action(self, action: str, parameters: tuple) -> bool | None:
        for tab, names in TAB_ACTIONS.items():
            if action in names:
                if action == "graph":
                    return self.active_tab in ("team", "channels")
                return self.active_tab == tab
        return True

    def on_tabbed_content_tab_activated(self, event: TabbedContent.TabActivated) -> None:
        self.refresh_bindings()
        if event.tabbed_content.id == "tabs" and self.is_mounted:
            save_workspace_prefs(self.root, tab=self.active_tab)
            self._sync_tab_headers()
            if self.active_tab == "git":
                self.pane("git").activate()
            self.call_after_refresh(self._focus_after_tab_switch)
            stale = getattr(self, "_stale_panes", set())
            if self.active_tab in stale:
                stale.discard(self.active_tab)
                try:
                    self.pane(self.active_tab).refresh_data()
                except Exception as exc:
                    self.log.error(f"refresh {self.active_tab}: {exc}")

    def _focus_after_tab_switch(self) -> None:
        from textual.widgets import Input

        focused = self.app.focused
        if isinstance(focused, TerminalView):
            return
        tab = self.active_tab
        if tab == "git":
            self.pane("git").focus_list(force=isinstance(focused, TextArea))
            return
        if isinstance(focused, (TextArea, Input)):
            try:
                self.query_one("#tabs").query("Tabs").first().focus()
            except Exception:
                pass

    def save_prefs(self) -> None:
        save_ui_prefs(chat_layout=self.layout_mode, chat_width=round(self.chat_width, 3))
        save_workspace_prefs(self.root, tab=self.active_tab)

    def pane(self, tid: str):
        return self.query_one(f"#pane-{tid}")

    @work(exclusive=True, group="watch")
    async def watch_files(self) -> None:
        from watchfiles import awatch

        def keep(_change, path: str) -> bool:
            name = Path(path).name
            norm = path.replace("\\", "/")
            if name in ("ui-heartbeat", "runtime.json", "taskstate.json", "usage-today.json") or "/approvals/" in norm:
                return False
            return not (name.endswith((".tmp", "-journal", ".db", ".db-wal", ".db-shm")) or "/wt/" in norm or "/refs/" in norm)

        async for changes in awatch(self.state.paths.hm, debounce=60, step=20, watch_filter=keep, recursive=True):
            if not self.is_attached or not self.is_mounted:
                return
            changed = {p for _c, p in changes}
            try:
                self.apply_changes(changed)
            except Exception as exc:
                self.log.error(f"refresh failed: {exc}")

    def apply_changes(self, changed: set[str] | None) -> None:
        self.state.reload(changed)
        self._scan_changed(changed or set())
        self.refresh_panes(changed)

    def refresh_panes(self, changed: set[str] | None = None) -> None:
        joined = " ".join(str(c).replace("\\", "/") for c in (changed or [])) if changed else "*"
        everything = changed is None
        targets = ["team"]
        if everything or "/tasks/" in joined or "team.yaml" in joined:
            targets += ["board", "review"]
        if everything or "events.jsonl" in joined:
            targets += ["activity"]
        if everything or "/channels/" in joined or "team.yaml" in joined or "layout.yaml" in joined or "security" in joined:
            targets += ["channels"]
        if everything or "security.jsonl" in joined:
            targets += ["security"]
        if everything or "/workers/" in joined:
            targets += ["workers"]
        if everything or "events.jsonl" in joined or "routing.json" in joined:
            targets += ["analytics"]
        if not hasattr(self, "_stale_panes"):
            self._stale_panes: set[str] = set()
        try:
            active = self.active_tab
        except Exception:
            active = None
        for t in dict.fromkeys(targets):
            if not everything and t != active:
                self._stale_panes.add(t)
                continue
            try:
                self.pane(t).refresh_data()
            except Exception as exc:
                self.log.error(f"refresh {t}: {exc}")
        self._update_header()

    def _scan_changed(self, changed: set[str]) -> None:
        for p in changed:
            norm = p.replace("\\", "/")
            if not any(s in norm for s in SCANNED) or not norm.endswith(".md"):
                continue
            path = Path(p)
            try:
                mtime = path.stat().st_mtime
            except OSError:
                continue
            if (p, mtime) in self._scanned:
                continue
            self._scanned.add((p, mtime))
            findings = scan_text(read_text(path), check_signature="/channels/" in norm)
            if not findings:
                continue
            rel = path.relative_to(self.root).as_posix()
            logged = {(e.get("source"), e.get("detail")) for e in self.state.security}
            for f in findings:
                detail = f"{f.label}: {f.excerpt}"
                if (rel, detail) in logged or any(rel == s and detail == d for s, d in logged):
                    continue
                if any(str(s).endswith(rel.split(".hivemind/")[-1]) and d == detail for s, d in logged):
                    continue
                entry = {"ts": now_iso(), "kind": "injection", "agent": "scanner", "source": rel, "task": None, "detail": detail, "status": "open"}
                with open(self.state.paths.security_log, "a", encoding="utf-8") as fh:
                    fh.write(json.dumps(entry, ensure_ascii=False) + "\n")

    def _update_branch(self) -> None:
        from hivemind.gitclient import head_branch

        branch = head_branch(self.root)
        if branch == self._branch_shown:
            return
        self._branch_shown = branch
        t = Text(display_path(self.root), style="dim")
        if branch:
            t.append("   Branch: " if self.plain else "   ⎇ ", style="bold")
            t.append(branch, style="bold")
        self.query_one("#hdr-path", Static).update(t)

    def _tick(self) -> None:
        self._update_branch()
        if self.active_tab == "team":
            self.pane("team").refresh_data()
        self._update_header()

    @work(thread=True, exclusive=True, group="slow")
    def _slow_tick(self) -> None:
        from hivemind.memory import ClaudeMemClient
        from hivemind.transcripts import context_tokens

        status = dict(self.app.worker_status)
        if self.state.team.memory == "claude-mem":
            status["claude-mem"] = bool(ClaudeMemClient(timeout=0.5).health())
        tp = self.state.session.get("transcript_path")
        if tp and Path(tp).exists():
            status["context"] = context_tokens(Path(tp))
        self.app.worker_status = status

    def _update_header(self) -> None:
        items = self.state.needs_you()
        sec = len(self.state.open_security())
        n = len(items) + (1 if sec else 0)
        btn = self.query_one("#hdr-needs", Button)
        btn.label = f"! {n} need you" if n else "Nothing waiting"
        btn.variant = "warning" if n else "default"
        new = set(items) - self._known_needs
        if new and self.state.team.sound:
            self.app.chime()
        self._known_needs = set(items)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id or ""
        if bid == "hdr-menu":
            self.app.action_command_palette()
        elif bid == "tabs-more":
            self.show_more_tabs()
        elif bid == "hdr-lobby":
            self.action_lobby()
        elif bid == "hdr-switch":
            self.action_switch_workspace()
        elif bid == "hdr-needs":
            self.show_needs()
        elif bid == "hdr-launch":
            self.action_toggle_chat_focus()
        elif bid == "team-new":
            self.action_new_agent()
        elif bid == "team-edit":
            self.action_edit_agent()
        elif bid == "team-delete":
            self.action_delete_agent()
        elif bid == "team-pause":
            self.action_pause_agent()
        elif bid == "team-stop":
            self.action_stop_run()
        elif bid == "team-graph":
            self.action_tab("channels")
            self.pane("channels").toggle_graph(True)

    def show_needs(self) -> None:
        items = self.state.needs_you()
        sec = self.state.open_security()
        lines = [f"- {i}" for i in items]
        if sec:
            lines.append(f"- {len(sec)} open security item(s): see the Security tab")
        body = "\n".join(lines) or "Nothing is waiting for you."
        buttons = [("Review tab", "review"), ("Security tab", "security"), ("Board", "board")]
        self.app.push_screen(TextViewer("Waiting for you", body, buttons=buttons, on_button=lambda k: self.action_tab(k)))

    def action_back(self) -> None:
        previous = getattr(self, "_previous_tab", None)
        if self.active_tab == "help" or (previous and self.active_tab in ("chats", "analytics", "memory", "security", "workers", "github", "files", "tests", "shell")):
            self.action_tab(previous or "team")

    def _sync_tab_headers(self) -> None:
        tabs = self.query_one("#tabs", TabbedContent)
        active = tabs.active
        for tid in SECONDARY_TABS:
            try:
                if tid == active:
                    tabs.show_tab(tid)
                else:
                    tabs.hide_tab(tid)
            except Exception:
                pass

    def show_more_tabs(self) -> None:
        titles = dict(TABS)
        items = [(titles.get(tid, tid).strip(), tid) for tid in SECONDARY_TABS]
        try:
            region = self.query_one("#tabs-more").region
            x, y = region.x, region.y + 1
        except Exception:
            x, y = 10, 3

        def done(key: str | None) -> None:
            if key:
                self.action_tab(key)

        self.app.push_screen(ContextMenu(items, x, y), done)

    def action_tab(self, tab: str) -> None:
        current = self.active_tab
        if current != tab:
            self._previous_tab = current
        tabs = self.query_one("#tabs", TabbedContent)
        focused = self.app.focused
        if current != tab and focused is not None and not isinstance(focused, TerminalView):
            outer = {tid for tid, _ in TABS}
            owner = next((n for n in focused.ancestors if isinstance(n, TabPane) and n.id in outer), None)
            if owner is not None and owner.id != tab:
                tabs.query_one(Tabs).focus(scroll_visible=False)
        if tab in SECONDARY_TABS:
            try:
                tabs.show_tab(tab)
            except Exception:
                pass
        tabs.active = tab
        if tab == "git":
            git_pane = self.pane("git")
            git_pane.activate()
            self.call_after_refresh(git_pane.focus_list)

    def git_action(self, name: str) -> None:
        self.action_tab("git")
        pane = self.pane("git")

        def run() -> None:
            if pane.status is None:
                self.set_timer(0.3, run)
                return
            getattr(pane, name)()

        self.call_after_refresh(run)

    def action_lobby(self) -> None:
        self.app.show_lobby()

    def action_switch_workspace(self) -> None:
        def done(choice: str | None) -> None:
            if choice == "__lobby__":
                self.app.show_lobby()
            elif choice:
                self.app.open_workspace(Path(choice))

        self.app.push_screen(WorkspaceSwitcher(), done)

    def action_cursor_down(self) -> None:
        f = self.app.focused
        if f is not None and hasattr(f, "action_cursor_down"):
            f.action_cursor_down()
        else:
            self.focus_next()

    def action_cursor_up(self) -> None:
        f = self.app.focused
        if f is not None and hasattr(f, "action_cursor_up"):
            f.action_cursor_up()
        else:
            self.focus_previous()

    @work(thread=True, exclusive=True, group="regen")
    def refresh_generated(self) -> None:
        if self.state.team_errors or not (self.state.paths.hm / "team.yaml").exists():
            return
        try:
            res = generate(self.state.paths, self.state.team, force=False)
        except Exception as exc:
            self.log.error(f"refresh generated files: {exc}")
            return
        if res.modified:
            self.app.call_from_thread(self.notify, "Some agent files were edited by hand, so Hivemind did not update them to this version. "
                                      "Palette: Regenerate agent files.", timeout=6)

    def save_team_and_generate(self, team, message: str) -> None:
        save_team(self.state.paths, team)
        res = generate(self.state.paths, team, force=False)
        if res.modified:
            def confirm(ok: bool | None) -> None:
                if ok:
                    generate(self.state.paths, team, force=True)
                    self.notify("Agent files regenerated (hand edits overwritten).")
            self.app.push_screen(ConfirmDialog(
                "Overwrite hand-edited agent files?", "Overwrite",
                "These generated files were edited by hand: " + ", ".join(res.modified),
            ), confirm)
        self.state.reload()
        self.refresh_panes()
        running = any(s.running for s in self.state.agent_statuses() if s.id == "manager")
        warn = " Claude Code picks up agent changes within seconds; restart the claude pane if this was the first agent." if running else ""
        self.notify(message + warn, timeout=6)

    def action_new_agent(self) -> None:
        def done(agent) -> None:
            if agent is None:
                return
            team = self.state.team.model_copy(deep=True)
            team.agents.append(agent)
            self.save_team_and_generate(team, f"Created agent {agent.name}.")

        self.app.push_screen(AgentForm(self.state.team), done)

    def _selected_agent(self) -> str | None:
        if self.active_tab == "team":
            aid = self.pane("team").selected_agent()
            return aid if aid and aid != "manager" else None
        return None

    def _subagent_hint(self) -> None:
        self.notify("That is a running subagent, not a team agent. Right-click it and choose Stop this agent.", timeout=4)

    def action_edit_agent(self, aid: str | None = None) -> None:
        aid = aid or self._selected_agent()
        if aid and aid.startswith("sub:"):
            self._subagent_hint()
            return
        agent = self.state.team.get(aid) if aid else None
        if not agent:
            self.notify("Select an agent first.", timeout=2)
            return

        def done(new) -> None:
            if new is None:
                return
            team = self.state.team.model_copy(deep=True)
            team.agents = [new if a.id == agent.id else a for a in team.agents]
            self.save_team_and_generate(team, f"Saved {new.name}.")

        self.app.push_screen(AgentForm(self.state.team, agent), done)

    def action_delete_agent(self, aid: str | None = None) -> None:
        aid = aid or self._selected_agent()
        if aid and aid.startswith("sub:"):
            self._subagent_hint()
            return
        agent = self.state.team.get(aid) if aid else None
        if not agent:
            self.notify("Select an agent first.", timeout=2)
            return

        def done(ok: bool | None) -> None:
            if not ok:
                return
            team = self.state.team.model_copy(deep=True)
            team.agents = [a for a in team.agents if a.id != agent.id]
            for a in team.agents:
                a.talks_to = [t for t in a.talks_to if t != agent.id]
            self.save_team_and_generate(team, f"Deleted {agent.name} and removed it from others' talk lists.")

        self.app.push_screen(ConfirmDialog(f"Delete agent {agent.name} ({agent.id})?", "Delete", "Its generated files are removed and other agents stop talking to it."), done)

    def action_pause_agent(self, aid: str | None = None) -> None:
        aid = aid or self._selected_agent()
        if aid and aid.startswith("sub:"):
            self._subagent_hint()
            return
        if not aid:
            self.notify("Select an agent first.", timeout=2)
            return
        agents = self.state.control.get("agents")
        entry = agents.get(aid) if isinstance(agents, dict) else None
        cur = bool(entry.get("paused")) if isinstance(entry, dict) else False
        self._act(actions.set_agent_paused, aid, not cur)

    def _act(self, fn, *args):
        try:
            res = fn(self.root, *args)
        except ActionError as exc:
            self.notify(str(exc), severity="error")
            return None
        if res.message:
            self.notify(res.message, severity="information" if res.ok else "warning", timeout=6)
        self.state.reload()
        self.refresh_panes()
        return res

    def action_stop_run(self) -> None:
        def done(ok: bool | None) -> None:
            if ok:
                self._act(actions.stop_run)

        self.app.push_screen(ConfirmDialog("Stop the manager's current run?", "Stop run", "Blocks every further tool call in this run through the PreToolUse hook."), done)

    def toggle_workspace_pause(self) -> None:
        self._act(actions.set_workspace_paused, not self.state.control.get("paused", False))

    def action_graph(self) -> None:
        if self.active_tab != "channels":
            self.action_tab("channels")
            self.pane("channels").toggle_graph(True)
        else:
            self.pane("channels").toggle_graph()

    def action_filter(self) -> None:
        self.query_one("#board-filter").focus()

    def action_move_card(self) -> None:
        if isinstance(self.app.focused, TaskCard):
            self._move_pending = True
            self.notify("Move to column: 1 Backlog, 2 In progress, 3 In review, 4 Needs approval, 5 Done", timeout=4)
            return
        tid = self.pane("board").current_task()
        if tid is None:
            self.notify("Click a card first, then Move.", timeout=2)
            return
        items = [(f"Move to {title}", title) for title, _ in BOARD_COLUMNS]
        try:
            region = self.query_one("#board-move").region
            x, y = region.x, region.y + region.height
        except Exception:
            x, y = 10, 5

        def done(column: str | None) -> None:
            if column:
                self.move_task(tid, column)

        self.app.push_screen(ContextMenu(items, x, y), done)

    def on_key(self, event: events.Key) -> None:
        if self._move_pending:
            self._move_pending = False
            if event.key in "12345" and len(event.key) == 1 and isinstance(self.app.focused, TaskCard):
                event.stop()
                event.prevent_default()
                title = BOARD_COLUMNS[int(event.key) - 1][0]
                self.move_task(self.app.focused.task_obj.id, title)

    def action_open_focused(self) -> None:
        tid = self.pane("board").current_task()
        if tid is not None:
            self.open_task(tid)
        else:
            self.notify("Click a card first, then Open.", timeout=2)

    def finish_drag(self, sx: int, sy: int) -> None:
        tid, self.drag_task = self.drag_task, None
        if tid is None:
            return
        try:
            widget, _ = self.app.get_widget_at(sx, sy)
        except Exception:
            return
        from hivemind.tui.panes import BoardColumn

        node = widget
        while node is not None and not isinstance(node, BoardColumn):
            node = node.parent
        if node is None:
            return
        task = self.state.task(tid)
        if task and COLUMN_STATUS.get(node.col_title) != task.status and task.status not in dict(BOARD_COLUMNS)[node.col_title]:
            self.move_task(tid, node.col_title)

    def move_task(self, tid: int, column: str) -> None:
        status = COLUMN_STATUS[column]
        try:
            if load_task(self.state.paths, tid) is None:
                return
        except ValueError as e:
            self.notify(str(e), severity="error")
            return

        def apply(ok: bool | None = True) -> None:
            if ok:
                self._act(actions.move_task, tid, status)

        if status in ("done", "needs_approval"):
            self.app.push_screen(ConfirmDialog(f"Move task {tid} to {column}?", f"Move to {column}", danger=False), apply)
        else:
            apply()

    def action_filter_agent(self) -> None:
        self.pane("activity").cycle_filter()

    def action_pause_feed(self) -> None:
        self.pane("activity").toggle_pause()

    def _review(self) -> ReviewPane:
        return self.pane("review")

    def action_next_file(self) -> None:
        self._review().step_file(1)

    def action_prev_file(self) -> None:
        self._review().step_file(-1)

    def action_approve(self) -> None:
        rp = self._review()
        task = self.state.task(rp.current)
        if task is None:
            return
        if rp.kind == "plan":
            def ok_plan(ok: bool | None) -> None:
                if ok:
                    self._act(actions.approve_plan, task.id)
            self.app.push_screen(ConfirmDialog(f"Approve the plan for task {task.id}?", "Approve plan", danger=False), ok_plan)
            return
        if task.verdict != "PASS":
            self.notify("Approve needs a PASS review. Use Override (Shift+A) to approve anyway after a confirm.", severity="warning")
            return
        self._confirm_merge(task, override=False)

    def action_approve_override(self) -> None:
        rp = self._review()
        task = self.state.task(rp.current)
        if task is None or rp.kind == "plan":
            return
        self._confirm_merge(task, override=True)

    def _confirm_merge(self, task, override: bool) -> None:
        base = self.state.team.base_branch or gitops.base_branch(self.root)
        branch = task.branch

        def go(ok: bool | None) -> None:
            if not ok:
                return
            self.do_merge(task.id, branch, base, override)

        detail = "The review verdict is not PASS. You are overriding it." if override else ""
        if not branch:
            def finish(ok: bool | None) -> None:
                if ok:
                    self._mark_done(task.id, "Approved by user (no branch to merge).")
            self.app.push_screen(ConfirmDialog(f"Approve task {task.id} (no branch)?", "Approve", danger=False), finish)
            return
        self.app.push_screen(ConfirmDialog(f"Merge {branch} into {base}?", f"Merge into {base}", detail), go)

    @work(thread=True, exclusive=True, group="merge")
    def do_merge(self, tid: int, branch: str, base: str, override: bool) -> None:
        try:
            task = load_task(self.state.paths, tid)
        except ValueError as e:
            self.app.call_from_thread(self.notify, str(e), severity="error")
            return
        res = gitops.merge_task(self.root, branch, base, task.verdict if task else "", override=override)
        self.app.call_from_thread(self._after_merge, tid, res, branch, base)

    def _after_merge(self, tid: int, res, branch: str, base: str) -> None:
        if res.ok:
            gitops.remove_worktree(self.root, tid)
            self._mark_done(tid, f"Approved and merged {branch} into {base}.")
            self.notify(res.message)
        else:
            extra = ("\nConflicting files:\n" + "\n".join(res.conflicts)) if res.conflicts else ""
            self.app.push_screen(TextViewer("Merge refused", res.message + extra, markdown=False))

    def _mark_done(self, tid: int, note: str) -> None:
        self._act(actions.mark_done, tid, note)

    def action_request_changes(self) -> None:
        rp = self._review()
        task = self.state.task(rp.current)
        if task is None:
            return

        def done(text: str | None) -> None:
            if text:
                self._act(actions.request_changes, task.id, text, "plan" if rp.kind == "plan" else "code")

        self.app.push_screen(TextPrompt(f"Request changes for task {task.id}", save_label="Send (Ctrl+S)"), done)

    def open_task(self, tid: int) -> None:
        t = self.state.task(tid)
        if t is None:
            self.notify(f"No task {tid}.")
            return
        text = read_text(Path(t.path))
        buttons = [("View plan", "plan"), ("Replay", "replay"), ("Copy branch name", "copy"), (f"Open in {editor_label()}", "editor")]

        def on_button(key: str) -> None:
            if key == "plan":
                self.open_plan(tid)
            elif key == "editor":
                self.app.open_in_editor(Path(t.path), root=self.root)
            elif key == "replay":
                self.open_replay(tid)
            elif key == "copy":
                self.app.copy_to_clipboard(t.branch or "")
                self.notify(f"Copied {t.branch or '(no branch)'}")

        self.app.push_screen(TextViewer(f"Task {tid}: {t.title}", self._link_ids(text), buttons=buttons, on_button=on_button))

    @staticmethod
    def _link_ids(text: str) -> str:
        import re

        return re.sub(r"(?<![\w`])(m-[0-9a-f]{6})\b", r"`\1`", text)

    def open_plan(self, tid: int) -> None:
        t = self.state.task(tid)
        if t is None:
            return
        plan = self.state.paths.plans / f"{Path(t.path).stem}.md"
        body = read_text(plan) if plan.exists() else "_No plan file yet._"
        buttons = [(f"Open in {editor_label()}", "editor")] if plan.exists() else []
        self.app.push_screen(TextViewer(f"Plan for task {tid}", self._link_ids(body), buttons=buttons,
                                        on_button=lambda key: self.app.open_in_editor(plan, root=self.root)))

    def open_replay(self, tid: int) -> None:
        self.app.push_screen(ReplayScreen(self.state, tid))

    def live_status(self, aid: str):
        return next((s for s in self.state.live_agents() if s.id == aid), None) or next((s for s in self.state.agent_statuses() if s.id == aid), None)

    def agent_details(self, aid: str) -> None:
        st = self.live_status(aid)
        agent = self.state.team.get(aid) or (self.state.team.get(st.agent_type.removesuffix("-chat").removesuffix("-deep")) if st and st.agent_type else None)
        if aid == "manager":
            from hivemind.launch import manager_model

            body = (f"The manager is the main Claude Code session ({manager_model(self.root).capitalize()}, high effort). "
                    "Its rules live in CLAUDE.local.md under 'Hivemind manager'.")
        elif aid.startswith("sub:") and st:
            kind = st.agent_type or "subagent"
            body = (f"**{st.name}** is a subagent Claude Code started (`{kind}`)"
                    + (f" for: {st.description}" if st.description else "") + ".\n\n"
                    "Hivemind lists it in the Team tab while it works and removes it when it finishes. "
                    "Its title comes from the job Claude gave it.")
            if st.worker:
                body += f"\n\nIt is a temporary worker on {st.model}; its log stays in the Workers tab."
        elif agent:
            files = ", ".join(f"`.claude/agents/{agent.variant(t)}.md`" for t in agent.tiers)
            body = (
                f"**{agent.name}** (`{agent.id}`), role {agent.role}\n\n**Purpose:** {agent.purpose}\n\n**Persona:** {agent.persona or '-'}\n\n"
                f"**Tiers:** {', '.join(agent.tiers)}  \n**Tools:** {', '.join(agent.tools)}  \n**Folders:** {', '.join(agent.paths)}  \n"
                f"**Talks to:** {', '.join(agent.talks_to)}  \n**Files:** {files}"
            )
        else:
            body = aid
        if st:
            body += f"\n\n**Status:** {st.status}  \n**Task:** {st.task or '-'}  \n**Last 5 actions:**\n" + "\n".join(f"- {r}" for r in st.recent) if st.recent else f"\n\n**Status:** {st.status}"
        buttons = [("Stop this agent", "kill"), ("Open task", "task")] if aid.startswith("sub:") and not agent else [] if aid == "manager" else [("Edit", "edit"), ("Pause/resume", "pause"), ("Open task", "task")]

        def on_button(key: str) -> None:
            if key == "kill":
                self.stop_subagent(aid)
            elif key == "edit":
                self.action_edit_agent(aid)
            elif key == "pause":
                self.action_pause_agent(aid)
            elif key == "task" and st and st.task:
                self.open_task(st.task)

        self.app.push_screen(TextViewer(st.name if st else f"Agent {aid}", body, buttons=buttons, on_button=on_button))

    def stop_subagent(self, aid: str) -> None:
        st = self.live_status(aid)
        agent_id = aid.removeprefix("sub:")
        if not aid.startswith("sub:") or st is None or st.status in ("done", "stopped"):
            self.notify("That agent is not running.", timeout=2)
            return
        if not re.match(r"^[\w-]{4,64}$", agent_id):
            self.notify("Hivemind cannot address this agent; use Stop the whole run.", severity="warning", timeout=4)
            return
        self._act(actions.stop_subagent, aid, st.name)

    def agent_menu(self, aid: str, x: int, y: int) -> None:
        if aid == "manager":
            items = [("Details", "details"), ("Open chat", "chat"), ("Stop current run", "stop")]
        elif aid.startswith("sub:"):
            items = [("Details", "details"), ("View current task", "task"), ("Stop this agent", "kill"), ("Stop the whole run", "stop")]
        else:
            items = [("Details", "details"), ("Edit agent", "edit"), ("Pause / resume", "pause"), ("Open channel with manager", "channel"),
                     ("View current task", "task"), ("Delete agent", "delete")]

        def done(key: str | None) -> None:
            st = self.live_status(aid)
            if key == "details":
                self.agent_details(aid)
            elif key == "edit":
                self.action_edit_agent(aid)
            elif key == "pause":
                self.action_pause_agent(aid)
            elif key == "delete":
                self.action_delete_agent(aid)
            elif key == "chat":
                self.action_toggle_chat_focus()
            elif key == "stop":
                self.action_stop_run()
            elif key == "kill":
                self.stop_subagent(aid)
            elif key == "task":
                if st and st.task:
                    self.open_task(st.task)
            elif key == "channel":
                self.action_tab("channels")
                self.pane("channels").show("--".join(sorted((aid, "manager"))))

        self.app.push_screen(ContextMenu(items, x, y), done)

    def task_menu(self, tid: int, x: int, y: int) -> None:
        t = self.state.task(tid)
        items = [("Open task", "open"), (f"Open task file in {editor_label()}", "editor"), ("View plan", "plan"), ("Replay", "replay"), ("Copy branch name", "copy")]
        items += [(f"Move to {title}", f"move:{title}") for title, _ in BOARD_COLUMNS]

        def done(key: str | None) -> None:
            if not key:
                return
            if key == "open":
                self.open_task(tid)
            elif key == "editor" and t:
                self.app.open_in_editor(Path(t.path), root=self.root)
            elif key == "plan":
                self.open_plan(tid)
            elif key == "replay":
                self.open_replay(tid)
            elif key == "copy" and t:
                self.app.copy_to_clipboard(t.branch or "")
                self.notify(f"Copied {t.branch or '(no branch)'}")
            elif key.startswith("move:"):
                self.move_task(tid, key[5:])

        self.app.push_screen(ContextMenu(items, x, y), done)

    def resolve_security(self, index: int, status: str, confirm: bool = True) -> None:
        entries = list(self.state.security)
        if not 0 <= index < len(entries):
            return
        e = entries[index]

        def apply(ok: bool | None = True) -> None:
            if ok:
                self._act(actions.resolve_security, str(e.get("id") or index), status)

        if status == "quarantined" and confirm:
            self.app.push_screen(ConfirmDialog(f"Quarantine {e.get('source')}?", "Quarantine", "Moves the file to .hivemind/quarantine/ and resumes delegation for its task."), apply)
        else:
            apply()

    def launch_manager(self, session_id: str | None = None, fresh: bool = False) -> None:
        session = self.app.sessions.get(str(self.root))
        if session is None or not session.alive:
            self.start_chat(session_id=session_id, fresh=fresh)
            return
        if fresh:
            what = "start a fresh chat"
        elif session_id:
            what = f"resume chat {session_id[:8]}"
        else:
            what = "restart claude and resume the last chat"

        def done(ok: bool | None) -> None:
            if ok:
                self.start_chat(session_id=session_id, fresh=fresh)

        self.app.push_screen(ConfirmDialog(
            "End the running manager chat?", "End and continue",
            f"The current claude process is closed, then Hivemind will {what}. The conversation stays on disk and can be resumed from the Chats tab.",
        ), done)

    def new_chat(self) -> None:
        def done(ok: bool | None) -> None:
            if ok:
                self.start_chat(fresh=True)

        self.app.push_screen(ConfirmDialog(
            "Start a new manager chat?", "New chat",
            "First ask the current manager to update .hivemind/memory/handoff.md so the new chat starts from a complete record. "
            "The old chat can be resumed from the Chats tab.", danger=False,
        ), done)
