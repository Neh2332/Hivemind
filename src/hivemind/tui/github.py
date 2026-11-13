from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

from rich.text import Text
from textual import work
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Button, DataTable, Input, Label, Select, Static

from hivemind import ghclient as gh
from hivemind.tui.panes import Pane
from hivemind.tui.widgets import ConfirmDialog, MenuRequested, MenuTable, TextViewer, button_menu

STATE_SYMBOL = {"passed": "✓", "failed": "✗", "running": "●", "queued": "◌", "waiting": "◌", "cancelled": "○", "skipped": "·",
                "timed out": "✗", "needs action": "!"}


def age(ts: str) -> str:
    try:
        then = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return ts
    s = int((datetime.now(UTC) - then).total_seconds())
    if s < 60:
        return f"{s}s ago"
    if s < 3600:
        return f"{s // 60}m ago"
    if s < 86400:
        return f"{s // 3600}h ago"
    return f"{s // 86400}d ago"


class GitHubPane(Pane):
    DEFAULT_CSS = """
    GitHubPane #gh-head { height: auto; padding: 0 1; }
    GitHubPane #gh-runs { height: 1fr; }
    GitHubPane #gh-detail { height: auto; max-height: 12; padding: 0 1; color: $text-muted; }
    """

    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Button("Refresh", id="gh-refresh", tooltip="Ask GitHub for the latest runs (runs your gh)")
            yield Button("This branch only: on", id="gh-branch", tooltip="Show runs for the checked-out branch, or for every branch")
            yield Button("Jobs", id="gh-jobs", tooltip="Jobs and steps of the selected run (Enter)")
            yield Button("Failed logs", id="gh-logs", tooltip="Log output of the failed steps")
            yield Button("Re-run failed", id="gh-rerun", variant="warning", tooltip="Re-run the failed jobs of the selected run")
            yield Button("Open in browser", id="gh-web")
            yield Button("Clone a repo...", id="gh-clone", variant="primary", tooltip="Clone one of your GitHub repositories into a new workspace")
        yield Static("", id="gh-head")
        yield MenuTable(id="gh-runs", cursor_type="row", zebra_stripes=True)
        yield Static("", id="gh-detail")

    def on_mount(self) -> None:
        self.branch_only = True
        self.loaded = False
        self.repo: str | None = None
        self.run_list: list[gh.Run] = []
        t = self.query_one(DataTable)
        t.add_columns("Status", "Workflow", "Title", "Branch", "Event", "When")

    def on_show(self) -> None:
        if not self.loaded:
            self.load()

    def refresh_data(self) -> None:
        pass

    def head(self, text: str) -> None:
        self.query_one("#gh-head", Static).update(Text(text))

    @work(thread=True, exclusive=True, group="gh-runs")
    def load(self) -> None:
        self.loaded = True
        self.app.call_from_thread(self.head, "Asking GitHub...")
        if not gh.available():
            self.app.call_from_thread(self.head, "The GitHub CLI (gh) is not installed. Install it from https://cli.github.com, then run `gh auth login`.")
            return
        ok, who = gh.auth_status()
        if not ok:
            self.app.call_from_thread(self.head, f"GitHub: {who}")
            return
        repo, err = gh.repo_of(self.state.root)
        if not repo:
            self.app.call_from_thread(self.head, f"GitHub ({who}): {err} Clone a repo with the button above, or add a remote in the Git tab.")
            self.app.call_from_thread(self._fill, [])
            return
        branch = None
        if self.branch_only:
            from hivemind import gitclient

            branch = gitclient.head_branch(self.state.root) or None
        found, err = gh.runs(self.state.root, branch=branch)
        scope = f"branch {branch}" if branch else "all branches"
        failed = sum(1 for r in found if r.state == "failed")
        running = sum(1 for r in found if r.state in ("running", "queued", "waiting"))
        line = f"{repo} ({who}), {scope}: {len(found)} runs, {failed} failed, {running} in progress"
        if err:
            line += f". {err}"
        self.repo = repo
        self.app.call_from_thread(self.head, line)
        self.app.call_from_thread(self._fill, found)

    def _fill(self, found: list[gh.Run]) -> None:
        self.run_list = found
        t = self.query_one(DataTable)
        t.clear()
        for r in found:
            state = r.state if self.plain else f"{STATE_SYMBOL.get(r.state, '·')} {r.state}"
            t.add_row(state, r.workflow[:28], r.title[:60], r.branch[:24], r.event, age(r.created), key=str(r.id))
        self.query_one("#gh-detail", Static).update(Text("No runs." if not found else "Select a run, then Jobs, Failed logs or Re-run failed.", style="dim"))

    def selected(self) -> gh.Run | None:
        t = self.query_one(DataTable)
        if t.row_count == 0:
            return None
        try:
            rid = str(t.coordinate_to_cell_key(t.cursor_coordinate).row_key.value)
        except Exception:
            return None
        return next((r for r in self.run_list if str(r.id) == rid), None)

    def _need_run(self) -> gh.Run | None:
        r = self.selected()
        if r is None:
            self.notify("Select a run first.", timeout=2)
        return r

    @work(thread=True, exclusive=True, group="gh-detail")
    def show_jobs(self, run: gh.Run) -> None:
        found, err = gh.jobs(self.state.root, run.id)
        lines = [f"{run.workflow}: {run.title} ({run.state})", ""]
        for j in found:
            state = gh.Run(0, "", "", "", "", j.status, j.conclusion, "", "").state
            lines.append(f"{STATE_SYMBOL.get(state, '·')} {state:<10} {j.name}")
            for name, c in j.steps:
                if c and c not in ("success", "skipped"):
                    lines.append(f"      {c:<10} {name}")
        if err:
            lines.append(err)
        self.app.call_from_thread(self.app.push_screen, TextViewer(f"Run {run.id} jobs", "\n".join(lines), markdown=False))

    @work(thread=True, exclusive=True, group="gh-detail")
    def show_logs(self, run: gh.Run) -> None:
        res = gh.failed_log(self.state.root, run.id)
        body = res.output if res.output.strip() else "No failed steps in this run."
        self.app.call_from_thread(self.app.push_screen, TextViewer(f"Run {run.id} failed logs", body, markdown=False))

    @work(thread=True, exclusive=True, group="gh-act")
    def do_rerun(self, run: gh.Run) -> None:
        res = gh.rerun(self.state.root, run.id, failed_only=True)
        self.app.call_from_thread(self.notify, f"Re-run requested for {run.workflow}." if res.ok else f"Re-run failed: {res.summary}",
                                  severity="information" if res.ok else "error", timeout=6)
        if res.ok:
            self.load()

    @work(thread=True, exclusive=True, group="gh-act")
    def open_web(self, run: gh.Run | None) -> None:
        res = gh.open_in_browser(self.state.root, run.id if run else None)
        if not res.ok:
            self.app.call_from_thread(self.notify, f"Could not open the browser: {res.summary}", severity="error", timeout=6)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id
        if bid == "gh-refresh":
            self.load()
        elif bid == "gh-branch":
            self.branch_only = not self.branch_only
            event.button.label = f"This branch only: {'on' if self.branch_only else 'off'}"
            self.load()
        elif bid == "gh-jobs" and (r := self._need_run()):
            self.show_jobs(r)
        elif bid == "gh-logs" and (r := self._need_run()):
            self.show_logs(r)
        elif bid == "gh-rerun" and (r := self._need_run()):
            if r.state in ("running", "queued", "waiting"):
                self.notify("That run is still going.", timeout=3)
                return
            self.app.push_screen(ConfirmDialog(f"Re-run the failed jobs of {r.workflow}?", "Re-run failed",
                                               f"Runs `gh run rerun {r.id} --failed`. Uses your GitHub Actions minutes.", danger=False),
                                 lambda ok: ok and self.do_rerun(r))
        elif bid == "gh-web":
            self.open_web(self.selected())
        elif bid == "gh-clone":
            self.open_clone_picker()

    def open_clone_picker(self) -> None:
        self.app.push_screen(ClonePicker(), lambda path: path and offer_open(self.app, Path(path)))

    def on_data_table_row_selected(self, event: DataTable.RowSelected) -> None:
        if event.data_table.id == "gh-runs" and (r := self.selected()):
            self.show_jobs(r)

    def on_menu_requested(self, event: MenuRequested) -> None:
        event.stop()
        button_menu(self.screen, [self.query_one(f"#{i}", Button) for i in ("gh-jobs", "gh-logs", "gh-rerun", "gh-web")], event.screen_x, event.screen_y)


