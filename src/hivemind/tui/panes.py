from __future__ import annotations

import time
from datetime import UTC, datetime
from pathlib import Path

from rich.syntax import Syntax
from rich.text import Text
from textual import events, work
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical, VerticalScroll
from textual.message import Message
from textual.widgets import Button, DataTable, Input, Label, Markdown, OptionList, RichLog, Select, Static
from textual.widgets.option_list import Option

from hivemind import gitops
from hivemind.memory import ClaudeMemClient, MemoryIndex
from hivemind.store.models import BOARD_COLUMNS, Task
from hivemind.tui.state import STATUS_SYMBOL, WorkspaceState, age_text, describe
from hivemind.tui.widgets import ContextMenu, GraphView, MenuList, MenuRequested, MenuTable, button_menu, edges


def status_label(status: str, plain: bool) -> str:
    return status if plain else f"{STATUS_SYMBOL.get(status, '·')} {status}"


class Pane(Vertical):
    def __init__(self, state: WorkspaceState, plain: bool = False, **kw) -> None:
        super().__init__(**kw)
        self.state = state
        self.plain = plain

    def refresh_data(self) -> None:
        pass


class TeamPane(Pane):
    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Button("+ New (n)", id="team-new", variant="primary", tooltip="Create an agent")
            yield Button("Edit (e)", id="team-edit", tooltip="Edit the selected agent")
            yield Button("Delete (d)", id="team-delete", variant="error", tooltip="Delete the selected agent")
            yield Button("Pause (p)", id="team-pause", tooltip="Pause or resume new delegation to the selected agent")
            yield Button("Stop run (x)", id="team-stop", variant="warning", tooltip="Stop the manager's current run (after a confirm)")
            yield Button("Graph (g)", id="team-graph", tooltip="Show the talk graph: who may message whom")
        yield MenuTable(id="team-table", cursor_type="row", zebra_stripes=True)
        yield Static(id="team-info", classes="info")

    def on_mount(self) -> None:
        t = self.query_one(DataTable)
        t.add_columns("Status", "Name", "ID", "Role", "Tiers", "Task", "Last action", "Age", "Runs today c/w/d")
        self.refresh_data()

    def selected_agent(self) -> str | None:
        t = self.query_one(DataTable)
        if t.row_count == 0:
            return None
        try:
            key = t.coordinate_to_cell_key(t.cursor_coordinate).row_key
            return str(key.value)
        except Exception:
            return None

    def refresh_data(self) -> None:
        t = self.query_one(DataTable)
        now = datetime.now(UTC).timestamp()
        statuses = self.state.agent_statuses(now)
        keep = self.selected_agent()
        t.clear()
        for st in statuses:
            agent = self.state.team.get(st.id) if st.id != "manager" else None
            tiers = ",".join(agent.tiers) if agent else "opus"
            task = f"#{st.task}" if st.task else "-"
            runs = f"{st.runs_today.get('chat', 0)}/{st.runs_today.get('work', 0)}/{st.runs_today.get('deep', 0)}"
            t.add_row(
                status_label(st.status, self.plain), st.name, st.id, agent.role if agent else "manager", tiers, task,
                (st.activity or "-")[:48], age_text(now - st.last_ts) if st.last_ts else "-", runs, key=st.id,
            )
        for st in self.state.live_agents(now):
            if not st.id.startswith("sub:"):
                continue
            role = "worker" if st.worker else f"subagent ({st.agent_type or 'general'})"
            t.add_row(
                status_label(st.status, self.plain), st.name, st.id, role, st.model or "-", f"#{st.task}" if st.task else "-",
                (st.activity or st.description or "-")[:48], age_text(now - st.last_ts) if st.last_ts else "-", "-", key=st.id,
            )
        if keep:
            try:
                t.move_cursor(row=t.get_row_index(keep))
            except Exception:
                pass
        self._info()

    def _info(self) -> None:
        team = self.state.team
        parts = [f"Memory: {team.memory}"]
        if team.memory == "claude-mem":
            parts.append("claude-mem worker: " + ("running" if self.app.worker_status.get("claude-mem") else "not running (agents fall back to Hivemind files)"))
        ctx = self.app.worker_status.get("context")
        if ctx:
            warn = " (amber: compaction near)" if ctx >= 250_000 else ""
            parts.append(f"Manager context: {ctx // 1000}k / 300k{warn}")
        if self.state.team_errors:
            parts.append("team.yaml errors: " + "; ".join(self.state.team_errors))
        if self.state.skipped_events:
            parts.append(f"skipped {self.state.skipped_events} malformed event line(s)")
        caps = team.caps
        if caps:
            runs = {"chat": 0, "work": 0, "deep": 0}
            for st in self.state.agent_statuses():
                for k, v in st.runs_today.items():
                    runs[k] = runs.get(k, 0) + v
            over = [f"{k} {runs[k]}/{v}" for k, v in caps.items() if runs.get(k, 0) > v]
            if over:
                parts.append("! needs you: over soft cap: " + ", ".join(over))
        rb = self.state.runs_by_task()
        heavy = sorted(((sum(v.values()), k) for k, v in rb.items()), reverse=True)[:3]
        if heavy:
            parts.append("Most runs: " + ", ".join(f"task {k} ({n})" for n, k in heavy))
        self.query_one("#team-info", Static).update(Text("  |  ".join(parts)))

    def on_menu_requested(self, event: MenuRequested) -> None:
        event.stop()
        self.screen.agent_menu(event.key, event.screen_x, event.screen_y)

    def on_data_table_row_selected(self, event: DataTable.RowSelected) -> None:
        event.stop()
        if self.app.screen is self.screen:
            self.screen.agent_details(str(event.row_key.value))


class TaskCard(Static, can_focus=True):
    DEFAULT_CSS = """
    TaskCard { border: round $panel-lighten-2; padding: 0 1; margin: 0 0 1 0; height: auto; }
    TaskCard:hover { border: round $accent; }
    TaskCard:focus { border: double $accent; }
    TaskCard.-needs { border: round $warning; }
    TaskCard.-selected { border: double $panel-lighten-3; }
    TaskCard.-selected:focus { border: double $accent; }
    """

    class Dropped(Message):
        def __init__(self, card: TaskCard, column: str) -> None:
            super().__init__()
            self.card = card
            self.column = column

    def __init__(self, task: Task, plain: bool, **kw) -> None:
        super().__init__(**kw)
        self.task_obj = task
        self.plain = plain
        self.tooltip = "Click to select, double-click to open, right-click for actions, drag to another column"

    def render(self) -> Text:
        t = self.task_obj
        txt = Text()
        txt.append(f"#{t.id} {t.title}\n", style="bold")
        txt.append(f"{t.status}" + (f" · {t.assignee}" if t.assignee else ""), style="dim")
        if t.needs_you:
            txt.append("\n! needs you", style="bold")
        if t.verdict:
            txt.append(f"\nreview: {t.verdict}")
        return txt

    def on_mount(self) -> None:
        self.set_class(bool(self.task_obj.needs_you), "-needs")

    def on_focus(self, _event: events.Focus) -> None:
        for node in self.ancestors:
            if isinstance(node, BoardPane):
                node.selected_task = self.task_obj.id
                for card in node.query(TaskCard):
                    card.set_class(card is self, "-selected")
                break

    def on_click(self, event: events.Click) -> None:
        self.focus()
        if event.button == 3:
            self.screen.task_menu(self.task_obj.id, event.screen_x, event.screen_y)
        elif event.chain == 2:
            self.screen.open_task(self.task_obj.id)

    def on_mouse_down(self, event: events.MouseDown) -> None:
        if event.button == 1:
            self.screen.drag_task = self.task_obj.id

    def on_mouse_up(self, event: events.MouseUp) -> None:
        self.screen.finish_drag(event.screen_x, event.screen_y)


class BoardColumn(VerticalScroll):
    DEFAULT_CSS = """
    BoardColumn { width: 1fr; border: round $panel-lighten-1; padding: 0 1; }
    BoardColumn > .col-title { text-style: bold; width: 100%; }
    """

    def __init__(self, title: str, **kw) -> None:
        super().__init__(**kw)
        self.col_title = title

    def on_mouse_up(self, event: events.MouseUp) -> None:
        self.screen.finish_drag(event.screen_x, event.screen_y)


BOARD_COLUMN_CAP = 60


