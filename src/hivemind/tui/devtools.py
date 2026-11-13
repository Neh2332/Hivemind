from __future__ import annotations

import os
import time
from pathlib import Path

from rich.syntax import Syntax
from rich.text import Text
from textual import events, work
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical, VerticalScroll
from textual.widgets import Button, DirectoryTree, Input, Label, RichLog, Select, Static, TabbedContent, TabPane
from textual.widgets.option_list import Option

from hivemind import search as finder
from hivemind import testrunner
from hivemind.tui.panes import Pane
from hivemind.tui.widgets import ConfirmDialog, ContextMenu, InputPrompt, MenuList, MenuRequested

VIEW_LIMIT = 400_000


class FileTree(DirectoryTree):
    def filter_paths(self, paths):
        return [p for p in paths if p.name not in finder.SKIP_DIRS]

    async def _on_click(self, event: events.Click) -> None:
        if event.button != 3:
            return
        event.prevent_default()
        event.stop()
        line = event.style.meta.get("line")
        if line is None:
            return
        node = self.get_node_at_line(line)
        if node is None or node.data is None:
            return
        self.move_cursor(node)
        self.post_message(MenuRequested(self, str(node.data.path), event.screen_x, event.screen_y))


class FilesPane(Pane):
    DEFAULT_CSS = """
    FilesPane #files-body { height: 1fr; }
    FilesPane #files-left { width: 40%; height: 1fr; }
    FilesPane #files-tree { height: 1fr; }
    FilesPane #files-results { height: 1fr; display: none; }
    FilesPane #files-results-label { display: none; }
    FilesPane #files-view { width: 1fr; height: 1fr; border-left: solid $panel; padding: 0 1; }
    FilesPane #files-title { height: 1; text-style: bold; }
    """
    BINDINGS = [Binding("e", "open_file_in_editor", "Open in editor")]

    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Input(placeholder="Search the workspace (Enter)", id="files-q")
            yield Button("Search", id="files-search", variant="primary")
            yield Button("Regex: off", id="files-regex", tooltip="Treat the search as a regular expression")
            yield Button("Match case: off", id="files-case", tooltip="Off: case matters only if you type a capital letter")
            yield Button("Open in editor (e)", id="files-open", tooltip="Open the shown file in your editor at the shown line")
            yield Button("Copy path", id="files-copy")
            yield Button("Refresh", id="files-refresh")
        with Horizontal(id="files-body"):
            with Vertical(id="files-left"):
                yield Label("", id="files-results-label")
                yield MenuList(id="files-results")
            with Vertical(id="files-view"):
                yield Static("Pick a file in the tree, or search.", id="files-title")
                with VerticalScroll(id="files-scroll"):
                    yield Static("", id="files-code")

    def on_mount(self) -> None:
        self.regex = False
        self.case = False
        self.current: str | None = None
        self.current_line = 0
        self.hits: list[finder.Hit] = []

    def on_show(self) -> None:
        if not self.query("#files-tree"):
            self.query_one("#files-left").mount(FileTree(self.state.root, id="files-tree"), before=0)

    def refresh_data(self) -> None:
        pass

    def show_file(self, rel: str, line: int = 0) -> None:
        text, note = finder.read_file(self.state.root, rel, VIEW_LIMIT)
        self.current, self.current_line = rel, line
        title = rel + (f":{line}" if line else "") + (f"  ({note})" if note else "")
        self.query_one("#files-title", Static).update(Text(title, style="bold"))
        code = self.query_one("#files-code", Static)
        if not text:
            code.update(Text(note or "Empty file.", style="dim"))
            return
        if self.plain:
            numbered = "\n".join(f"{i:>5}{'>' if i == line else ' '} {ln}" for i, ln in enumerate(text.splitlines(), 1))
            code.update(Text(numbered))
        else:
            lexer = Syntax.guess_lexer(rel, code=text[:5000])
            theme = "ansi_light" if not getattr(self.app, "current_theme", None) or not self.app.current_theme.dark else "monokai"
            code.update(Syntax(text, lexer, line_numbers=True, highlight_lines={line} if line else None, word_wrap=False, theme=theme))
        scroll = self.query_one("#files-scroll", VerticalScroll)
        self.call_after_refresh(lambda: scroll.scroll_to(y=max(0, line - 6), animate=False))

    def on_directory_tree_file_selected(self, event: DirectoryTree.FileSelected) -> None:
        event.stop()
        try:
            rel = Path(event.path).resolve().relative_to(self.state.root.resolve()).as_posix()
        except ValueError:
            return
        self.show_file(rel)

    def run_search(self) -> None:
        q = self.query_one("#files-q", Input).value
        if not q.strip():
            self.notify("Type something to search for.", timeout=2)
            return
        self.query_one("#files-results-label", Label).update(f"Searching for {q!r}...")
        self.query_one("#files-results-label").display = True
        self._search(q, self.regex, self.case)

    @work(thread=True, exclusive=True, group="files-search")
    def _search(self, q: str, regex: bool, case: bool) -> None:
        t = time.perf_counter()
        try:
            hits, engine, truncated = finder.search(self.state.root, q, regex=regex, case=case)
        except ValueError as exc:
            self.app.call_from_thread(self.notify, str(exc), severity="error", timeout=5)
            return
        ms = (time.perf_counter() - t) * 1000
        self.app.call_from_thread(self._show_hits, q, hits, engine, truncated, ms)

    def _show_hits(self, q: str, hits: list[finder.Hit], engine: str, truncated: bool, ms: float) -> None:
        self.hits = hits
        files = len({h.path for h in hits})
        more = " (first 500)" if truncated else ""
        self.query_one("#files-results-label", Label).update(f"{len(hits)} matches{more} in {files} files ({engine}, {ms:.0f} ms)")
        results = self.query_one("#files-results", MenuList)
        results.clear_options()
        results.add_options([Option(Text.assemble((f"{h.path}:{h.line} ", "bold"), h.text.strip()[:120]), id=str(i)) for i, h in enumerate(hits)])
        results.display = True
        for tree in self.query("#files-tree"):
            tree.display = not hits
        if hits:
            results.highlighted = 0

    def on_option_list_option_selected(self, event) -> None:
        if event.option_list.id == "files-results" and event.option.id is not None:
            event.stop()
            h = self.hits[int(event.option.id)]
            self.show_file(h.path, h.line)

    def on_input_submitted(self, event: Input.Submitted) -> None:
        if event.input.id == "files-q":
            event.stop()
            self.run_search()

    def open_in_editor(self, rel: str | None = None, line: int = 0) -> None:
        rel = rel or self.current
        if not rel:
            self.notify("Pick a file first.", timeout=2)
            return
        self.app.open_in_editor(self.state.root / rel, line or self.current_line or None, root=self.state.root)

    def copy_path(self, rel: str | None = None) -> None:
        rel = rel or self.current
        if not rel:
            self.notify("Pick a file first.", timeout=2)
            return
        from hivemind.clipboard import set_clipboard

        if not set_clipboard(rel):
            self.app.copy_to_clipboard(rel)
        self.notify(f"Copied {rel}", timeout=2)

    def on_menu_requested(self, event: MenuRequested) -> None:
        event.stop()
        if event.source.id == "files-results":
            h = self.hits[int(event.key)]
            rel, line = h.path, h.line
        else:
            try:
                rel = Path(event.key).resolve().relative_to(self.state.root.resolve()).as_posix()
            except ValueError:
                return
            line = 0
            if Path(event.key).is_dir():
                return

        def done(choice: str | None) -> None:
            if choice == "show":
                self.show_file(rel, line)
            elif choice == "editor":
                self.open_in_editor(rel, line)
            elif choice == "copy":
                self.copy_path(rel)

        self.app.push_screen(ContextMenu([("Show here", "show"), ("Open in editor", "editor"), ("Copy path", "copy")], event.screen_x, event.screen_y), done)

    def action_open_file_in_editor(self) -> None:
        self.open_in_editor()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id
        if bid == "files-search":
            self.run_search()
        elif bid == "files-regex":
            self.regex = not self.regex
            event.button.label = f"Regex: {'on' if self.regex else 'off'}"
        elif bid == "files-case":
            self.case = not self.case
            event.button.label = f"Match case: {'on' if self.case else 'off'}"
        elif bid == "files-open":
            self.open_in_editor()
        elif bid == "files-copy":
            self.copy_path()
        elif bid == "files-refresh":
            self.query_one("#files-results").display = False
            self.query_one("#files-results-label").display = False
            for tree in self.query("#files-tree").results(FileTree):
                tree.display = True
                tree.reload()


