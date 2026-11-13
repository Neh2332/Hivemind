from __future__ import annotations

import os
import time
from collections.abc import Iterable
from pathlib import Path

from textual.app import App, SystemCommand
from textual.binding import Binding
from textual.screen import Screen
from textual.theme import Theme

THEMES = [
    Theme(
        name="hivemind-dark", primary="#e5b84a", secondary="#61afef", accent="#c678dd", warning="#e5c07b",
        error="#ef6b73", success="#98c379", foreground="#e6e6e6", background="#15161c", surface="#1d1f27", panel="#2a2d3a", dark=True,
    ),
    Theme(
        name="hivemind-light", primary="#8a5a00", secondary="#1f5fa8", accent="#7a3e9d", warning="#8a5a00",
        error="#b3261e", success="#2e7d32", foreground="#1b1b1b", background="#f7f5ef", surface="#ffffff", panel="#e8e4d8", dark=False,
    ),
    Theme(
        name="high-contrast", primary="#ffff00", secondary="#00ffff", accent="#ff00ff", warning="#ffff00",
        error="#ff5555", success="#00ff00", foreground="#ffffff", background="#000000", surface="#000000", panel="#1a1a1a", dark=True,
        variables={"text-muted": "#e0e0e0", "border": "#ffffff", "border-blurred": "#a0a0a0", "block-cursor-background": "#ffff00",
                   "block-cursor-foreground": "#000000", "footer-key-foreground": "#ffff00", "input-selection-background": "#ffff00 50%"},
    ),
    Theme(
        name="monochrome", primary="#ffffff", secondary="#c8c8c8", accent="#e0e0e0", warning="#ffffff",
        error="#ffffff", success="#ffffff", foreground="#ffffff", background="#000000", surface="#101010", panel="#202020", dark=True,
        variables={"text-muted": "#d0d0d0", "block-cursor-background": "#ffffff", "block-cursor-foreground": "#000000"},
    ),
]

CSS = """
Screen { background: $background; }
#header { height: 3; padding: 0 1; background: $panel; }
#header Button { min-width: 5; margin-right: 1; }
#hdr-title { width: auto; content-align: left middle; height: 3; }
#hdr-path { width: 1fr; content-align: left middle; height: 3; }
.toolbar { height: auto; padding: 0 0 0 0; overflow-x: auto; scrollbar-size-horizontal: 1; }
.toolbar Button { margin-right: 1; min-width: 8; }
.toolbar Input { width: 1fr; }
.toolbar Select { width: 30; }
.toolbar .hint { width: 1fr; padding: 1 1; }
.info { height: auto; padding: 0 1; color: $text-muted; }
.section { text-style: bold; padding: 1 0 0 0; }
TabPane { padding: 0 1; }
DataTable { height: 1fr; }
#board-cols { height: 1fr; }
#chan-body { height: 1fr; }
#chan-list { width: 36; height: 1fr; }
#chan-messages { width: 1fr; height: 1fr; border-left: solid $panel; padding: 0 1; }
#graph-box { height: 1fr; }
#edge-list { height: 1fr; }
#rev-body { height: 1fr; }
#rev-left { width: 44; height: 1fr; }
#rev-list { height: 1fr; }
#rev-files { height: 1fr; }
#rev-right { width: 1fr; height: 1fr; border-left: solid $panel; padding: 0 1; }
#mem-body { height: 1fr; }
#mem-table { width: 3fr; }
#mem-detail-box { width: 2fr; border-left: solid $panel; padding: 0 1; }
#activity-log { height: 1fr; }
Footer { background: $panel; }
#body { height: 1fr; }
#main { width: 1fr; height: 1fr; }
#chat-panel { width: 50%; }
.-plain Button { border: none; height: 1; }
.-plain #header { height: 1; }
.-plain #hdr-title, .-plain #hdr-path { height: 1; }
.-plain TaskCard, .-plain WorkspaceCard, .-plain BoardColumn { border: none; }
.-plain TaskCard:focus, .-plain WorkspaceCard:focus { text-style: reverse; }
.-plain TaskCard.-selected { text-style: underline; }
"""