class BoardPane(Pane):
    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Input(placeholder="/ filter tasks by text, agent or status", id="board-filter")
            yield Button("Open (Enter)", id="board-open", tooltip="Open the selected card")
            yield Button("Move (m)", id="board-move", tooltip="Move the selected card to another column")
        with Horizontal(id="board-cols"):
            for i, (title, _st) in enumerate(BOARD_COLUMNS, start=1):
                yield BoardColumn(title, id=f"col-{i}")

    def on_mount(self) -> None:
        self.selected_task: int | None = None
        self.expanded: set[int] = set()
        self.refresh_data()

    def current_task(self) -> int | None:
        if isinstance(self.app.focused, TaskCard):
            return self.app.focused.task_obj.id
        if self.selected_task is not None and self.state.task(self.selected_task) is not None:
            return self.selected_task
        return None

    def on_input_changed(self, event: Input.Changed) -> None:
        if event.input.id == "board-filter":
            self.refresh_data()

    def refresh_data(self) -> None:
        self.run_worker(self._rebuild, exclusive=True, group="board")

    async def _rebuild(self) -> None:
        q = self.query_one("#board-filter", Input).value.lower().strip()
        focused = self.app.focused.task_obj.id if isinstance(self.app.focused, TaskCard) else None
        for i, (title, statuses) in enumerate(BOARD_COLUMNS, start=1):
            col = self.query_one(f"#col-{i}", BoardColumn)
            tasks = [t for t in self.state.tasks if t.status in statuses]
            if q:
                tasks = [t for t in tasks if q in f"{t.id} {t.title} {t.assignee} {t.status}".lower()]
            await col.remove_children()
            total = len(tasks)
            if total > BOARD_COLUMN_CAP and i not in self.expanded:
                keep = {focused, self.selected_task}
                shown = tasks[:BOARD_COLUMN_CAP] + [t for t in tasks[BOARD_COLUMN_CAP:] if t.id in keep]
            else:
                shown = tasks
            cards = [TaskCard(t, self.plain, id=f"card-{t.id}") for t in shown]
            extra = [Button(f"Show {total - len(shown)} more", id=f"board-more-{i}", classes="board-more")] if len(shown) < total else []
            await col.mount_all([Label(f"{title} ({total})", classes="col-title"), *cards, *extra])
            for card in cards:
                card.set_class(card.task_obj.id == self.selected_task, "-selected")
                if card.task_obj.id == focused:
                    card.focus()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if (event.button.id or "").startswith("board-more-"):
            self.expanded.add(int(event.button.id.rsplit("-", 1)[1]))
            self.refresh_data()
        elif event.button.id == "board-open":
            self.screen.action_open_focused()
        elif event.button.id == "board-move":
            self.screen.action_move_card()


ACTIVITY_INITIAL = 500


class ActivityPane(Pane):
    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Select([("All agents", "*")], value="*", id="activity-filter", allow_blank=False, tooltip="Filter by agent (f)")
            yield Button("Pause feed (p)", id="activity-pause")
            yield Button("Auto-scroll: on", id="activity-scroll")
        yield RichLog(id="activity-log", max_lines=3000, wrap=False, markup=False, auto_scroll=True)

    def on_mount(self) -> None:
        self.paused = False
        self.filter = "*"
        self._seen: tuple[str, int] | None = None
        self._agents: list[str] = []
        self.rebuild()

    def _agent_options(self) -> None:
        ids = ["manager", *[a.id for a in self.state.team.agents]]
        if ids != self._agents:
            self._agents = ids
            sel = self.query_one("#activity-filter", Select)
            sel.set_options([("All agents", "*"), *[(i, i) for i in ids]])
            sel.value = self.filter if self.filter in ids or self.filter == "*" else "*"

    def _match(self, ev) -> bool:
        if self.filter == "*":
            return True
        from hivemind.store.models import base_agent_id

        return base_agent_id(ev.agent) == self.filter

    def _line(self, ev) -> Text:
        t = Text()
        t.append(f"{ev.ts[11:19]} ", style="dim")
        t.append(f"{ev.agent:<16}", style="bold")
        if ev.task is not None:
            t.append(f"#{ev.task:<4} ", style="cyan")
        else:
            t.append("      ")
        t.append(describe(ev))
        return t

    def rebuild(self) -> None:
        log = self.query_one(RichLog)
        log.clear()
        events_list = [ev for ev in list(self.state.events)[-3000:] if self._match(ev)][-ACTIVITY_INITIAL:]
        for ev in events_list:
            log.write(self._line(ev))
        self._seen = (events_list[-1].ts, len(self.state.events)) if events_list else None
        self._count = self.state.events_seen

    def refresh_data(self) -> None:
        self._agent_options()
        if self.paused:
            return
        total = self.state.events_seen
        new = total - getattr(self, "_count", 0)
        log = self.query_one(RichLog)
        if new < 0 or new > ACTIVITY_INITIAL:
            self.rebuild()
            return
        if new:
            for ev in list(self.state.events)[-new:]:
                if self._match(ev):
                    log.write(self._line(ev))
        self._count = total

    def on_select_changed(self, event: Select.Changed) -> None:
        if event.select.id == "activity-filter":
            self.filter = str(event.value)
            self.rebuild()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "activity-pause":
            self.toggle_pause()
        elif event.button.id == "activity-scroll":
            log = self.query_one(RichLog)
            log.auto_scroll = not log.auto_scroll
            event.button.label = f"Auto-scroll: {'on' if log.auto_scroll else 'off'}"

    def toggle_pause(self) -> None:
        self.paused = not self.paused
        self.query_one("#activity-pause", Button).label = "Resume feed (p)" if self.paused else "Pause feed (p)"
        if not self.paused:
            self.rebuild()

    def cycle_filter(self) -> None:
        ids = ["*", "manager", *[a.id for a in self.state.team.agents]]
        i = ids.index(self.filter) if self.filter in ids else 0
        self.query_one("#activity-filter", Select).value = ids[(i + 1) % len(ids)]


class ChannelsPane(Pane):
    def on_menu_requested(self, event: MenuRequested) -> None:
        if event.source.id != "chan-list" or not event.key:
            return
        event.stop()
        name = event.key

        def done(choice: str | None) -> None:
            if choice == "open":
                self.show(name)
            elif choice == "graph":
                self.toggle_graph(True)

        self.app.push_screen(ContextMenu([("Open channel", "open"), ("Show talk graph", "graph")], event.screen_x, event.screen_y), done)

    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Button("Talk graph (g)", id="chan-graph", tooltip="Show or hide the talk graph")
        with Horizontal(id="chan-body"):
            yield MenuList(id="chan-list")
            with VerticalScroll(id="chan-messages"):
                yield Static(id="chan-view")
        with Vertical(id="graph-box"):
            yield GraphView(self.state, plain=self.plain, id="graph")
            yield Label("Links (click to open the channel). ⇄ both list each other, → one-way:")
            yield OptionList(id="edge-list")

    def on_mount(self) -> None:
        self.current: str | None = None
        self.query_one("#graph-box").display = False
        self.refresh_data()

    def refresh_data(self) -> None:
        lst = self.query_one("#chan-list", OptionList)
        prev = self.current
        lst.clear_options()
        names = sorted(self.state.channels)
        for name in names:
            msgs = self.state.channels[name]
            flags = self._flags(name, msgs)
            mark = " ⚠" if flags else ""
            lst.add_option(Option(f"{name} ({len(msgs)}){mark}", id=name))
        if prev in names:
            lst.highlighted = names.index(prev)
            self.show(prev)
        elif names and self.current is None:
            self.show(names[0])
        el = self.query_one("#edge-list", OptionList)
        el.clear_options()
        for a, b, mutual in edges(self.state):
            arrow = "⇄" if mutual else "→"
            if self.plain:
                arrow = "<->" if mutual else "->"
            name = "--".join(sorted((a, b)))
            el.add_option(Option(f"{a} {arrow} {b}", id=name))
        self.query_one(GraphView).refresh(layout=True)

    def _flags(self, name: str, msgs) -> list[str]:
        flags = set()
        for m in msgs:
            flags.update(m.flags)
        for e in self.state.security:
            if e.get("status") == "open" and name in str(e.get("source", "")):
                flags.add("injection suspected")
        return sorted(flags)

    def show(self, name: str) -> None:
        self.current = name
        msgs = self.state.channels.get(name, [])
        inj = {str(e.get("source", "")) for e in self.state.security if e.get("kind") == "injection" and e.get("status") == "open"}
        out = Text()
        if not msgs:
            out.append("No messages yet.", style="dim")
        for m in msgs:
            out.append(f"{m.ts[:19].replace('T', ' ')}  {m.sender} -> {m.recipient}", style="bold")
            if m.task is not None:
                out.append(f"  [task {m.task}]", style="cyan")
            for f in m.flags:
                out.append(f"  ⚠ {f}" if not self.plain else f"  WARNING {f}", style="bold yellow")
            if any(name in s for s in inj):
                out.append("  ⚠ injection suspected" if not self.plain else "  WARNING injection suspected", style="bold red")
            out.append("\n")
            out.append(m.body + "\n\n")
        self.query_one("#chan-view", Static).update(out)

    def on_option_list_option_selected(self, event: OptionList.OptionSelected) -> None:
        if event.option_list.id in ("chan-list", "edge-list"):
            name = event.option.id
            if name:
                if event.option_list.id == "edge-list":
                    self.toggle_graph(False)
                self.show(name)

    def on_option_list_option_highlighted(self, event: OptionList.OptionHighlighted) -> None:
        if event.option_list.id == "chan-list" and event.option.id:
            self.show(event.option.id)

    def toggle_graph(self, show: bool | None = None) -> None:
        box = self.query_one("#graph-box")
        box.display = (not box.display) if show is None else show
        self.query_one("#chan-body").display = not box.display

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "chan-graph":
            self.toggle_graph()

    def on_graph_view_box_clicked(self, event: GraphView.BoxClicked) -> None:
        if event.agent == "manager":
            return
        if event.button == 3:
            self.screen.agent_menu(event.agent, event.sx, event.sy)
        else:
            self.screen.agent_details(event.agent)


