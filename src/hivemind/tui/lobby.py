from __future__ import annotations

import os
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

from rich.text import Text
from textual import events, work
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Grid, Horizontal, Vertical, VerticalScroll
from textual.message import Message
from textual.screen import ModalScreen, Screen
from textual.widgets import Button, Footer, Input, Label, Select, Static

from hivemind.editor import label as editor_label
from hivemind.paths import default_workspaces_root
from hivemind.registry import COLORS, ICONS, load_defaults, load_registry, update
from hivemind.store.models import WorkspaceEntry
from hivemind.tui.logo import TAGLINE, logo_text
from hivemind.tui.state import WorkspaceState, age_text, display_path
from hivemind.tui.widgets import COLOR_MAP, ConfirmDialog, ContextMenu, PickDialog, TextPrompt


class WorkspaceCard(Static, can_focus=True):
    DEFAULT_CSS = """
    WorkspaceCard { height: 11; border: round $panel-lighten-2; padding: 0 1; }
    WorkspaceCard:hover { border: round $accent; }
    WorkspaceCard:focus { border: double $accent; }
    WorkspaceCard.-attention { border: heavy $warning; }
    WorkspaceCard.-pulse { border: heavy $error; }
    WorkspaceCard.-new { border: dashed $accent; content-align: center middle; }
    WorkspaceCard.-archived { border: round $panel; color: $text-muted; }
    """

    class Chosen(Message):
        def __init__(self, card: WorkspaceCard, action: str, x: int = 0, y: int = 0) -> None:
            super().__init__()
            self.card = card
            self.action = action
            self.x = x
            self.y = y

    def __init__(self, entry: WorkspaceEntry | None, **kw) -> None:
        super().__init__(**kw)
        self.entry = entry
        self.summary: dict = {}
        self.tooltip = "Click to enter, right-click for options" if entry else "Create a new workspace"

    def render(self) -> Text:
        if self.entry is None:
            return Text("+ New workspace\n\nClick or press Enter", justify="center", style="bold")
        e = self.entry
        s = self.summary
        plain = getattr(self.app, "plain", False)
        t = Text()
        color = COLOR_MAP.get(e.color, None)
        t.append(f"{'' if plain else e.icon + ' '}{e.name}", style=f"bold {color}" if color else "bold")
        if e.archived:
            t.append("  (archived)", style="dim")
            t.append(f"\n{display_path(e.path)}\n\nRight-click or Enter for Unarchive, Delete or Remove from Lobby.", style="dim")
            return t
        if e.paused:
            t.append("  (paused)", style="dim")
        if s.get("auto_paused"):
            t.append("  (auto-paused)", style="yellow")
        width = max(10, self.size.width - 2)
        path = display_path(e.path)
        if len(path) > width:
            path = "\u2026" + path[-(width - 1):]
        t.append(f"\n{path}\n\n", style="dim")
        if s.get("missing"):
            t.append("folder missing", style="bold red")
            t.append("\nRight-click or Enter for options", style="dim")
            return t
        counts = s.get("counts") or {}
        order = [("working", "\u25cf"), ("needs you", "!"), ("blocked", "\u25c6"), ("idle", "\u25cb"), ("paused", "\u2016"), ("off", "\u00b7")]
        parts = [f"{'' if plain else sym + ' '}{counts[name]} {name}" for name, sym in order if counts.get(name)]
        t.append(("   ".join(parts) or "no agents") + "\n")
        needs = s.get("needs", 0)
        t.append(f"{s.get('in_progress', 0)} task(s) in progress   ")
        t.append(f"{'! ' if needs and not plain else ''}{needs} need you\n", style="bold yellow" if needs else "")
        t.append(f"last activity {s.get('last', '-')}   today {s.get('tokens', 0) // 1000}k tokens", style="dim")
        return t

    def on_click(self, event: events.Click) -> None:
        self.focus()
        if event.button == 3 and self.entry:
            self.post_message(self.Chosen(self, "menu", event.screen_x, event.screen_y))
        else:
            self.post_message(self.Chosen(self, "enter"))

    def key_enter(self, event: events.Key) -> None:
        event.stop()
        event.prevent_default()
        self.post_message(self.Chosen(self, "enter"))