class HivemindApp(App):
    TITLE = "Hivemind"
    CSS = CSS
    BINDINGS = [
        Binding("q", "quit", "Quit"),
        Binding("ctrl+p", "command_palette", "Palette", show=False),
        Binding("ctrl+q", "quit", "Quit", show=False, priority=True),
    ]

    def __init__(self, root: Path | None = None, plain: bool = False, theme: str | None = None, start_tab: str | None = None, lobby: bool = False, start_chat: bool = False, reopen_last: bool = False) -> None:
        super().__init__()
        self.reopen_last = reopen_last
        self.start_chat = start_chat
        self.root = root
        self.plain = plain
        self.start_tab = start_tab
        self.start_lobby = lobby or root is None
        self.worker_status: dict = {}
        self.sessions: dict = {}
        self._decision_active = None
        self._decision_queue: list = []
        self._decision_seen: set = set()
        self._beats: dict[str, float] = {}
        self.requested_theme = theme
        if plain:
            os.environ["HIVEMIND_PLAIN"] = "1"

    def on_mount(self) -> None:
        for t in THEMES:
            self.register_theme(t)
        from hivemind.registry import ensure_global, load_defaults
        from hivemind.tui.chat import ui_prefs

        ensure_global()
        prefs = ui_prefs()
        theme = self.requested_theme or prefs.get("theme") or load_defaults().theme or "hivemind-dark"
        if os.environ.get("NO_COLOR"):
            theme = "monochrome"
        try:
            self.theme = theme
        except Exception:
            self.theme = "hivemind-dark"
        if self.plain:
            self.add_class("-plain")
        self.theme_changed_signal.subscribe(self, self._theme_changed)
        self.set_interval(0.5, self._decision_tick)
        last = self._last_workspace() if self.start_lobby and self.reopen_last else None
        if last is not None:
            self.root = last
            self.open_workspace(last)
        elif self.start_lobby:
            self.show_lobby()
        else:
            self.open_workspace(self.root, start_chat=self.start_chat)
        if prefs.get("splash", True) is not False and os.environ.get("HIVEMIND_NO_SPLASH") != "1":
            from hivemind.tui.about import SplashScreen

            self.call_after_refresh(self.push_screen, SplashScreen())

    def toggle_splash(self) -> None:
        from hivemind.tui.chat import save_ui_prefs, ui_prefs

        on = ui_prefs().get("splash", True) is not False
        save_ui_prefs(splash=not on)
        self.notify("The logo will show when Hivemind starts." if not on else "Hivemind will start without the logo.", timeout=3)

    def _theme_changed(self, theme) -> None:
        from hivemind.tui.chat import save_ui_prefs

        if not os.environ.get("NO_COLOR"):
            save_ui_prefs(theme=theme.name)

    def _last_workspace(self) -> Path | None:
        from hivemind.tui.chat import ui_prefs

        prefs = ui_prefs()
        if not prefs.get("reopen_last", True):
            return None
        last = prefs.get("last_workspace")
        if not last:
            return None
        from hivemind.registry import find_entry

        p = Path(last)
        if not (p / ".hivemind" / "team.yaml").exists():
            return None
        entry = find_entry(p)
        return p if entry is not None and not entry.archived else None

    def toggle_reopen_last(self) -> None:
        from hivemind.tui.chat import save_ui_prefs, ui_prefs

        value = not ui_prefs().get("reopen_last", True)
        save_ui_prefs(reopen_last=value)
        self.notify("Hivemind will reopen your last workspace on start." if value else "Hivemind will start in the Lobby.", timeout=3)

    def save_session_prefs(self) -> None:
        from hivemind.tui.chat import save_ui_prefs

        ds = self._dashboard()
        if ds is not None:
            try:
                ds.save_prefs()
            except Exception:
                pass
        if not os.environ.get("NO_COLOR"):
            save_ui_prefs(theme=self.theme)

    def show_about(self) -> None:
        from hivemind.tui.about import AboutScreen

        self.push_screen(AboutScreen())

    def show_lobby(self) -> None:
        from hivemind.tui.lobby import LobbyScreen

        self._replace(LobbyScreen())
        self.sub_title = "Lobby"

    def open_workspace(self, root: Path, start_chat: bool = False) -> None:
        from hivemind.tui.chat import save_ui_prefs
        from hivemind.tui.dashboard import DashboardScreen

        self.root = root
        save_ui_prefs(last_workspace=str(Path(root).resolve()))
        self._replace(DashboardScreen(root, plain=self.plain, start_tab=self.start_tab, start_chat=start_chat))
        self.start_tab = None
        self.sub_title = str(root)

    def open_in_editor(self, target: Path, line: int | None = None, root: Path | None = None) -> None:
        from hivemind import editor
        from hivemind.paths import find_workspace_root

        target = Path(target)
        if not target.exists():
            self.notify(f"{target} does not exist.", severity="warning", timeout=3)
            return
        if root is None:
            root = find_workspace_root(target if target.is_dir() else target.parent)
        try:
            used = editor.open_path(target, line, root)
        except OSError as e:
            self.notify(f"Could not open {target.name}: {e}", severity="error", timeout=5)
            return
        self.notify(f"Opened {target.name or target} in {used}.", timeout=3)

    def set_editor(self, choice: str) -> None:
        from hivemind import editor
        from hivemind.tui.chat import save_ui_prefs

        save_ui_prefs(editor=choice)
        found = editor.find(choice)
        if choice != "system" and found is None:
            self.notify(f"{choice} is not on PATH; files will open in the default app until it is.", severity="warning", timeout=5)
        else:
            self.notify(f"Files open in {editor.label(choice)}.", timeout=3)

    def open_here(self) -> None:
        from hivemind.paths import find_workspace_root

        root = find_workspace_root(Path.cwd())
        if root:
            self.open_workspace(root)
            return
        from hivemind.tui.widgets import ConfirmDialog

        def done(ok: bool | None) -> None:
            if ok:
                from hivemind.init import init_workspace

                report = init_workspace(Path.cwd())
                self.notify(f"Initialized {report.root}. " + " ".join(report.warnings), timeout=8)
                self.open_workspace(report.root)

        self.push_screen(ConfirmDialog(f"Make {Path.cwd()} a Hivemind workspace?", "Initialize", "Creates .hivemind/, .claude/agents/, hooks in .claude/settings.local.json and a manager section in CLAUDE.local.md. Git never sees these files. Safe to re-run.", danger=False), done)

    def _replace(self, screen: Screen) -> None:
        while len(self.screen_stack) > 1:
            self.pop_screen()
        self.push_screen(screen)

    def _dashboard(self):
        from hivemind.tui.dashboard import DashboardScreen

        for screen in reversed(self.screen_stack):
            if isinstance(screen, DashboardScreen):
                return screen
        return None

    def approval_roots(self) -> list[Path]:
        roots: dict[str, Path] = {}
        ds = self._dashboard()
        if ds is not None:
            roots[str(ds.root)] = ds.root
        for key, s in self.sessions.items():
            if s.alive:
                roots[key] = Path(key)
        return list(roots.values())

    def _workspace_name(self, root: Path) -> str:
        from hivemind.registry import find_entry

        entry = find_entry(root)
        return entry.name if entry else root.name

    def _decision_tick(self) -> None:
        from hivemind import approvals

        for root in self.approval_roots():
            hm = root / ".hivemind"
            if not hm.is_dir():
                continue
            now = time.monotonic()
            if now - self._beats.get(str(root), 0.0) >= 2.0:
                self._beats[str(root)] = now
                approvals.touch_heartbeat(hm)
            for entry in approvals.pending(hm):
                key = ("approval", str(root), entry.get("id"))
                if key not in self._decision_seen:
                    self._decision_seen.add(key)
                    self._decision_queue.append((key, root, entry))
        ds = self._dashboard()
        if ds is not None:
            for entry in ds.state.security:
                if entry.get("kind") != "injection" or entry.get("status") != "open":
                    continue
                key = ("injection", str(ds.root), entry.get("ts"), entry.get("source"), entry.get("detail"))
                if key not in self._decision_seen:
                    self._decision_seen.add(key)
                    self._decision_queue.append((key, ds.root, entry))
        active = self._decision_active
        if active is not None:
            key, root, screen = active
            if key[0] == "approval" and not (approvals.queue_dir(root / ".hivemind") / "pending" / f"{key[2]}.json").exists():
                self._decision_active = None
                if screen.is_attached:
                    screen.dismiss(None)
                self.notify("An approval request timed out and went back to Claude's own prompt.", timeout=5)
            return
        while self._decision_queue:
            key, root, entry = self._decision_queue.pop(0)
            if key[0] == "approval":
                if not (approvals.queue_dir(root / ".hivemind") / "pending" / f"{key[2]}.json").exists():
                    continue
                self._show_approval(key, root, entry)
                return
            self._show_injection(key, root, entry)
            return

    def _show_approval(self, key, root: Path, entry: dict) -> None:
        from hivemind import approvals
        from hivemind.tui.approval import approval_dialog

        dialog = approval_dialog(entry, self._workspace_name(root))

        def done(choice: str | None) -> None:
            self._decision_active = None
            if choice is None:
                return
            decision = "approve" if choice in ("approve", "always") else "reject"
            try:
                approvals.decide(root / ".hivemind", str(entry.get("id", "")), decision, always=choice == "always", entry=entry)
            except ValueError as e:
                self.notify(f"Ignored a malformed approval request: {e}", severity="error", timeout=6)
                return
            self.notify("Approved." if decision == "approve" else "Rejected. Claude was told not to retry.", timeout=3)

        self._decision_active = (key, root, dialog)
        self.push_screen(dialog, done)

    def _show_injection(self, key, root: Path, entry: dict) -> None:
        from hivemind.tui.approval import injection_dialog

        dialog = injection_dialog(entry, self._workspace_name(root))

        def done(choice: str | None) -> None:
            self._decision_active = None
            ds = self._dashboard()
            if ds is None or choice not in ("allow", "block"):
                return
            try:
                index = ds.state.security.index(entry)
            except ValueError:
                return
            ds.resolve_security(index, "dismissed" if choice == "allow" else "quarantined", confirm=False)

        self._decision_active = (key, root, dialog)
        self.push_screen(dialog, done)

    def decide_approval(self, root: Path, rid: str, decision: str) -> None:
        from hivemind import approvals

        try:
            approvals.decide(root / ".hivemind", rid, decision)
        except ValueError:
            return
        active = self._decision_active
        if active is not None and active[0][0] == "approval" and active[0][2] == rid:
            self._decision_active = None
            if active[2].is_attached:
                active[2].dismiss(None)

    def running_sessions(self) -> list:
        return [s for s in self.sessions.values() if s.alive]

    async def action_quit(self) -> None:
        self.save_session_prefs()
        running = self.running_sessions()
        if not running:
            self.stop_sessions()
            self.exit()
            return
        from hivemind.tui.widgets import ConfirmDialog

        def done(ok: bool | None) -> None:
            if ok:
                self.stop_sessions()
                self.exit()

        n = len(running)
        plural = "s" if n != 1 else ""
        self.push_screen(ConfirmDialog(
            "Quit Hivemind?", "Quit",
            f"This closes {n} running manager chat{plural}. Conversations stay on disk; reopening resumes them.",
        ), done)

    def stop_sessions(self) -> None:
        for s in self.sessions.values():
            s.stop()
        for shells in getattr(self, "shells", {}).values():
            for s in shells:
                s.stop()

    def on_unmount(self) -> None:
        self.save_session_prefs()
        self.stop_sessions()

    def chime(self) -> None:
        if os.environ.get("HIVEMIND_NO_SOUND") == "1":
            return

        def beep() -> None:
            try:
                import winsound

                winsound.MessageBeep()
            except Exception:
                pass

        import threading

        threading.Thread(target=beep, daemon=True).start()

    def get_system_commands(self, screen: Screen) -> Iterable[SystemCommand]:
        yield from super().get_system_commands(screen)
        from hivemind.tui.dashboard import TABS, DashboardScreen
        from hivemind.tui.lobby import LobbyScreen

        yield SystemCommand("Lobby", "Go to the Lobby (all workspaces)", self.show_lobby)
        yield SystemCommand("About Hivemind", "Show the logo and version", self.show_about)
        yield SystemCommand("Open this folder", "Open or initialize the workspace in the current folder", self.open_here)
        yield SystemCommand("Settings: reopen last workspace", "Turn on or off opening your last workspace when Hivemind starts", self.toggle_reopen_last)
        yield SystemCommand("Settings: show the logo at start", "Turn the start-up logo on or off", self.toggle_splash)
        from hivemind import editor

        for choice, text in [("auto", "Zed if installed, then VS Code, then Cursor"), ("zed", "Zed"), ("code", "VS Code"),
                             ("cursor", "Cursor"), ("system", "the system's default app")]:
            yield SystemCommand(f"Editor: {choice}", f"Open files and folders in {text}", lambda c=choice: self.set_editor(c))
        if isinstance(screen, DashboardScreen):
            yield SystemCommand(f"Open workspace in {editor.label()}", "Open this workspace folder in your editor", lambda: self.open_in_editor(screen.root, root=screen.root))
        for t in THEMES:
            yield SystemCommand(f"Theme: {t.name}", f"Switch to the {t.name} theme", lambda n=t.name: setattr(self, "theme", n))
        if isinstance(screen, LobbyScreen):
            yield SystemCommand("New workspace", "Create a workspace with the wizard", screen.action_new_workspace)
            yield SystemCommand("Refresh workspaces", "Reload every workspace card (r)", screen.action_refresh)
            yield SystemCommand("GitHub: clone a repo into a new workspace", "Pick one of your repositories (runs your gh)", screen.clone_from_github)
            yield SystemCommand("Show or hide archived workspaces", "Toggle archived workspaces (a)", screen.action_toggle_archived)
        if isinstance(screen, DashboardScreen):
            for tid, title in TABS:
                yield SystemCommand(f"Go to {title.split(' ', 1)[-1]}", f"Show the {title} tab", lambda t=tid: screen.action_tab(t))
            commands = [
                ("New agent", "Create an agent", screen.action_new_agent),
                ("Edit agent", "Edit the selected agent (Team tab)", screen.action_edit_agent),
                ("Delete agent", "Delete the selected agent (Team tab)", screen.action_delete_agent),
                ("Pause or resume agent", "Toggle new delegation to the selected agent", screen.action_pause_agent),
                ("Stop run", "Stop the manager's current run", screen.action_stop_run),
                ("Pause or resume workspace", "Stop or allow new delegation in this workspace", screen.toggle_workspace_pause),
                ("Talk graph", "Show the talk graph", screen.action_graph),
                ("Approve", "Approve the selected review (needs PASS)", screen.action_approve),
                ("Approve with override", "Approve without PASS after a confirm", screen.action_approve_override),
                ("Request changes", "Send the selected review back with notes", screen.action_request_changes),
                ("Next file", "Next file in the review diff", screen.action_next_file),
                ("Previous file", "Previous file in the review diff", screen.action_prev_file),
                ("Filter board", "Filter Board cards", lambda: (screen.action_tab("board"), screen.action_filter())),
                ("Move card", "Move the focused Board card (then 1-5)", screen.action_move_card),
                ("Filter activity by agent", "Cycle the Activity agent filter", screen.action_filter_agent),
                ("Pause activity feed", "Pause or resume the Activity feed", screen.action_pause_feed),
                ("Switch workspace", "Switch to another workspace", screen.action_switch_workspace),
                ("Chat: focus", "Move the keyboard to the manager chat (F6)", screen.action_toggle_chat_focus),
                ("Chat: layout", "Split, chat only or dashboard only (F8)", screen.action_cycle_layout),
                ("Chat: restart", "Restart claude and resume the last chat", screen.launch_manager),
                ("Chat: new", "Start a fresh manager chat", screen.new_chat),
                ("Things waiting for me", "List everything that needs you", screen.show_needs),
                ("Git: commit", "Commit staged changes with the message in the Git tab", lambda: screen.git_action("action_commit")),
                ("Git: fetch", "Fetch from all remotes", lambda: screen.git_action("action_fetch")),
                ("Git: pull", "Pull the upstream branch", lambda: screen.git_action("action_pull")),
                ("Git: push", "Push, or publish the branch", lambda: screen.git_action("action_push")),
                ("Git: sync", "Pull, then push", lambda: screen.git_action("action_sync")),
                ("Git: switch branch", "Pick a branch to switch to", lambda: screen.git_action("action_switch_branch")),
                ("Git: new branch", "Create a branch and switch to it", lambda: screen.git_action("action_new_branch")),
                ("Git: stash changes", "Stash all changes", lambda: screen.git_action("stash_push")),
                ("Git: undo last commit", "Undo the last commit, keeping its changes staged", lambda: screen.git_action("undo_last_commit")),
                ("Git: output", "Show every git command Hivemind ran", lambda: screen.git_action("action_show_output")),
                ("Git: open file in editor", "Open the selected changed file in your editor", lambda: screen.git_action("action_open_in_editor")),
                ("Regenerate agent files", "Rewrite .claude/agents/*.md from team.yaml", lambda: screen.save_team_and_generate(screen.state.team, "Agent files regenerated.")),
                ("Routing: last message should have been simple", "Correct the last route (Haiku or a direct answer)", lambda: screen.pane("analytics").correct_route("simple")),
                ("Routing: last message should have been moderate", "Correct the last route (Sonnet)", lambda: screen.pane("analytics").correct_route("moderate")),
                ("Routing: last message should have been complex", "Correct the last route (Opus plans first)", lambda: screen.pane("analytics").correct_route("complex")),
                ("Routing: show stats", "Open the routing section in Analytics", lambda: screen.action_tab("analytics")),
                ("GitHub: Actions runs", "CI runs for this repository: jobs, failed logs, re-run", lambda: screen.action_tab("github")),
                ("GitHub: clone a repo into a new workspace", "Pick one of your repositories (runs your gh)",
                 lambda: screen.pane("github").open_clone_picker()),
                ("Workers: show live and past workers", "The Workers tab", lambda: screen.action_tab("workers")),
                ("Files: browse and search the workspace", "File tree, viewer and ripgrep search", lambda: screen.action_tab("files")),
                ("Tests: run the project's tests", "Detects pytest, npm, cargo, go or make test", lambda: (screen.action_tab("tests"), screen.pane("tests").run_tests())),
                ("Shell: open a terminal in the workspace", "A plain shell tab next to the chat", lambda: (screen.action_tab("shell"), screen.pane("shell").new_shell())),
                ("Sessions: every Claude session in every workspace", "Chats tab with All workspaces on", lambda: screen.action_tab("chats")),
                ("Manager model: switch Sonnet or Opus", "Choose which model reads every message", lambda: screen.pane("analytics").switch_manager_model()),
            ]
            for title, helptext, cb in commands:
                yield SystemCommand(title, helptext, cb)


def run_lobby(plain: bool = False, theme: str | None = None) -> None:
    HivemindApp(plain=plain, theme=theme, lobby=True, reopen_last=True).run()


def run_dashboard(root: Path, plain: bool = False, theme: str | None = None, start_tab: str | None = None, start_chat: bool = False) -> None:
    HivemindApp(root=root, plain=plain, theme=theme, start_tab=start_tab, start_chat=start_chat).run()