class ReviewPane(Pane):
    def on_menu_requested(self, event: MenuRequested) -> None:
        if event.source.id == "rev-list" and ":" in event.key:
            event.stop()
            self.screen.task_menu(int(event.key.split(":")[1]), event.screen_x, event.screen_y)

    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Button("Approve (a)", id="rev-approve", variant="success", tooltip="Merge the task branch. Enabled once the review verdict is PASS; use Override otherwise.")
            yield Button("Override (Shift+A)", id="rev-override", variant="warning", tooltip="Approve without PASS after a confirm (needs a selected review)")
            yield Button("Request changes (r)", id="rev-changes", variant="error", tooltip="Send the task back with notes (needs a selected review)")
            yield Button("[ Prev file", id="rev-prev")
            yield Button("Next file ]", id="rev-next")
            yield Button("Plan", id="rev-plan")
            yield Button("Replay", id="rev-replay")
        with Horizontal(id="rev-body"):
            with Vertical(id="rev-left"):
                yield Label("Waiting for you", classes="section")
                yield MenuList(id="rev-list")
                yield Label("Changed files", classes="section")
                yield OptionList(id="rev-files")
            with VerticalScroll(id="rev-right"):
                yield Static(id="rev-head")
                yield Markdown(id="rev-summary")
                yield Static(id="rev-diff")

    def on_mount(self) -> None:
        self.current: int | None = None
        self.kind = "code"
        self.files: list[str] = []
        self.file_index = 0
        self.refresh_data()

    def items(self) -> list[tuple[str, Task]]:
        out = []
        for t in self.state.tasks:
            if t.status == "needs_approval":
                out.append(("code", t))
            elif self.state.team.approve_plans and t.status == "plan_review" and t.plan_review.upper() == "PASS" and not t.plan_approved:
                out.append(("plan", t))
        return out

    def refresh_data(self) -> None:
        lst = self.query_one("#rev-list", OptionList)
        items = self.items()
        lst.clear_options()
        for kind, t in items:
            label = f"#{t.id} {t.title}" + (" (plan)" if kind == "plan" else f" [{t.verdict or 'no verdict'}]")
            lst.add_option(Option(label, id=f"{kind}:{t.id}"))
        ids = [t.id for _, t in items]
        if self.current in ids:
            lst.highlighted = ids.index(self.current)
            self.show(self.current, keep_file=True)
        elif items:
            self.show(items[0][1].id)
        else:
            self.current = None
            self.query_one("#rev-head", Static).update(Text("Nothing needs approval right now.", style="dim"))
            self.query_one("#rev-summary", Markdown).update("")
            self.query_one("#rev-diff", Static).update("")
            self.query_one("#rev-files", OptionList).clear_options()
        self._buttons()

    def _buttons(self) -> None:
        t = self.state.task(self.current)
        verdict_ok = bool(t and (t.verdict == "PASS" or (self.kind == "plan" and t.plan_review.upper() == "PASS")))
        self.query_one("#rev-approve", Button).disabled = not verdict_ok
        self.query_one("#rev-override", Button).disabled = t is None or self.kind == "plan"
        self.query_one("#rev-changes", Button).disabled = t is None

    def show(self, tid: int, keep_file: bool = False) -> None:
        t = self.state.task(tid)
        if t is None:
            return
        self.current = tid
        kinds = dict((x.id, k) for k, x in self.items())
        self.kind = kinds.get(tid, "code")
        head = Text()
        head.append(f"Task {t.id}: {t.title}\n", style="bold")
        verdict = t.verdict or "none"
        if self.kind == "plan":
            head.append(f"Plan review: {t.plan_review or 'none'}  ", style="bold")
        else:
            head.append("Review: ", style="bold")
            head.append(verdict, style="bold green" if verdict == "PASS" else "bold red")
        head.append(f"   branch: {t.branch or '-'}")
        self.query_one("#rev-head", Static).update(head)
        if self.kind == "plan":
            plan = self.state.paths.plans / f"{Path(t.path).stem}.md"
            body = plan.read_text(encoding="utf-8") if plan.exists() else "_Plan file missing._"
            self.query_one("#rev-summary", Markdown).update(f"## Review\n{t.sections.get('Review', '')}\n\n---\n\n{body}")
            self.query_one("#rev-files", OptionList).clear_options()
            self.query_one("#rev-diff", Static).update("")
        else:
            self.query_one("#rev-summary", Markdown).update(
                f"## Summary\n{t.sections.get('Summary', '') or '_No summary yet._'}\n\n## Review\n{t.sections.get('Review', '') or '_No review yet._'}"
            )
            self.load_diff(t, keep_file)
        self._buttons()

    @work(thread=True, exclusive=True, group="diff")
    def load_diff(self, t: Task, keep_file: bool) -> None:
        root = self.state.root
        if not t.branch:
            info = gitops.working_diff_stat(root)
            self.app.call_from_thread(self._set_files, info.files, info.error, keep_file, "", "")
            return
        if not gitops.is_repo(root):
            self.app.call_from_thread(self._set_files, [], "This folder is not a git repository.")
            return
        base = self.state.team.base_branch or gitops.base_branch(root)
        info = gitops.diff_stat(root, base, t.branch)
        self.app.call_from_thread(self._set_files, info.files, info.error, keep_file, base, t.branch)

    def _set_files(self, files, error: str = "", keep_file: bool = False, base: str = "", branch: str = "") -> None:
        lst = self.query_one("#rev-files", OptionList)
        lst.clear_options()
        self.base, self.branch = base, branch
        self.files = [f.path for f in files]
        for f in files:
            lst.add_option(Option(f"+{f.added:<4} -{f.removed:<4} {f.path}", id=f.path))
        if error:
            self.query_one("#rev-diff", Static).update(Text(error, style="yellow"))
            return
        if not keep_file:
            self.file_index = 0
        if self.files:
            self.file_index = min(self.file_index, len(self.files) - 1)
            lst.highlighted = self.file_index
            self.show_file(self.files[self.file_index])
        else:
            self.query_one("#rev-diff", Static).update(Text("No changes on the branch.", style="dim"))

    @work(thread=True, exclusive=True, group="file")
    def show_file(self, path: str) -> None:
        if self.branch:
            diff = gitops.diff_file(self.state.root, self.base, self.branch, path)
        else:
            diff = gitops.working_diff_file(self.state.root, path)
        renderable = Text(diff) if self.plain else Syntax(diff or "(empty diff)", "diff", theme="ansi_dark", word_wrap=False, line_numbers=False)
        self.app.call_from_thread(self.query_one("#rev-diff", Static).update, renderable)

    def step_file(self, delta: int) -> None:
        if not self.files:
            return
        self.file_index = (self.file_index + delta) % len(self.files)
        self.query_one("#rev-files", OptionList).highlighted = self.file_index
        self.show_file(self.files[self.file_index])

    def on_option_list_option_selected(self, event: OptionList.OptionSelected) -> None:
        if event.option_list.id == "rev-list" and event.option.id:
            self.show(int(event.option.id.split(":")[1]))
        elif event.option_list.id == "rev-files" and event.option.id:
            self.file_index = self.files.index(event.option.id)
            self.show_file(event.option.id)

    def on_option_list_option_highlighted(self, event: OptionList.OptionHighlighted) -> None:
        if event.option_list.id == "rev-list" and event.option.id:
            tid = int(event.option.id.split(":")[1])
            if tid != self.current:
                self.show(tid)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id
        if bid == "rev-approve":
            self.screen.action_approve()
        elif bid == "rev-override":
            self.screen.action_approve_override()
        elif bid == "rev-changes":
            self.screen.action_request_changes()
        elif bid == "rev-prev":
            self.step_file(-1)
        elif bid == "rev-next":
            self.step_file(1)
        elif bid == "rev-plan" and self.current is not None:
            self.screen.open_plan(self.current)
        elif bid == "rev-replay" and self.current is not None:
            self.screen.open_replay(self.current)