class NewWorkspaceWizard(ModalScreen[dict | None]):
    DEFAULT_CSS = """
    NewWorkspaceWizard { align: center middle; }
    NewWorkspaceWizard > Vertical { width: 84; height: auto; max-height: 95%; border: thick $accent; background: $surface; padding: 1 2; }
    NewWorkspaceWizard Label { margin-top: 1; text-style: bold; }
    NewWorkspaceWizard #wiz-buttons { height: auto; align-horizontal: right; margin-top: 1; }
    NewWorkspaceWizard #wiz-buttons Button { margin-left: 1; }
    NewWorkspaceWizard #wiz-error { color: $error; height: auto; }
    NewWorkspaceWizard .row { height: auto; }
    NewWorkspaceWizard .half { width: 1fr; height: auto; }
    """
    BINDINGS = [Binding("escape", "cancel", "Cancel"), Binding("ctrl+s", "create", "Create")]

    def compose(self) -> ComposeResult:
        d = load_defaults()
        self.root_dir = Path(d.workspaces_root).expanduser() if d.workspaces_root else default_workspaces_root()
        n = len(load_registry())
        with Vertical():
            yield Static(Text("New workspace", style="bold"))
            yield Label("Name (required)")
            yield Input(placeholder="Work", id="wiz-name")
            yield Label("Folder (an existing folder or repo works too)")
            yield Input(str(self.root_dir / "<Name>"), id="wiz-folder")
            yield Static("", id="wiz-folder-note")
            with Horizontal(classes="row"):
                with Vertical(classes="half"):
                    yield Label("Icon")
                    yield Select([(i, i) for i in ICONS], value=ICONS[n % len(ICONS)], id="wiz-icon", allow_blank=False)
                with Vertical(classes="half"):
                    yield Label("Color")
                    yield Select([(c, c) for c in COLORS], value=COLORS[n % len(COLORS)], id="wiz-color", allow_blank=False)
            yield Static(Text("Settings are inherited from ~/.hivemind/defaults.yaml.", style="dim"))
            yield Static("", id="wiz-error")
            with Horizontal(id="wiz-buttons"):
                yield Button("Cancel (Esc)", id="cancel")
                yield Button("Create (Ctrl+S)", id="create", variant="primary")

    def on_mount(self) -> None:
        self.query_one("#wiz-name", Input).focus()
        self._folder_touched = False

    def on_input_changed(self, event: Input.Changed) -> None:
        from hivemind.wsops import name_problem

        if event.input.id == "wiz-name":
            problem = name_problem(event.value) if event.value.strip() else None
            self.query_one("#wiz-error", Static).update(problem or "")
            if not self._folder_touched:
                name = event.value.strip() or "<Name>"
                self.query_one("#wiz-folder", Input).value = str(self.root_dir / name)
        elif event.input.id == "wiz-folder" and event.input.has_focus:
            self._folder_touched = True
        self._folder_note()

    def _folder_note(self) -> None:
        from hivemind.registry import find_entry

        folder = self.query_one("#wiz-folder", Input).value.strip()
        note = ""
        if folder and "<Name>" not in folder:
            p = Path(folder).expanduser()
            entry = find_entry(p) if p.exists() else None
            if p.is_file():
                note = "That path is a file, not a folder."
            elif entry and entry.archived:
                note = f"This folder is the archived workspace '{entry.name}'. Creating restores it to the Lobby."
            elif entry:
                note = f"This folder is already the workspace '{entry.name}'. Creating renames it."
            elif (p / ".hivemind").is_dir():
                note = "This folder already has Hivemind files; they are kept and the workspace is added to the Lobby."
            elif p.is_dir() and any(p.iterdir()):
                note = "This folder exists and has files. Hivemind adds its own files next to them."
        self.query_one("#wiz-folder-note", Static).update(Text(note, style="dim"))

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "create":
            self.action_create()
        else:
            self.dismiss(None)

    def action_cancel(self) -> None:
        self.dismiss(None)

    def action_create(self) -> None:
        from hivemind.wsops import name_problem

        name = self.query_one("#wiz-name", Input).value.strip()
        folder = self.query_one("#wiz-folder", Input).value.strip().strip('"')
        problem = name_problem(name)
        if problem:
            self.query_one("#wiz-error", Static).update(problem)
            self.query_one("#wiz-name", Input).focus()
            return
        if not folder or "<Name>" in folder:
            folder = str(self.root_dir / name)
        target = Path(folder).expanduser()
        if target.is_file():
            self.query_one("#wiz-error", Static).update("The folder path points to a file.")
            return
        if not target.is_absolute():
            self.query_one("#wiz-error", Static).update("Use a full folder path, for example " + str(self.root_dir / name))
            return
        self.dismiss({
            "name": name,
            "folder": folder,
            "template": "blank",
            "icon": self.query_one("#wiz-icon", Select).value,
            "color": self.query_one("#wiz-color", Select).value,
        })