def offer_open(app, path: Path) -> None:
    def done(ok: bool | None) -> None:
        if ok:
            app.open_workspace(path)

    app.push_screen(ConfirmDialog(f"Cloned into {path}. Open it now?", "Open workspace", "It is in the Lobby too.", danger=False), done)


class ClonePicker(ModalScreen[str | None]):
    DEFAULT_CSS = """
    ClonePicker { align: center middle; }
    ClonePicker > Vertical { width: 110; max-width: 96%; height: 90%; border: thick $accent; background: $surface; padding: 1 2; }
    ClonePicker .row { height: auto; }
    ClonePicker #clone-owner { width: 30; }
    ClonePicker #clone-filter { width: 1fr; }
    ClonePicker DataTable { height: 1fr; }
    ClonePicker #clone-status { height: auto; color: $text-muted; }
    ClonePicker #clone-buttons { height: auto; align-horizontal: right; }
    ClonePicker #clone-buttons Button { margin-left: 1; }
    """
    BINDINGS = [Binding("escape", "cancel", "Cancel")]

    def compose(self) -> ComposeResult:
        with Vertical():
            yield Label(Text("Clone from GitHub into a new workspace", style="bold"))
            with Horizontal(classes="row"):
                yield Select([("You", "")], value="", id="clone-owner", allow_blank=False, tooltip="Your account or one of your organizations")
                yield Input(placeholder="Filter by name, description or language", id="clone-filter")
            yield Static("Loading your repositories (runs gh)...", id="clone-status")
            yield DataTable(id="clone-table", cursor_type="row", zebra_stripes=True)
            with Horizontal(id="clone-buttons"):
                yield Button("Cancel (Esc)", id="clone-cancel")
                yield Button("Open in browser", id="clone-web")
                yield Button("Clone into a workspace", id="clone-go", variant="primary")

    def on_mount(self) -> None:
        self.repo_list: list[gh.Repo] = []
        self.query_one(DataTable).add_columns("Repository", "Visibility", "Language", "Updated", "Description")
        self.load_owners()
        self.load_repos("")

    @work(thread=True, exclusive=True, group="clone-owners")
    def load_owners(self) -> None:
        names, _ = gh.owners()
        if names:
            opts = [(f"{names[0]} (you)", "")] + [(n, n) for n in names[1:]]
            self.app.call_from_thread(self.query_one("#clone-owner", Select).set_options, opts)

    @work(thread=True, exclusive=True, group="clone-repos")
    def load_repos(self, owner: str) -> None:
        found, err = gh.repos(owner or None)
        self.app.call_from_thread(self._fill, found, err)

    def _fill(self, found: list[gh.Repo], err: str) -> None:
        self.repo_list = found
        self.apply_filter()
        status = err or f"{len(found)} repositories. Select one, then Clone into a workspace."
        self.query_one("#clone-status", Static).update(Text(status))

    def apply_filter(self) -> None:
        needle = self.query_one("#clone-filter", Input).value.lower().strip()
        t = self.query_one(DataTable)
        t.clear()
        for r in self.repo_list:
            if needle and needle not in f"{r.name} {r.description} {r.language}".lower():
                continue
            t.add_row(r.name, "private" if r.private else "public", r.language, age(r.updated), r.description[:60], key=r.name)

    def on_input_changed(self, event: Input.Changed) -> None:
        if event.input.id == "clone-filter":
            self.apply_filter()

    def on_select_changed(self, event: Select.Changed) -> None:
        if event.select.id == "clone-owner":
            self.query_one("#clone-status", Static).update("Loading...")
            self.load_repos(str(event.value or ""))

    def selected(self) -> str | None:
        t = self.query_one(DataTable)
        if t.row_count == 0:
            return None
        try:
            return str(t.coordinate_to_cell_key(t.cursor_coordinate).row_key.value)
        except Exception:
            return None

    def on_data_table_row_selected(self, event: DataTable.RowSelected) -> None:
        self.start_clone()

    def start_clone(self) -> None:
        from hivemind.paths import default_workspaces_root
        from hivemind.registry import load_defaults
        from hivemind.tui.widgets import InputPrompt

        repo = self.selected()
        if not repo:
            self.notify("Select a repository first.", timeout=2)
            return
        name = repo.split("/", 1)[1]
        d = load_defaults()
        base = Path(d.workspaces_root).expanduser() if d.workspaces_root else default_workspaces_root()

        def got(folder: str | None) -> None:
            if folder:
                self.do_clone(repo, Path(folder.strip()).expanduser(), name)

        self.app.push_screen(InputPrompt(f"Clone {repo} into", str(base / name), ok_label="Clone (Enter)",
                                         hint="A new folder. Hivemind clones with your gh, then makes it an empty workspace."), got)

    @work(thread=True, exclusive=True, group="clone-run")
    def do_clone(self, repo: str, dest: Path, name: str) -> None:
        from hivemind.init import init_workspace

        self.app.call_from_thread(self.query_one("#clone-status", Static).update, f"Cloning {repo} into {dest}...")
        res = gh.clone(repo, dest)
        if not res.ok:
            self.app.call_from_thread(self.query_one("#clone-status", Static).update, f"Clone failed: {res.summary}")
            self.app.call_from_thread(self.notify, f"Clone failed: {res.summary}", severity="error", timeout=8)
            return
        try:
            init_workspace(dest, template="blank", name=name)
        except Exception as exc:
            self.app.call_from_thread(self.notify, f"Cloned, but making it a workspace failed: {exc}", severity="error", timeout=10)
            return
        self.app.call_from_thread(self.dismiss, str(dest))

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id
        if bid == "clone-cancel":
            self.dismiss(None)
        elif bid == "clone-go":
            self.start_clone()
        elif bid == "clone-web":
            repo = self.selected()
            if repo:
                self.open_repo(repo)

    @work(thread=True, group="clone-web")
    def open_repo(self, repo: str) -> None:
        gh.open_in_browser(None, repo=repo)

    def action_cancel(self) -> None:
        self.dismiss(None)