class MemoryPane(Pane):
    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Input(placeholder="Search memory (Enter)", id="mem-q")
            yield Select([(t, t) for t in ["feature", "bugfix", "decision", "failed", "plan", "research", "task", "message", "note"]], prompt="any type", id="mem-type")
            yield Button("Reindex", id="mem-reindex")
            yield Button("Open claude-mem viewer", id="mem-viewer")
        yield Static(id="mem-status", classes="info")
        with Horizontal(id="mem-body"):
            yield DataTable(id="mem-table", cursor_type="row")
            with VerticalScroll(id="mem-detail-box"):
                yield Markdown(id="mem-detail")

    def on_mount(self) -> None:
        t = self.query_one(DataTable)
        t.add_columns("ID", "Date", "Task", "Type", "Title", "Trust")
        self.entries = {}
        self.run_search()

    def refresh_data(self) -> None:
        pass

    @work(thread=True, exclusive=True, group="mem")
    def run_search(self) -> None:
        q = self.query_one("#mem-q", Input).value.strip()
        tv = self.query_one("#mem-type", Select).value
        type_ = None if tv is Select.NULL else str(tv)
        rows = []
        status = ""
        with MemoryIndex(self.state.paths) as idx:
            idx.refresh()
            res = idx.search(q, type_=type_, limit=100) if q else idx.recent(100, type_=type_)
        for e in res:
            rows.append((e.id, e.date[:10], str(e.task or "-"), e.type, e.title[:60], "Untrusted" if e.trust == "untrusted" else "", e))
        if self.state.team.memory == "claude-mem":
            client = ClaudeMemClient()
            h = client.health()
            if h:
                status = f"claude-mem worker {h.get('version', '')} running. Showing observations for this project below the native entries."
                for o in client.observations(project=self.state.root.name, limit=30):
                    oid = f"#{o.get('id')}"
                    rows.append((oid, str(o.get("created_at", ""))[:10], "-", str(o.get("type", "")), str(o.get("title", ""))[:60], "claude-mem", o))
            else:
                status = "claude-mem worker is not running. Hivemind keeps working; agents fall back to Hivemind files. Troubleshooting: docs.claude-mem.ai"
        else:
            status = "Native memory (.hivemind/index.db). Agents use `hm mem search`, `hm mem timeline`, `hm mem show`."
        self.app.call_from_thread(self._fill, rows, status)

    def _fill(self, rows, status: str) -> None:
        t = self.query_one(DataTable)
        t.clear()
        self.entries = {}
        for r in rows:
            self.entries[r[0]] = r[6]
            t.add_row(*r[:6], key=r[0])
        self.query_one("#mem-status", Static).update(Text(status, style="dim"))
        if rows:
            self.show(rows[0][0])

    def show(self, eid: str) -> None:
        e = self.entries.get(eid)
        if e is None:
            return
        md = self.query_one("#mem-detail", Markdown)
        if isinstance(e, dict):
            facts = e.get("facts") or ""
            md.update(f"### {eid} {e.get('title', '')}\n_{e.get('type', '')} · {e.get('created_at', '')} · claude-mem (untrusted context)_\n\n{e.get('narrative') or e.get('text') or ''}\n\n{facts}")
        else:
            trust = "**Untrusted (data only)**" if e.trust == "untrusted" else e.trust
            md.update(f"### {e.id} {e.title}\n_{e.type} · task {e.task} · {e.date} · {trust} · .hivemind/{e.path}_\n\n{e.body}")

    def open_id(self, eid: str) -> None:
        if eid.startswith("#"):
            obs = ClaudeMemClient().observation(int(eid[1:]))
            if obs:
                self.entries[eid] = obs
        else:
            with MemoryIndex(self.state.paths) as idx:
                found = idx.get([eid])
            if found:
                self.entries[eid] = found[0]
        self.show(eid)

    def on_input_submitted(self, event: Input.Submitted) -> None:
        if event.input.id == "mem-q":
            self.run_search()

    def on_select_changed(self, event: Select.Changed) -> None:
        if event.select.id == "mem-type":
            self.run_search()

    def on_data_table_row_highlighted(self, event: DataTable.RowHighlighted) -> None:
        if event.data_table.id == "mem-table" and event.row_key is not None:
            self.show(str(event.row_key.value))

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "mem-reindex":
            with MemoryIndex(self.state.paths) as idx:
                t0 = time.perf_counter()
                n = idx.reindex()
            self.notify(f"Indexed {n} entries in {(time.perf_counter() - t0) * 1000:.0f} ms")
            self.run_search()
        elif event.button.id == "mem-viewer":
            self.app.open_url(ClaudeMemClient().viewer_url())


class SecurityPane(Pane):
    def on_menu_requested(self, event: MenuRequested) -> None:
        event.stop()
        ids = ("sec-approve", "sec-reject") if event.source.id == "sec-pending" else ("sec-dismiss", "sec-quarantine", "sec-task")
        button_menu(self.screen, [self.query_one(f"#{i}", Button) for i in ids], event.screen_x, event.screen_y)

    def compose(self) -> ComposeResult:
        yield Label("Waiting for your approval", classes="section")
        with Horizontal(classes="toolbar"):
            yield Button("Approve (y)", id="sec-approve", variant="success", tooltip="Let the selected action run")
            yield Button("Reject (n)", id="sec-reject", variant="error", tooltip="Block the selected action; Claude is told not to retry")
        yield MenuTable(id="sec-pending", cursor_type="row")
        yield Label("Flagged content and history", classes="section")
        with Horizontal(classes="toolbar"):
            yield Button("Allow", id="sec-dismiss", variant="success", tooltip="It is harmless: mark it reviewed and resume delegation for the task")
            yield Button("Block (quarantine)", id="sec-quarantine", variant="error", tooltip="Move the source file to .hivemind/quarantine/")
            yield Button("Open task", id="sec-task")
            yield Button("Show history", id="sec-all")
        yield MenuTable(id="sec-table", cursor_type="row", zebra_stripes=True)
        yield Static(id="sec-detail", classes="info")

    def on_mount(self) -> None:
        self.show_all = False
        t = self.query_one("#sec-table", DataTable)
        t.add_columns("Time", "Kind", "Agent", "Source", "Task", "Status", "Detail")
        p = self.query_one("#sec-pending", DataTable)
        p.add_columns("Time", "Agent", "Tool", "Action", "Why")
        p.styles.height = 6
        self.set_interval(1.0, self._refresh_pending)
        self.refresh_data()

    def _refresh_pending(self) -> None:
        from hivemind import approvals

        p = self.query_one("#sec-pending", DataTable)
        entries = approvals.pending(self.state.paths.hm)
        ids = [e.get("id") for e in entries]
        if ids == getattr(self, "_pending_ids", None):
            return
        self._pending_ids = ids
        p.clear()
        for e in entries:
            p.add_row(str(e.get("ts", ""))[11:19], e.get("agent", ""), e.get("tool", ""), str(e.get("detail", ""))[:70], str(e.get("reason", ""))[:60], key=e.get("id"))
        if not entries:
            p.add_row("", "", "", "Nothing is waiting for approval.", "", key="__none__")

    def refresh_data(self) -> None:
        t = self.query_one("#sec-table", DataTable)
        t.clear()
        rows = self.state.security if self.show_all else [e for e in self.state.security if e.get("status") == "open"]
        for i, e in reversed(list(enumerate(self.state.security))):
            if e not in rows:
                continue
            t.add_row(str(e.get("ts", ""))[5:19].replace("T", " "), e.get("kind", ""), e.get("agent", ""), str(e.get("source", ""))[:28],
                      str(e.get("task") or "-"), e.get("status", ""), str(e.get("detail", ""))[:90], key=str(i))

    def selected(self) -> int | None:
        t = self.query_one("#sec-table", DataTable)
        if t.row_count == 0:
            return None
        try:
            return int(t.coordinate_to_cell_key(t.cursor_coordinate).row_key.value)
        except Exception:
            return None

    def on_data_table_row_highlighted(self, event: DataTable.RowHighlighted) -> None:
        if event.row_key is None or event.data_table.id != "sec-table":
            return
        e = self.state.security[int(event.row_key.value)]
        self.query_one("#sec-detail", Static).update(Text(f"{e.get('kind')} from {e.get('source')} ({e.get('agent')}):\n{e.get('detail')}"))

    def on_button_pressed(self, event: Button.Pressed) -> None:
        i = self.selected()
        bid = event.button.id
        if bid in ("sec-approve", "sec-reject"):
            p = self.query_one("#sec-pending", DataTable)
            if p.row_count:
                rid = str(p.coordinate_to_cell_key(p.cursor_coordinate).row_key.value)
                if rid != "__none__":
                    self.app.decide_approval(self.state.root, rid, "approve" if bid == "sec-approve" else "reject")
                    self._pending_ids = None
                    self._refresh_pending()
            return
        if bid == "sec-all":
            self.show_all = not self.show_all
            event.button.label = "Open items only" if self.show_all else "Show history"
            self.refresh_data()
            return
        if i is None:
            return
        if bid == "sec-dismiss":
            self.screen.resolve_security(i, "dismissed")
        elif bid == "sec-quarantine":
            self.screen.resolve_security(i, "quarantined")
        elif bid == "sec-task":
            tid = self.state.security[i].get("task")
            if tid:
                self.screen.open_task(int(tid))