TOKEN_CACHE: dict[str, tuple[float, int]] = {}
STATE_CACHE: dict[str, WorkspaceState] = {}


class LogoView(Static):
    def on_mount(self) -> None:
        self.tooltip = "About Hivemind"

    def on_click(self) -> None:
        self.app.show_about()

    def render(self) -> Text:
        app = self.app
        return logo_text(self.size.width, self.size.height, plain=getattr(app, "plain", False), theme=str(getattr(app, "theme", "")))


def summarize(entry: WorkspaceEntry) -> dict:
    import time as _time

    root = Path(entry.path).expanduser()
    if not (root / ".hivemind" / "team.yaml").exists():
        STATE_CACHE.pop(str(root), None)
        return {"missing": True}
    st = STATE_CACHE.get(str(root))
    if st is None:
        st = STATE_CACHE[str(root)] = WorkspaceState(root)
    st.refresh_changed()
    now = datetime.now(UTC).timestamp()
    statuses = st.agent_statuses(now)
    symbols = []
    plain = os.environ.get("HIVEMIND_PLAIN") == "1"
    for s in statuses[:10]:
        symbols.append(s.status if plain else f"{s.symbol}{s.name[:6]}")
    last = max((s.last_ts for s in statuses), default=0)
    from hivemind.transcripts import today_tokens

    cached = TOKEN_CACHE.get(str(root))
    if cached and _time.monotonic() - cached[0] < 60:
        tokens = cached[1]
    else:
        try:
            tokens = today_tokens(root)
        except Exception:
            tokens = 0
        TOKEN_CACHE[str(root)] = (_time.monotonic(), tokens)
    counts: dict[str, int] = {}
    for s in statuses:
        counts[s.status] = counts.get(s.status, 0) + 1
    return {
        "counts": counts,
        "strip": "  ".join(symbols),
        "active": sum(1 for s in statuses if s.status == "working"),
        "in_progress": sum(1 for t in st.tasks if t.status in ("planning", "plan_review", "in_progress", "in_review", "changes_requested")),
        "needs": len(st.needs_you()),
        "last": age_text(now - last) + " ago" if last else "-",
        "tokens": tokens,
        "auto_paused": bool(st.control.get("auto_paused")),
    }