class TestsPane(Pane):
    DEFAULT_CSS = """
    TestsPane #tests-summary { height: auto; padding: 0 1; }
    TestsPane #tests-body { height: 1fr; }
    TestsPane #tests-failures { width: 40%; height: 1fr; }
    TestsPane #tests-log { width: 1fr; height: 1fr; border-left: solid $panel; }
    """

    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Button("Run tests", id="tests-run", variant="primary")
            yield Button("Stop", id="tests-stop", variant="error")
            yield Select([("(detecting)", "")], value="", id="tests-cmd", allow_blank=False, tooltip="The test command to run")
            yield Button("Edit command...", id="tests-edit", tooltip="Type your own test command (one command, no shell)")
            yield Button("Open failure", id="tests-open", tooltip="Open the selected failure in the Files tab")
        yield Static("", id="tests-summary")
        with Horizontal(id="tests-body"):
            yield MenuList(id="tests-failures")
            yield RichLog(id="tests-log", max_lines=20000, wrap=False, markup=False, auto_scroll=True)

    def on_mount(self) -> None:
        self.proc = None
        self.failures: list[testrunner.Failure] = []
        self.filled = False

    def on_show(self) -> None:
        if not self.filled:
            self.filled = True
            self.fill_commands()

    def refresh_data(self) -> None:
        pass

    def prefs(self) -> dict:
        from hivemind.tui.chat import workspace_prefs

        return workspace_prefs(self.state.root)

    def fill_commands(self) -> None:
        found = testrunner.detect(self.state.root)
        custom = str(self.prefs().get("test_command") or "")
        opts = [(f"{c.label}: {c.text}", c.text) for c in found]
        if custom and custom not in [v for _, v in opts]:
            opts.insert(0, (f"yours: {custom}", custom))
        sel = self.query_one("#tests-cmd", Select)
        if not opts:
            sel.set_options([("No tests found: Edit command...", "")])
            sel.value = ""
            self.query_one("#tests-summary", Static).update(Text("No test setup found. Use Edit command... to tell Hivemind how to run your tests.", style="dim"))
            return
        sel.set_options(opts)
        sel.value = custom if custom in [v for _, v in opts] else opts[0][1]
        self.query_one("#tests-summary", Static).update(Text(f"Ready: {sel.value}", style="dim"))

    def command(self) -> str:
        if not self.filled:
            self.filled = True
            self.fill_commands()
        return str(self.query_one("#tests-cmd", Select).value or "")

    def run_tests(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            self.notify("Tests are already running.", timeout=2)
            return
        cmd = self.command()
        if not cmd:
            self.edit_command()
            return
        try:
            argv = testrunner.split_command(cmd)
        except ValueError as exc:
            self.notify(str(exc), severity="error", timeout=6)
            return
        from hivemind.tui.chat import save_workspace_prefs

        if self.prefs().get("tests_confirmed") != cmd:
            def ok(yes: bool | None) -> None:
                if yes:
                    save_workspace_prefs(self.state.root, tests_confirmed=cmd)
                    self._start(argv, cmd)

            self.app.push_screen(ConfirmDialog(f"Run `{cmd}`?", "Run tests", f"It runs this project's code in {self.state.root}. "
                                               "Hivemind asks once per command.", danger=False), ok)
            return
        self._start(argv, cmd)

    def _start(self, argv: list[str], cmd: str) -> None:
        log = self.query_one("#tests-log", RichLog)
        log.clear()
        self.query_one("#tests-failures", MenuList).clear_options()
        self.failures = []
        try:
            self.proc = testrunner.start(self.state.root, argv)
        except (ValueError, OSError) as exc:
            self.query_one("#tests-summary", Static).update(Text(f"Could not start: {exc}", style="bold"))
            return
        self.started = time.time()
        self.query_one("#tests-summary", Static).update(Text(f"Running {cmd}...", style="bold"))
        self._pump(self.proc, cmd)

    @work(thread=True, group="tests-run")
    def _pump(self, proc, cmd: str) -> None:
        chunks: list[str] = []
        pending: list[str] = []
        last = time.time()
        for line in proc.stdout:
            chunks.append(line)
            pending.append(line.rstrip("\n"))
            if time.time() - last > 0.15 or len(pending) > 200:
                self.app.call_from_thread(self._write, pending)
                pending, last = [], time.time()
        if pending:
            self.app.call_from_thread(self._write, pending)
        code = proc.wait()
        output = "".join(chunks)[-4_000_000:]
        self.app.call_from_thread(self._finish, cmd, code, testrunner.parse(output))

    def _write(self, lines: list[str]) -> None:
        log = self.query_one("#tests-log", RichLog)
        for ln in lines:
            log.write(ln)

    def _finish(self, cmd: str, code: int, summary: testrunner.Summary) -> None:
        took = time.time() - getattr(self, "started", time.time())
        ok = code == 0
        word = "passed" if ok else "failed"
        sym = "" if self.plain else ("✓ " if ok else "✗ ")
        self.query_one("#tests-summary", Static).update(Text(f"{sym}{word}: {summary.line(code)} in {took:.1f}s ({cmd})", style="bold"))
        self.failures = summary.failures
        fl = self.query_one("#tests-failures", MenuList)
        fl.clear_options()
        fl.add_options([Option(f.name + (f"  ({f.path}:{f.line})" if f.line else ""), id=str(i)) for i, f in enumerate(summary.failures)])
        from hivemind.store.files import write_event

        write_event(self.state.paths, {"type": "tests", "agent": "user", "detail": f"{word}: {summary.line(code)} ({cmd})"})

    def stop_tests(self) -> None:
        if self.proc is None or self.proc.poll() is not None:
            self.notify("No tests are running.", timeout=2)
            return
        testrunner.stop(self.proc)
        self.notify("Stopped the tests.", timeout=2)

    def edit_command(self) -> None:
        from hivemind.tui.chat import save_workspace_prefs

        def done(text: str | None) -> None:
            if text is None:
                return
            text = text.strip()
            if text:
                try:
                    testrunner.split_command(text)
                except ValueError as exc:
                    self.notify(str(exc), severity="error", timeout=6)
                    return
            save_workspace_prefs(self.state.root, test_command=text)
            self.fill_commands()

        self.app.push_screen(InputPrompt("Test command", self.command(), "for example: uv run pytest -q", ok_label="Save (Enter)",
                                         hint="One command, run in the workspace folder without a shell. Leave empty to use the detected one."), done)

    def open_failure(self, index: int | None = None) -> None:
        fl = self.query_one("#tests-failures", MenuList)
        if index is None:
            index = fl.highlighted
        if index is None or index >= len(self.failures):
            self.notify("Select a failure first.", timeout=2)
            return
        f = self.failures[index]
        if not f.path:
            self.notify("This failure has no file location in the output.", timeout=3)
            return
        self.screen.action_tab("files")
        self.screen.pane("files").show_file(f.path, f.line)

    def on_option_list_option_selected(self, event) -> None:
        if event.option_list.id == "tests-failures" and event.option.id is not None:
            event.stop()
            self.open_failure(int(event.option.id))

    def on_menu_requested(self, event: MenuRequested) -> None:
        event.stop()
        index = int(event.key)

        def done(choice: str | None) -> None:
            if choice == "files":
                self.open_failure(index)
            elif choice == "editor":
                f = self.failures[index]
                if f.path:
                    self.app.open_in_editor(self.state.root / f.path, f.line or None, root=self.state.root)

        self.app.push_screen(ContextMenu([("Show in Files", "files"), ("Open in editor", "editor")], event.screen_x, event.screen_y), done)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id
        if bid == "tests-run":
            self.run_tests()
        elif bid == "tests-stop":
            self.stop_tests()
        elif bid == "tests-edit":
            self.edit_command()
        elif bid == "tests-open":
            self.open_failure()


def default_shell() -> list[str]:
    from hivemind.paths import comspec, safe_which

    if os.name == "nt":
        pwsh = safe_which("pwsh")
        if pwsh:
            return [pwsh, "-NoLogo"]
        ps = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
        return [ps, "-NoLogo"] if os.path.exists(ps) else [comspec()]
    shell = os.environ.get("SHELL") or "/bin/bash"
    return [shell, "-l"] if os.path.isabs(shell) else ["/bin/sh"]


class ShellPane(Pane):
    DEFAULT_CSS = """
    ShellPane #shell-tabs { height: 1fr; }
    ShellPane #shell-empty { height: 1fr; content-align: center middle; color: $text-muted; }
    """

    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Button("+ New shell", id="shell-new", variant="primary", tooltip="Open a terminal in the workspace folder")
            yield Button("Close shell", id="shell-close", variant="error")
            yield Button("Restart", id="shell-restart")
            yield Static(Text("Click a shell to type in it; F6 or a click on a tab gets you back to the dashboard.", style="dim"), classes="hint")
        yield Static("No shells yet. + New shell opens one in the workspace folder.", id="shell-empty")
        yield TabbedContent(id="shell-tabs")

    def on_mount(self) -> None:
        self.counter = 0
        shells = self.app_shells()
        self.query_one("#shell-tabs").display = bool(shells)
        self.query_one("#shell-empty").display = not shells
        for s in list(shells):
            self.call_after_refresh(self.attach_shell, s)

    def refresh_data(self) -> None:
        pass

    def app_shells(self) -> list:
        if not hasattr(self.app, "shells"):
            self.app.shells = {}
        return self.app.shells.setdefault(str(self.state.root), [])

    def new_shell(self) -> None:
        from hivemind.tui.terminal import ClaudeSession

        tabs = self.query_one("#shell-tabs", TabbedContent)
        rows = max(10, tabs.size.height - 3) if tabs.size.height else 30
        cols = max(40, tabs.size.width - 2) if tabs.size.width else 100
        s = ClaudeSession(self.state.root, default_shell(), rows=rows, cols=cols)
        s.start()
        if s.error:
            self.notify(s.error, severity="error", timeout=8)
            return
        self.app_shells().append(s)
        self.attach_shell(s)

    def attach_shell(self, s) -> None:
        from hivemind.tui.terminal import TerminalView

        self.counter += 1
        tabs = self.query_one("#shell-tabs", TabbedContent)
        tabs.display = True
        self.query_one("#shell-empty").display = False
        pane_id = f"shell-{self.counter}"
        s.hivemind_pane = pane_id
        view = TerminalView(s, id=f"{pane_id}-term")
        name = Path(s.args[0]).stem
        tabs.add_pane(TabPane(f"{name} {self.counter}", view, id=pane_id))
        tabs.active = pane_id
        self.call_after_refresh(view.focus)

    def current(self):
        tabs = self.query_one("#shell-tabs", TabbedContent)
        active = tabs.active
        return next((s for s in self.app_shells() if getattr(s, "hivemind_pane", None) == active), None), active

    def close_shell(self) -> None:
        s, pane_id = self.current()
        if s is None:
            self.notify("No shell is open.", timeout=2)
            return
        s.stop()
        self.app_shells().remove(s)
        tabs = self.query_one("#shell-tabs", TabbedContent)
        tabs.remove_pane(pane_id)
        if not self.app_shells():
            tabs.display = False
            self.query_one("#shell-empty").display = True

    def restart_shell(self) -> None:
        s, _ = self.current()
        if s is None:
            self.new_shell()
            return
        self.close_shell()
        self.new_shell()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id
        if bid == "shell-new":
            self.new_shell()
        elif bid == "shell-close":
            self.close_shell()
        elif bid == "shell-restart":
            self.restart_shell()