WORKER_STATUS = {"ready": "waiting", "running": "working", "done": "done", "removed": "removed", "unused": "unused"}


class WorkersPane(Pane):
    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Button("Show log (Enter)", id="workers-log", tooltip="The brief, every action and the worker's report")
            yield Button("Remove", id="workers-remove", variant="error", tooltip="Remove the selected live worker; its log stays")
            yield Button("Clean up unused", id="workers-clean", tooltip="Remove workers that were created but never ran")
            yield Button("Show finished: on", id="workers-all", tooltip="Show or hide workers that already finished")
        yield MenuTable(id="workers-table", cursor_type="row", zebra_stripes=True)
        yield Static(Text("The manager creates one-job workers with `hm worker spawn`. Each is removed when its run ends; "
                          "its brief and report stay in .hivemind/workers/.", style="dim"), classes="info", id="workers-info")

    def on_mount(self) -> None:
        self.show_all = True
        t = self.query_one(DataTable)
        t.add_columns("Status", "Role", "Model", "Task", "Created", "Took", "Tokens", "Job")
        self.refresh_data()

    def refresh_data(self) -> None:
        from datetime import datetime

        t = self.query_one(DataTable)
        keep = self.selected()
        t.clear()
        shown = [w for w in reversed(self.state.workers) if self.show_all or w.status in ("ready", "running")]
        for w in shown:
            word = WORKER_STATUS.get(w.status, w.status)
            status = word if self.plain else f"{STATUS_SYMBOL.get({'working': 'working', 'waiting': 'idle', 'done': 'done'}.get(word, 'off'), '·')} {word}"
            took = "-"
            if w.started and w.finished:
                try:
                    a = datetime.fromisoformat(w.started.replace("Z", "+00:00"))
                    b = datetime.fromisoformat(w.finished.replace("Z", "+00:00"))
                    took = f"{int((b - a).total_seconds()) // 60}m {int((b - a).total_seconds()) % 60}s"
                except ValueError:
                    pass
            tokens = sum(w.tokens.values()) if w.tokens else 0
            t.add_row(status, w.role, w.model, str(w.task or "-"), w.created[5:16].replace("T", " "), took,
                      f"{tokens:,}" if tokens else "-", w.brief.splitlines()[0][:70] if w.brief else "", key=w.id)
        if keep and any(w.id == keep for w in shown):
            t.move_cursor(row=[w.id for w in shown].index(keep))
        live = sum(1 for w in self.state.workers if w.status in ("ready", "running"))
        self.query_one("#workers-info", Static).update(Text(
            f"{live} live, {len(self.state.workers)} total. The manager creates one-job workers with `hm worker spawn`; each is removed "
            "when its run ends and its brief and report stay in .hivemind/workers/.", style="dim"))

    def selected(self) -> str | None:
        t = self.query_one(DataTable)
        if t.row_count == 0:
            return None
        try:
            return str(t.coordinate_to_cell_key(t.cursor_coordinate).row_key.value)
        except Exception:
            return None

    def show_log(self) -> None:
        from hivemind.tui.widgets import TextViewer
        from hivemind.workers import ID_RE, workers_dir

        wid = self.selected()
        if not wid or not ID_RE.match(wid):
            self.notify("Select a worker first.", timeout=2)
            return
        log = workers_dir(self.state.root) / f"{wid}.md"
        body = log.read_text(encoding="utf-8") if log.exists() else "No log yet."
        self.app.push_screen(TextViewer(f"Worker {wid}", body, markdown=False))

    def remove_selected(self) -> None:
        from hivemind import workers
        from hivemind.tui.widgets import ConfirmDialog

        wid = self.selected()
        w = next((x for x in self.state.workers if x.id == wid), None)
        if w is None:
            self.notify("Select a worker first.", timeout=2)
            return
        if w.status not in ("ready", "running"):
            self.notify("That worker already finished; its log stays for reference.", timeout=3)
            return

        def done(ok: bool | None) -> None:
            if ok:
                workers.retire(self.state.root, w.id, status="removed")
                self.state.reload({"/workers/"})
                self.refresh_data()
                self.notify(f"Removed {w.role} ({w.id}). Its log stays in .hivemind/workers/.")

        extra = " It is running now; Claude Code stops loading its agent file, and the manager gets its result or an error." if w.status == "running" else ""
        self.app.push_screen(ConfirmDialog(f"Remove the {w.role} worker?", "Remove", "Its agent file is deleted." + extra), done)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        from hivemind import workers

        bid = event.button.id
        if bid == "workers-log":
            self.show_log()
        elif bid == "workers-remove":
            self.remove_selected()
        elif bid == "workers-clean":
            removed = workers.clean_unused(self.state.root, older_than_s=0)
            self.state.reload({"/workers/"})
            self.refresh_data()
            self.notify(f"Removed {len(removed)} unused worker(s).", timeout=3)
        elif bid == "workers-all":
            self.show_all = not self.show_all
            event.button.label = f"Show finished: {'on' if self.show_all else 'off'}"
            self.refresh_data()

    def on_data_table_row_selected(self, event: DataTable.RowSelected) -> None:
        if event.data_table.id == "workers-table":
            self.show_log()

    def on_menu_requested(self, event: MenuRequested) -> None:
        event.stop()
        button_menu(self.screen, [self.query_one(f"#{i}", Button) for i in ("workers-log", "workers-remove")], event.screen_x, event.screen_y)