class LobbyScreen(Screen):
    BINDINGS = [
        Binding("n", "new_workspace", "New workspace"),
        Binding("r", "refresh", "Refresh"),
        Binding("a", "toggle_archived", "Show archived"),
        Binding("delete", "delete_focused", "Delete", show=False),
        Binding("ctrl+w", "noop", "", show=False),
        Binding("right", "focus_next", "Next", show=False),
        Binding("left", "focus_previous", "Previous", show=False),
    ]
    DEFAULT_CSS = """
    LobbyScreen #lobby-hero { height: 17; padding: 0 2; }
    LobbyScreen #lobby-logo { width: 34; height: 16; margin-right: 3; }
    LobbyScreen #lobby-title { height: 16; width: 1fr; padding-top: 6; }
    LobbyScreen #lobby-name { content-align: left middle; height: 3; }
    LobbyScreen #lobby-head Button { margin-left: 1; }
    LobbyScreen #lobby-head { height: 3; padding: 0 1; }
    LobbyScreen #lobby-head Static { width: 1fr; content-align: left middle; }
    LobbyScreen #lobby-grid { grid-size: 3; grid-gutter: 1 2; padding: 1 2; height: auto; }
    LobbyScreen #lobby-usage { padding: 0 2; height: auto; }
    """

    def compose(self) -> ComposeResult:
        with Horizontal(id="lobby-hero"):
            yield LogoView(id="lobby-logo")
            yield Static(Text.assemble(("Hivemind", "bold"), "\n", (TAGLINE, "dim"), "\n\n",
                                       ("Click a workspace to open it, or + New workspace to start one.", "dim")), id="lobby-title")
        with Horizontal(id="lobby-head"):
            yield Button("☰ Menu" if not self.app.plain else "Menu", id="lobby-menu", tooltip="Every command by name (Ctrl+P)")
            yield Static(Text(" Hivemind Lobby", style="bold"), id="lobby-name")
            yield Button("Open this folder", id="lobby-here", tooltip="Open the workspace in the current folder, or make it one")
            yield Button("Archived (a)", id="lobby-archived", tooltip="Show or hide archived workspaces")
            yield Button("Trash", id="lobby-trash", tooltip="Restore a deleted workspace")
            yield Button("Clone from GitHub", id="lobby-clone", tooltip="Clone one of your GitHub repositories into a new workspace (runs your gh)")
            yield Button("+ New workspace (n)", id="lobby-new", variant="primary")
        yield Static("", id="lobby-usage")
        with VerticalScroll():
            yield Grid(id="lobby-grid")
        yield Footer()

    def on_mount(self) -> None:
        self.cards: list[WorkspaceCard] = []
        self.show_archived = False
        self.build()
        self.set_interval(3.0, self.action_refresh)

    def on_resize(self, event: events.Resize) -> None:
        cols = max(1, min(4, event.size.width // 50))
        self.query_one("#lobby-grid").styles.grid_size_columns = cols
        tall = event.size.height >= 48
        narrow = event.size.width < 110
        self.query_one("#lobby-hero").display = tall
        self.query_one("#lobby-name").display = not tall and not narrow
        for bid, wide, short in (("lobby-here", "Open this folder", "Open folder"), ("lobby-clone", "Clone from GitHub", "Clone"),
                                 ("lobby-new", "+ New workspace (n)", "+ New (n)")):
            self.query_one(f"#{bid}", Button).label = short if narrow else wide

    def build(self) -> None:
        self.run_worker(self._build(), exclusive=True, group="lobby-build")

    async def _build(self) -> None:
        grid = self.query_one("#lobby-grid", Grid)
        entries = load_registry()
        archived = sum(1 for e in entries if e.archived)
        shown = [e for e in entries if self.show_archived or not e.archived]
        existing = {c.entry.slug: c for c in grid.query(WorkspaceCard) if c.entry is not None}
        new_card = next((c for c in grid.query(WorkspaceCard) if c.entry is None), None)
        wanted = {e.slug for e in shown}
        stale = [c for slug, c in existing.items() if slug not in wanted]
        if stale:
            await grid.remove_children(stale)
        added = []
        cards = []
        for e in shown:
            card = existing.get(e.slug)
            if card is None:
                card = WorkspaceCard(e)
                added.append(card)
            else:
                card.entry = e
                card.refresh()
            card.set_class(e.archived, "-archived")
            cards.append(card)
        if new_card is None:
            new_card = WorkspaceCard(None, classes="-new")
            await grid.mount_all([*added, new_card])
        elif added:
            await grid.mount_all(added, before=new_card)
        for card in cards:
            grid.move_child(card, before=new_card)
        self.cards = [c for c in cards if not c.entry.archived]
        if not isinstance(self.focused, WorkspaceCard) and not isinstance(self.app.screen, ModalScreen):
            (cards[0] if cards else new_card).focus()
        try:
            btn = self.query_one("#lobby-archived", Button)
            btn.label = f"{'Hide' if self.show_archived else 'Show'} archived ({archived})"
            btn.display = bool(archived) or self.show_archived
            from hivemind.wsops import trashed

            self.query_one("#lobby-trash", Button).display = bool(trashed())
        except Exception:
            pass
        if not shown:
            self.query_one("#lobby-usage", Static).update(Text(
                "No workspaces yet. Click + New workspace (or press n) to create one." if not archived else
                f"All {archived} workspace(s) are archived. Press a or click Show archived to see them.", style="bold"))
        self.action_refresh()

    @work(thread=True, exclusive=True, group="lobby")
    def action_refresh(self) -> None:
        from hivemind.registry import load_defaults

        results = []
        for card in list(self.cards):
            try:
                results.append((card, summarize(card.entry)))
            except Exception as exc:
                results.append((card, {"strip": f"error: {exc}"}))
        defaults = load_defaults()
        total = sum(s.get("tokens", 0) for _, s in results)
        self._auto_pause(results, defaults.usage_soft_cap_tokens_per_day, total)
        self.app.call_from_thread(self._apply, results, total, defaults.usage_soft_cap_tokens_per_day)

    def _auto_pause(self, results, cap: int, total: int) -> None:
        import json

        if not cap:
            return
        over = total >= cap * 0.8
        for card, _s in results:
            e = card.entry
            p = Path(e.path).expanduser() / ".hivemind" / "state.json"
            if not p.exists():
                continue
            try:
                st = json.loads(p.read_text(encoding="utf-8"))
            except Exception:
                continue
            want = over and e.priority == "low" and not st.get("usage_override")
            if bool(st.get("auto_paused")) != want:
                st["auto_paused"] = want
                p.write_text(json.dumps(st, indent=2), encoding="utf-8")

    def _apply(self, results, total: int, cap: int) -> None:
        if not results:
            return
        tick = int(datetime.now().timestamp())
        for card, s in results:
            card.summary = s
            needs = s.get("needs", 0)
            card.set_class(bool(needs), "-attention")
            reduced = self.app.plain or os.environ.get("HIVEMIND_REDUCED_MOTION")
            card.set_class(bool(needs) and not reduced and tick % 2 == 0, "-pulse")
            card.refresh()
        per = "   ".join(f"{c.entry.name}: {s.get('tokens', 0) // 1000}k" for c, s in results)
        cap_text = f" of soft cap {cap // 1000}k ({total * 100 // cap}%)" if cap else ""
        warn = "  low-priority workspaces auto-paused new tasks (usage above 80%)" if cap and total >= cap * 0.8 else ""
        self.query_one("#lobby-usage", Static).update(Text(f"Today's usage across workspaces: {total // 1000}k tokens{cap_text}   {per}{warn}", style="dim"))

    def on_workspace_card_chosen(self, event: WorkspaceCard.Chosen) -> None:
        card = event.card
        if card.entry is None:
            self.action_new_workspace()
            return
        e = card.entry
        root = Path(e.path).expanduser()
        missing = not (root / ".hivemind" / "team.yaml").exists()
        if event.action == "enter" and not e.archived and not missing:
            self.app.open_workspace(root)
            return
        if e.archived:
            items = [("Unarchive", "unarchive"), ("Delete workspace...", "delete"), ("Remove from Lobby (keep files)", "forget")]
        elif missing:
            items = [("Recreate the workspace here", "recreate"), ("Remove from Lobby", "forget")]
            if event.action == "enter":
                self.notify(f"{root} is missing or not initialized.", severity="warning", timeout=4)
        else:
            items = [("Enter", "enter"), ("Open manager chat", "launch"), ("Rename", "rename"),
                     ("Resume" if e.paused else "Pause", "pause"), (f"Priority: {e.priority} (cycle)", "priority"),
                     ("Open folder", "folder"), (f"Open in {editor_label()}", "editor"), ("Archive (hide from the Lobby)", "archive"),
                     ("Remove from Lobby (keep files)", "forget"), ("Delete workspace...", "delete")]
        x, y = (event.x, event.y) if event.x or event.y else (card.region.x + 2, card.region.y + 2)

        def done(key: str | None) -> None:
            if key == "unarchive":
                update(e.slug, archived=False)
                self.notify(f"{e.name} is back in the Lobby.")
                self.build()
            elif key == "forget":
                self.forget_workspace(e)
            elif key == "delete":
                self.delete_workspace(e)
            elif key == "recreate":
                self.create_workspace({"name": e.name, "folder": str(root), "template": e.template or "blank", "icon": e.icon, "color": e.color})
            elif key == "enter":
                self.app.open_workspace(Path(e.path).expanduser())
            elif key == "launch":
                self.app.open_workspace(Path(e.path).expanduser(), start_chat=True)
            elif key == "rename":
                self.app.push_screen(TextPrompt(f"Rename {e.name}", e.name, save_label="Rename (Ctrl+S)"), lambda v: v and (update(e.slug, name=v.splitlines()[0].strip()), self.build()))
            elif key == "pause":
                self._set_paused(e, not e.paused)
            elif key == "priority":
                order = ["normal", "low", "high"]
                update(e.slug, priority=order[(order.index(e.priority) + 1) % 3])
                self.build()
            elif key == "folder":
                self._open_folder(Path(e.path).expanduser())
            elif key == "editor":
                self.app.open_in_editor(Path(e.path).expanduser())
            elif key == "archive":
                update(e.slug, archived=True)
                self.notify(f"Archived {e.name}. Restore with: hm ws unarchive {e.slug}")
                self.build()

        self.app.push_screen(ContextMenu(items, x, y), done)

    def _stop_session(self, root: Path) -> None:
        sessions = getattr(self.app, "sessions", {})
        for key in [k for k in list(sessions) if Path(k).resolve() == root.resolve()]:
            try:
                sessions[key].stop()
            except Exception:
                pass
            sessions.pop(key, None)

    def forget_workspace(self, e: WorkspaceEntry) -> None:
        from hivemind.registry import unregister

        def done(ok: bool | None) -> None:
            if ok:
                unregister(e.slug)
                self.notify(f"Removed {e.name} from the Lobby. Its folder is untouched; add it back with Open this folder or hm init.")
                self.build()

        self.app.push_screen(ConfirmDialog(f"Remove {e.name} from the Lobby?", "Remove",
                                           f"Nothing is deleted. {display_path(e.path)} keeps all its files.", danger=False), done)

    def delete_workspace(self, e: WorkspaceEntry) -> None:
        from hivemind.wsops import default_whole_folder, trash_dir

        root = Path(e.path).expanduser()
        if not (root / ".hivemind").is_dir():
            self.forget_workspace(e)
            return
        try:
            whole = default_whole_folder(root)
        except OSError:
            whole = False
        what = (f"The whole folder {display_path(e.path)} moves to {display_path(str(trash_dir()))}." if whole else
                f"Hivemind's files in {display_path(e.path)} (.hivemind, its agent files, its CLAUDE.local.md section and hooks) move to "
                f"{display_path(str(trash_dir()))}. Your own files stay where they are.")

        def done(ok: bool | None) -> None:
            if not ok:
                return
            self._stop_session(root)
            self.notify(f"Deleting {e.name}...", timeout=2)
            self._do_delete(e, root, whole)

        self.app.push_screen(ConfirmDialog(f"Delete the workspace {e.name}?", "Delete",
                                           what + " The manager chat for it is closed. You can restore it from Trash in the Lobby.",
                                           danger=True), done)

    @work(thread=True, exclusive=True, group="delete")
    def _do_delete(self, e: WorkspaceEntry, root: Path, whole: bool) -> None:
        from hivemind.wsops import WorkspaceError, delete_workspace

        try:
            report = delete_workspace(root, whole_folder=whole)
        except WorkspaceError as exc:
            self.app.call_from_thread(self.notify, str(exc), severity="error", timeout=10)
            return
        except Exception as exc:
            self.app.call_from_thread(self.notify, f"Could not delete {e.name}: {exc}", severity="error", timeout=10)
            return

        def finish() -> None:
            self.notify(" ".join([f"Deleted {e.name}. It is in Trash ({report.trash.name}) if you need it back.", *report.notes]), timeout=8)
            self.build()

        self.app.call_from_thread(finish)

    def action_toggle_archived(self) -> None:
        self.show_archived = not self.show_archived
        self.build()

    def action_delete_focused(self) -> None:
        card = self.focused
        if isinstance(card, WorkspaceCard) and card.entry is not None:
            self.delete_workspace(card.entry)

    def show_trash(self) -> None:
        from hivemind.wsops import trashed

        items = [(f"{(meta.get('entry') or {}).get('name') or Path(meta['original_path']).name}  -  deleted {meta.get('deleted', '')}  -  "
                  f"{display_path(meta['original_path'])}", str(d)) for d, meta in trashed()]
        if not items:
            self.notify("Trash is empty.", timeout=3)
            return

        def picked(key: str | None) -> None:
            if key:
                self._restore(Path(key))

        self.app.push_screen(PickDialog("Restore a deleted workspace", items), picked)

    @work(thread=True, exclusive=True, group="restore")
    def _restore(self, entry: Path) -> None:
        from hivemind.wsops import restore

        try:
            root = restore(entry)
        except Exception as exc:
            self.app.call_from_thread(self.notify, f"Could not restore: {exc}", severity="error", timeout=10)
            return

        def finish() -> None:
            self.notify(f"Restored {root}.", timeout=6)
            self.build()

        self.app.call_from_thread(finish)

    def _set_paused(self, e: WorkspaceEntry, paused: bool) -> None:
        import json

        update(e.slug, paused=paused)
        p = Path(e.path).expanduser() / ".hivemind" / "state.json"
        try:
            st = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
            st["paused"] = paused
            p.write_text(json.dumps(st, indent=2), encoding="utf-8")
        except Exception:
            pass
        self.notify(f"{e.name} {'paused: no new delegation, chat stays intact' if paused else 'resumed'}")
        self.build()

    @staticmethod
    def _open_folder(path: Path) -> None:
        if os.name == "nt":
            os.startfile(str(path))
        elif sys.platform == "darwin":
            subprocess.Popen(["open", str(path)])
        else:
            subprocess.Popen(["xdg-open", str(path)])

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "lobby-new":
            self.action_new_workspace()
        elif event.button.id == "lobby-menu":
            self.app.action_command_palette()
        elif event.button.id == "lobby-here":
            self.app.open_here()
        elif event.button.id == "lobby-archived":
            self.action_toggle_archived()
        elif event.button.id == "lobby-trash":
            self.show_trash()
        elif event.button.id == "lobby-clone":
            self.clone_from_github()

    def clone_from_github(self) -> None:
        from hivemind.tui.github import ClonePicker, offer_open

        def done(path: str | None) -> None:
            if path:
                self.build()
                offer_open(self.app, Path(path))

        self.app.push_screen(ClonePicker(), done)

    def action_new_workspace(self) -> None:
        def done(data: dict | None) -> None:
            if not data:
                return
            self.create_workspace(data)

        self.app.push_screen(NewWorkspaceWizard(), done)

    @work(thread=True, exclusive=True, group="create")
    def create_workspace(self, data: dict) -> None:
        from hivemind.init import init_workspace

        try:
            report = init_workspace(Path(data["folder"]).expanduser(), template=data["template"], name=data["name"], icon=data["icon"], color=data["color"])
        except Exception as exc:
            self.app.call_from_thread(self.notify, f"Could not create the workspace: {exc}", severity="error", timeout=10)
            return

        def finish() -> None:
            self.show_archived = False
            self.build()
            restored = any("restored" in c for c in report.changes)
            msg = f"{'Restored' if restored else 'Created'} {data['name']} at {report.root}."
            if report.warnings:
                msg += " " + " ".join(report.warnings)
            self.notify(msg, timeout=8)

        self.app.call_from_thread(finish)

    def action_noop(self) -> None:
        pass