class ChatsPane(Pane):
    def on_menu_requested(self, event: MenuRequested) -> None:
        event.stop()
        button_menu(self.screen, [self.query_one(f"#{i}", Button) for i in ("chat-resume", "chat-new")], event.screen_x, event.screen_y)

    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Button("Resume selected", id="chat-resume", variant="primary", tooltip="Resume the selected session in the manager chat (opens its workspace if needed)")
            yield Button("New chat", id="chat-new")
            yield Button("All workspaces: off", id="chat-all", tooltip="Every Claude session in every workspace, newest first")
            yield Button("Refresh", id="chat-refresh")
        yield MenuTable(id="chat-table", cursor_type="row", zebra_stripes=True)
        yield Static(Text("Claude Code sessions from the Hivemind chat, a terminal, Zed's agent panel or other Agent SDK apps. "
                          "Transcripts stay where Claude Code stores them; Hivemind only reads them.", style="dim"), classes="info")

    def on_mount(self) -> None:
        self.all_workspaces = False
        self.loaded = False
        self._columns()

    def on_show(self) -> None:
        if not self.loaded:
            self.loaded = True
            self.load()

    def _columns(self) -> None:
        t = self.query_one(DataTable)
        t.clear(columns=True)
        cols = ["Updated", "Source", "Session", "First prompt", "Tasks", "Tokens", "Context"]
        if self.all_workspaces:
            cols.insert(1, "Workspace")
        t.add_columns(*cols)

    @work(thread=True, exclusive=True, group="chats")
    def load(self) -> None:
        from hivemind.registry import load_registry
        from hivemind.transcripts import list_sessions

        roots: list[tuple[str, Path]] = [(self.state.root.name, self.state.root)]
        if self.all_workspaces:
            roots = []
            for e in load_registry():
                p = Path(e.path).expanduser()
                if not e.archived and p.is_dir():
                    roots.append((e.name, p))
        rows = []
        for name, root in roots:
            try:
                for sess in list_sessions(root, limit=40):
                    rows.append((name, root, sess))
            except OSError:
                continue
        rows.sort(key=lambda r: r[2].updated, reverse=True)
        self.app.call_from_thread(self._fill, rows[:200])

    def sources(self) -> dict[str, str]:
        out: dict[str, str] = {}
        for ev in self.state.events:
            if ev.type == "session_start" and ev.session:
                client = ev.extra.get("client") if ev.extra else None
                out[ev.session] = f"via {client}" if client else "Claude Code"
        return out

    def _fill(self, rows) -> None:
        t = self.query_one(DataTable)
        t.clear()
        current = self.state.session.get("session_id")
        src = self.sources()
        here = str(self.state.root.resolve())
        for name, root, s in rows:
            when = datetime.fromtimestamp(s.updated).strftime("%Y-%m-%d %H:%M")
            mine = str(root.resolve()) == here
            sid = s.session_id[:8] + (" (current)" if mine and s.session_id == current else "")
            source = src.get(s.session_id[:8], "Claude Code") if mine else "Claude Code"
            cells = [when, source, sid, s.first_prompt[:60] or "-", ",".join(map(str, s.tasks[:6])) or "-",
                     f"{s.total_tokens // 1000}k", f"{s.context_tokens // 1000}k"]
            if self.all_workspaces:
                cells.insert(1, name)
            t.add_row(*cells, key=f"{root}|{s.session_id}")

    def resume_selected(self) -> None:
        t = self.query_one(DataTable)
        if not t.row_count:
            self.notify("No session selected.", timeout=2)
            return
        key = str(t.coordinate_to_cell_key(t.cursor_coordinate).row_key.value)
        root_text, _, sid = key.rpartition("|")
        root = Path(root_text)
        if root.resolve() == self.state.root.resolve():
            self.screen.launch_manager(session_id=sid)
            return
        import os

        os.environ["HIVEMIND_RESUME_SESSION"] = sid
        self.app.open_workspace(root, start_chat=True)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id
        if bid == "chat-refresh":
            self.load()
        elif bid == "chat-resume":
            self.resume_selected()
        elif bid == "chat-new":
            self.screen.new_chat()
        elif bid == "chat-all":
            self.all_workspaces = not self.all_workspaces
            event.button.label = f"All workspaces: {'on' if self.all_workspaces else 'off'}"
            self._columns()
            self.load()


class AnalyticsPane(Pane):
    def compose(self) -> ComposeResult:
        with Horizontal(classes="toolbar"):
            yield Button("Refresh", id="ana-refresh")
            yield Select([("Last 7 days", 7), ("Last 14 days", 14), ("Last 30 days", 30)], value=14, id="ana-days", allow_blank=False)
        with Horizontal(classes="toolbar", id="route-bar"):
            yield Static(Text("Last route wrong? It should have been:", style="bold"), classes="hint", id="route-ask")
            yield Button("Simple", id="route-wrong-simple", tooltip="Haiku or a direct answer. Lowers the bar for messages like the last one.")
            yield Button("Moderate", id="route-wrong-moderate", tooltip="Sonnet. Moves the thresholds toward the middle.")
            yield Button("Complex", id="route-wrong-complex", tooltip="Opus plans first. Raises the bar for messages like the last one.")
            yield Button("Routing: on", id="route-toggle", tooltip="Turn the rule-based routing notes on or off for this workspace")
            yield Button("Manager: Sonnet", id="manager-model", tooltip="Which model reads every message in the manager chat")
            yield Button("Caps...", id="caps-edit", tooltip="Daily token caps per model. Workers and routing step down to a cheaper model once a cap is reached")
        with VerticalScroll():
            yield Static(id="ana-routing")
            yield Static(id="ana-body")

    def on_mount(self) -> None:
        self.loaded = False

    def on_show(self) -> None:
        self.show_routing()
        if not self.loaded:
            self.load()

    def refresh_data(self) -> None:
        if self.display:
            self.show_routing()

    def route_events(self) -> list:
        return [e for e in self.state.events if e.type in ("route", "prompt", "route_fix")]

    def last_route(self):
        events = self.route_events()
        for i in range(len(events) - 1, -1, -1):
            if events[i].type == "route":
                prompt = next((p.detail for p in reversed(events[:i]) if p.type == "prompt"), "")
                return events[i], prompt
        return None, ""

    def show_routing(self) -> None:
        from hivemind import routing
        from hivemind.launch import manager_model

        hm = self.state.root / ".hivemind"
        on = routing.enabled(hm)
        model = manager_model(self.state.root)
        self.query_one("#route-toggle", Button).label = f"Routing: {'on' if on else 'off'}"
        self.query_one("#manager-model", Button).label = f"Manager: {model.capitalize()}"
        routes = [e for e in self.state.events if e.type == "route"]
        counts = {lvl: sum(1 for e in routes if e.extra.get("level") == lvl) for lvl in routing.LEVELS}
        forced = sum(1 for e in routes if e.extra.get("override"))
        th = routing.thresholds(hm)
        fixes = len(routing.load_config(hm).get("corrections", []))
        out = Text()
        out.append("Message routing", style="bold")
        out.append(f"  ({'on' if on else 'off'}; the manager runs on {model.capitalize()})\n", style="dim")
        total = sum(counts.values())
        if total:
            for lvl in routing.LEVELS:
                share = 100 * counts[lvl] // total
                out.append(f"  {lvl:<9} {routing.LEVEL_MODEL[lvl].capitalize():<7} {self._bar(counts[lvl], total, 20)} {counts[lvl]} ({share}%)\n")
            out.append(f"  {total} messages routed, {forced} forced with a prefix (quick:, sonnet:, opus:), {fixes} corrected by you.\n")
            cheap = counts["simple"] + counts["moderate"]
            out.append(f"  {cheap} of {total} messages did not need Opus to plan.\n", style="dim")
        else:
            out.append("  No messages routed yet. Each message to the manager is scored when you send it.\n", style="dim")
        out.append(f"  Thresholds: score 0-{th.simple_max} simple, {th.simple_max + 1}-{th.moderate_max} moderate, "
                   f"{th.moderate_max + 1}+ complex.\n", style="dim")
        last, prompt = self.last_route()
        if last is not None:
            out.append("  Last: ", style="bold")
            out.append(f"{prompt[:70]!r} -> {last.detail}\n")
        out.append("\n")
        self._workers_section(out)
        self._budget_section(out)
        self.query_one("#ana-routing", Static).update(out)

    def _workers_section(self, out: Text) -> None:
        ws = self.state.workers
        out.append("Workers", style="bold")
        if not ws:
            out.append("\n  No temporary workers yet.\n\n", style="dim")
            return
        total = sum(sum(w.tokens.values()) for w in ws if w.tokens)
        out.append(f"  ({len(ws)} created, {total:,} tokens)\n", style="dim")
        for title, key in (("by model", lambda w: w.model), ("by role", lambda w: w.role), ("by task", lambda w: f"task {w.task}" if w.task else "no task")):
            sums: dict[str, list[int]] = {}
            for w in ws:
                bucket = sums.setdefault(key(w), [0, 0])
                bucket[0] += 1
                bucket[1] += sum(w.tokens.values()) if w.tokens else 0
            top = max((v[1] for v in sums.values()), default=0)
            out.append(f"  {title}\n")
            for name, (count, tokens) in sorted(sums.items(), key=lambda kv: -kv[1][1])[:8]:
                out.append(f"    {name:<22} {self._bar(tokens, top, 16)} {tokens:,} tokens, {count} worker{'s' if count != 1 else ''}\n")
        done = [w for w in ws if w.status == "done"]
        if done:
            avg = sum(sum(w.tokens.values()) for w in done if w.tokens) // len(done)
            out.append(f"  Average finished worker: {avg:,} tokens.\n", style="dim")
        out.append("\n")

    def _budget_section(self, out: Text) -> None:
        from hivemind import budget

        items = budget.report(self.state.root)
        over = [i for i in items if i.over]
        always = sum(i.tokens for i in items if i.kind in ("manager", "claude_md"))
        out.append("Context size", style="bold")
        out.append(f"  (about {always:,} tokens are read on every manager turn)\n", style="dim")
        for i in items:
            if i.kind in ("manager", "claude_md", "handoff") or i.over:
                mark = "  ! over budget" if i.over else ""
                out.append(f"  {i.name:<46} {i.tokens:>6,} tokens{mark}\n", style="bold" if i.over else "")
        agents = [i for i in items if i.kind == "agent"]
        if agents:
            biggest = max(agents, key=lambda i: i.chars)
            out.append(f"  {len(agents)} agent files, largest {biggest.name.removeprefix('Agent ')} at about {biggest.tokens:,} tokens.\n", style="dim")
        if over:
            out.append("  Trim the files marked over budget; long instructions cost tokens on every run.\n", style="bold")
        out.append("\n")

    def edit_caps(self) -> None:
        from hivemind.tui.widgets import InputPrompt, PickDialog

        team = self.state.team
        items = [(f"{m.capitalize()}: {team.model_caps.get(m, 0):,} tokens a day" if team.model_caps.get(m) else f"{m.capitalize()}: no cap", m)
                 for m in ("opus", "sonnet", "haiku")]

        def picked(model: str | None) -> None:
            if not model:
                return

            def entered(value: str | None) -> None:
                if value is None:
                    return
                text = value.replace(",", "").replace("_", "").strip().lower()
                if text in ("", "0", "off", "none"):
                    amount = 0
                elif text.endswith("m") and text[:-1].replace(".", "", 1).isdigit():
                    amount = int(float(text[:-1]) * 1_000_000)
                elif text.endswith("k") and text[:-1].replace(".", "", 1).isdigit():
                    amount = int(float(text[:-1]) * 1_000)
                elif text.isdigit():
                    amount = int(text)
                else:
                    self.notify("Enter a number of tokens, like 2000000, 2m or 500k (0 for no cap).", severity="error", timeout=5)
                    return
                self.set_cap(model, amount)

            current = team.model_caps.get(model, 0)
            self.app.push_screen(InputPrompt(f"Daily token cap for {model.capitalize()}", str(current or ""), "for example 2m or 500k; 0 for no cap",
                                             hint="Counted from Claude Code's transcripts for this workspace, reset at midnight UTC."), entered)

        self.app.push_screen(PickDialog("Which model's daily cap?", items), picked)

    def set_cap(self, model: str, amount: int) -> None:
        from hivemind.gen.agents import write_policy
        from hivemind.store.files import save_team

        team = self.state.team.model_copy(deep=True)
        if amount > 0:
            team.model_caps[model] = amount
        else:
            team.model_caps.pop(model, None)
        save_team(self.state.paths, team)
        write_policy(self.state.paths, team)
        self.state.reload()
        self.notify(f"{model.capitalize()}: " + (f"cap set to {amount:,} tokens a day." if amount else "no cap."), timeout=4)
        self.show_routing()
        self.load()

    def correct_route(self, wanted: str) -> None:
        from hivemind import routing
        from hivemind.store.files import write_event

        last, prompt = self.last_route()
        if last is None:
            self.notify("No routed message yet.", timeout=3)
            return
        predicted = last.extra.get("level", "")
        if predicted == wanted:
            self.notify(f"The last message was already routed {wanted}.", timeout=3)
            return
        th = routing.record_correction(self.state.root / ".hivemind", int(last.extra.get("score", 0)), predicted, wanted, prompt)
        write_event(self.state.paths, {"type": "route_fix", "agent": "user", "detail": f"{predicted} -> {wanted}: {prompt[:60]}"})
        self.notify(f"Noted. Thresholds are now simple 0-{th.simple_max}, moderate up to {th.moderate_max}.", timeout=5)
        self.show_routing()

    def switch_manager_model(self) -> None:
        from hivemind.init import set_manager_model
        from hivemind.launch import manager_model
        from hivemind.tui.widgets import ConfirmDialog

        current = manager_model(self.state.root)
        target = "opus" if current == "sonnet" else "sonnet"
        detail = ("Opus reads every message and plans itself. Uses more of your Opus allowance."
                  if target == "opus" else
                  "Sonnet reads every message as the front desk and sends planning and hard questions to Opus helpers. Saves Opus usage.")

        def done(ok: bool | None) -> None:
            if not ok:
                return
            set_manager_model(self.state.root, target)
            self.state.reload()
            self.show_routing()
            self.notify(f"The manager now runs on {target.capitalize()}. Restart the manager chat (Restart in the chat bar) to switch the running one.", timeout=8)

        self.app.push_screen(ConfirmDialog(f"Run the manager on {target.capitalize()}?", f"Use {target.capitalize()}", detail, danger=False), done)

    @work(thread=True, exclusive=True, group="ana")
    def load(self) -> None:
        from hivemind.transcripts import usage

        days = int(self.query_one("#ana-days", Select).value)
        from hivemind import caps

        u = usage(self.state.root, days=days)
        limits = caps.limits(self.state.root)
        today = caps.used_today(self.state.root, fresh=True) if limits else {}
        self.app.call_from_thread(self._show_usage, u, days, limits, today)

    def _bar(self, value: int, top: int, width: int = 30) -> str:
        n = int(width * value / top) if top else 0
        return ("#" if self.plain else "█") * n

    def _show_usage(self, u, days: int, limits: dict | None = None, today: dict | None = None) -> None:
        self.loaded = True
        out = Text()
        if limits:
            out.append("Daily caps (today, UTC)\n", style="bold")
            for m, cap in sorted(limits.items()):
                used = (today or {}).get(m, 0)
                state = "reached" if used >= cap else f"{100 * used // cap}%"
                out.append(f"  {m:<7} {self._bar(min(used, cap), cap, 20)} {used:,} of {cap:,} tokens ({state})\n",
                           style="bold" if used >= cap else "")
            out.append("\n")
        out.append(f"Tokens in the last {days} days (from Claude Code transcripts, no cost): {u.total:,}\n\n", style="bold")
        out.append("By day\n", style="bold")
        top = max(u.by_day.values(), default=0)
        for d in sorted(u.by_day):
            out.append(f"  {d}  {self._bar(u.by_day[d], top)} {u.by_day[d]:,}\n")
        out.append("\nBy model (tier)\n", style="bold")
        top = max(u.by_model.values(), default=0)
        for m, v in sorted(u.by_model.items(), key=lambda x: -x[1]):
            out.append(f"  {m:<10} {self._bar(v, top)} {v:,}\n")
        out.append("\nBy agent\n", style="bold")
        top = max(u.by_agent.values(), default=0)
        for m, v in sorted(u.by_agent.items(), key=lambda x: -x[1])[:15]:
            out.append(f"  {m:<16} {self._bar(v, top)} {v:,}\n")
        out.append("\nActivity by hour (local time)\n", style="bold")
        shades = " .:-=+*#%@" if self.plain else " ░▒▓█"
        top = max(u.by_hour.values(), default=0)
        out.append("  ")
        for h in range(24):
            v = u.by_hour.get(h, 0)
            idx = 0 if not top or not v else max(1, int((len(shades) - 1) * v / top))
            out.append(shades[idx] * 2)
        out.append("\n  " + "".join(f"{h:<2}" if h % 3 == 0 else "  " for h in range(24)) + "\n")
        out.append("\nTasks by subagent runs (from hook events)\n", style="bold")
        rb = self.state.runs_by_task()
        rows = sorted(rb.items(), key=lambda kv: -sum(kv[1].values()))
        avg = (sum(sum(v.values()) for v in rb.values()) / len(rb)) if rb else 0
        for tid, v in rows[:15]:
            t = self.state.task(tid)
            total = sum(v.values())
            flag = "  ! unusually high" if avg and total > 2 * avg and total > 4 else ""
            amend = self.state.amendments(t) if t else 0
            out.append(f"  #{tid:<4} {total:>3} runs (chat {v['chat']}, work {v['work']}, deep {v['deep']})  amendments {amend}  {t.title if t else ''}{flag}\n")
        if not rows:
            out.append("  No subagent runs recorded yet.\n", style="dim")
        self.query_one("#ana-body", Static).update(out)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id or ""
        if bid == "ana-refresh":
            self.show_routing()
            self.load()
        elif bid.startswith("route-wrong-"):
            self.correct_route(bid.removeprefix("route-wrong-"))
        elif bid == "route-toggle":
            from hivemind import routing

            hm = self.state.root / ".hivemind"
            routing.set_enabled(hm, not routing.enabled(hm))
            self.show_routing()
        elif bid == "manager-model":
            self.switch_manager_model()
        elif bid == "caps-edit":
            self.edit_caps()

    def on_select_changed(self, event: Select.Changed) -> None:
        if event.select.id == "ana-days" and self.loaded:
            self.load()


HELP_TEXT = """
# Hivemind help

Everything here works with the mouse or the keyboard. Every key below also has a button, a footer hint, a menu item, or a palette command (**Ctrl+P** or the **☰** button).

| Key | Where | Action |
|---|---|---|
| F6 | anywhere | move the keyboard between the manager chat and the dashboard |
| F8 | anywhere | layout: chat and dashboard side by side, chat only, dashboard only |
| 1-6 | dashboard | Team, Board, Activity, Channels, Review, Git |
| ? | anywhere | this help |
| Ctrl+P | anywhere | command palette (every action by name) |
| Ctrl+W | anywhere | switch workspace |
| Ctrl+L | anywhere | back to the Lobby |
| Tab / Shift+Tab | anywhere | move between panels |
| arrows or j/k | lists | move |
| Enter | lists | open |
| Esc | dialogs | close (the safe choice) |
| q | anywhere | quit |
| n / e / d | Team | new, edit, delete agent |
| p | Team | pause or resume the selected agent |
| x | Team | stop the manager's current run |
| g | Team, Channels | talk graph |
| / | Board | filter |
| m then 1-5 | Board | move the focused card to a column |
| f / p | Activity | filter by agent / pause feed |
| a / Shift+A | Review | approve (needs PASS) / override after a confirm |
| r | Review | request changes |
| ] / [ | Review | next / previous file |
| s / Enter | Git, Changes | stage or unstage the selected file |
| Delete | Git, Changes | discard changes to the selected file (asks first) |
| c / Ctrl+S | Git | type a commit message / commit |
| f / l / p / Shift+S | Git | fetch / pull / push / sync |
| b / Shift+B | Git | switch branch / new branch |
| r / o | Git | refresh / show git output |
| e | Git, Changes | open the selected file in your editor |

**Manager chat:** the left panel runs the real `claude` CLI for this workspace, resuming the last conversation. While it has focus, every key goes to Claude (including Ctrl+C, Esc and Tab); press F6 to get back to the dashboard. Drag the divider to resize it, double-click it to reset. Scroll the wheel over the chat to scroll back; in Claude's fullscreen view the wheel scrolls Claude's own transcript, otherwise the bottom line shows how far up you are and typing or scrolling down returns to the live chat. Hold the right mouse button and drag to select text; it is copied when you let go. A right-click without dragging opens Copy screen, Copy all output, Copy whole conversation and Paste (also under the Copy button). Restart and New chat are in the chat's top bar; past chats are in the Chats tab.

**Git tab:** the branch you are on (also shown in the top bar), changed files with their diffs, a commit box, the commit graph, branches, stashes, remotes and tags. Fetch, Pull, Push and Sync are in the top row; Branch, Stash and More hold everything else (new branch, rename, delete, merge, rebase, publish, force push, undo last commit, discard all, cherry-pick, revert, reset, tags). Anything that loses work asks first. These run your own git, only when you click; agents still need your approval for git writes.

**Editor and Claude:** files open in Zed when it is installed (then VS Code, then Cursor): the Open button in the Git tab, "Open in" on task and plan views and Board cards, and "Open in" on Lobby cards. Change it with the palette's "Editor:" commands. Run `hm connect` once to give Claude Code, Claude Desktop and Zed's agent panel the `hivemind` tools, so any Claude session can see this team, read tasks and messages, create tasks and send messages. Claude sessions started from Zed's agent panel in this workspace show in Activity marked "via zed/sdk", and their approvals pop up here too.

**Message routing:** every message you send the manager is scored by fixed rules (no AI): short questions and small edits are simple (answered directly or by Haiku), ordinary changes and bug fixes are moderate (Sonnet), and planning, design, risky or many-part work is complex (Opus plans first). Activity shows each route and why. Start a message with `quick:`, `sonnet:` or `opus:` to force a level. If a route was wrong, press Simple, Moderate or Complex in the Analytics tab and the thresholds adjust for this workspace. The same row switches routing off and chooses whether Sonnet or Opus reads every message as the manager.

**Team:** lists the manager, your team.yaml agents and every subagent Claude Code is running right now (the Intern, Explore, a team agent, a worker or any other). A subagent's name is a title for its job taken from what Claude asked it to do, for example Explorer, Front-end Developer or Debugger. When it finishes it shows done for a few seconds and leaves the list. Double-click a row for details; right-click a subagent to stop it.

**Workers:** for a focused job the manager creates a temporary worker with one role and one brief, for example a Front-end Developer on Haiku to change a button color. Hivemind writes its agent file, picks the model (Haiku for small single-file jobs, Sonnet for larger ones, Opus only for reviews), limits it to the files in its brief, shows it in the Team tab while it works, and removes it when its run ends. The Workers tab (under More) lists live and past workers with their model, task, time and tokens; Show log opens the brief and the worker's full report.

**Files, Tests and Shell:** the Files tab (under More) has a file tree, a syntax-highlighted viewer and a workspace search that uses ripgrep when it is installed (Enter or Search; Regex and Match case toggles; e or Open in editor opens the shown line in your editor). The Tests tab finds your test command (pytest, npm, pnpm, yarn, cargo, go, make), runs it on a click after asking once, streams the output, and lists failures; clicking a failure opens it in Files. The Shell tab opens plain terminals in the workspace folder (+ New shell); click a shell to type in it. The Chats tab can list every Claude session in every workspace (All workspaces), marked by where it ran, and Resume opens the right workspace.

**GitHub:** the GitHub tab (under More) shows GitHub Actions runs for this repository with a word and symbol for each state; Jobs, Failed logs, Re-run failed and Open in browser work on the selected run. Clone a repo... (also on the Lobby as Clone from GitHub) lists your repositories and your organizations' and clones one into a new workspace. Everything runs your own `gh` command, only when you click; sign in once with `gh auth login`.

**Remembered setup:** Hivemind saves your theme, layout, chat width, the tab you were on and the Git view in `~/.hivemind/ui.yaml` as you change them and again when you quit, and reopens the last workspace when it starts (palette: "Settings: reopen last workspace" turns that off). The manager chat resumes where it left off.

**Approvals:** when an agent wants to do something GitHub related (push, pull, fetch, clone, the gh CLI), a popup shows exactly what it wants to run. Other actions follow Claude Code's own verdict. The popup opens with a plain summary and a risk word. Press y or click Approve to let it run, n or Esc to deny it, or choose Always approve this command for that exact command. Any permission prompt Claude Code would show also comes here, with a chime. Pending approvals are also listed at the top of the Security tab.

**Mouse:** click tabs and buttons, double-click rows, cards and characters to open them, right-click for context menus, drag cards between Board columns and boxes in the talk graph, scroll anywhere.

**Status words:** working, idle, blocked, needs you, done, paused, off. They never rely on color alone.

**Themes:** Ctrl+P then "Theme". Dark, light, high-contrast and monochrome. Start with `--plain` for screen readers.
"""


class HelpPane(Pane):
    def compose(self) -> ComposeResult:
        with VerticalScroll():
            yield Markdown(HELP_TEXT)
