from __future__ import annotations

from collections.abc import Callable

from rich.style import Style
from rich.text import Text
from textual import events
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical, VerticalScroll
from textual.message import Message
from textual.screen import ModalScreen
from textual.widget import Widget
from textual.widgets import Button, DataTable, Label, Markdown, OptionList, Static, TextArea
from textual.widgets.option_list import Option

from hivemind.store.files import save_yaml
from hivemind.tui.state import WorkspaceState

COLOR_MAP = {
    "red": "#e06c75", "blue": "#61afef", "green": "#98c379", "yellow": "#e5c07b",
    "purple": "#c678dd", "orange": "#d19a66", "pink": "#ff79c6", "cyan": "#56b6c2",
}


class MenuRequested(Message):
    def __init__(self, source: Widget, key: str, screen_x: int, screen_y: int) -> None:
        super().__init__()
        self.source = source
        self.key = key
        self.screen_x = screen_x
        self.screen_y = screen_y

    @property
    def control(self) -> Widget:
        return self.source


class MenuList(OptionList):
    async def _on_click(self, event: events.Click) -> None:
        if event.button != 3:
            return
        event.prevent_default()
        event.stop()
        index = event.style.meta.get("option")
        if index is None or self._options[index].disabled:
            return
        self.focus()
        self.highlighted = index
        self.post_message(MenuRequested(self, self._options[index].id or "", event.screen_x, event.screen_y))


class MenuTable(DataTable):
    async def _on_click(self, event: events.Click) -> None:
        if event.button != 3:
            return
        event.prevent_default()
        event.stop()
        meta = event.style.meta
        row = meta.get("row")
        if row is None or row < 0 or row >= self.row_count:
            return
        self.focus()
        self.move_cursor(row=row)
        key = self.coordinate_to_cell_key((row, 0)).row_key
        self.post_message(MenuRequested(self, str(key.value), event.screen_x, event.screen_y))


def button_menu(screen, buttons: list[Button], x: int, y: int) -> None:
    usable = [b for b in buttons if b.display and not b.disabled]
    if not usable:
        return
    items = [(str(b.label), b.id or "") for b in usable]
    by_id = {b.id: b for b in usable}

    def done(key: str | None) -> None:
        if key in by_id:
            by_id[key].press()

    screen.app.push_screen(ContextMenu(items, x, y), done)


class ConfirmDialog(ModalScreen[bool]):
    DEFAULT_CSS = """
    ConfirmDialog { align: center middle; }
    ConfirmDialog > Vertical { width: 64; height: auto; border: thick $warning; background: $surface; padding: 1 2; }
    ConfirmDialog Label { width: 100%; margin-bottom: 1; }
    ConfirmDialog Horizontal { height: auto; align-horizontal: right; }
    ConfirmDialog Button { margin-left: 1; min-width: 12; }
    """
    BINDINGS = [Binding("escape", "cancel", "Cancel"), Binding("n", "cancel", "No", show=False)]

    def __init__(self, question: str, confirm_label: str = "Confirm", detail: str = "", danger: bool = True) -> None:
        super().__init__()
        self.question = question
        self.confirm_label = confirm_label
        self.detail = detail
        self.danger = danger

    def compose(self) -> ComposeResult:
        with Vertical():
            yield Label(Text(self.question, style="bold"))
            if self.detail:
                yield Label(self.detail)
            with Horizontal():
                yield Button("Cancel (Esc)", id="cancel", variant="default")
                yield Button(self.confirm_label, id="ok", variant="error" if self.danger else "primary")

    def on_mount(self) -> None:
        self.query_one("#cancel", Button).focus()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        self.dismiss(event.button.id == "ok")

    def action_cancel(self) -> None:
        self.dismiss(False)


class TextPrompt(ModalScreen[str | None]):
    DEFAULT_CSS = """
    TextPrompt { align: center middle; }
    TextPrompt > Vertical { width: 80; height: 20; border: thick $accent; background: $surface; padding: 1 2; }
    TextPrompt TextArea { height: 1fr; }
    TextPrompt Horizontal { height: auto; align-horizontal: right; margin-top: 1; }
    TextPrompt Button { margin-left: 1; }
    """
    BINDINGS = [Binding("escape", "cancel", "Cancel"), Binding("ctrl+s", "save", "Save")]

    def __init__(self, title: str, initial: str = "", save_label: str = "Save (Ctrl+S)") -> None:
        super().__init__()
        self.title_text = title
        self.initial = initial
        self.save_label = save_label

    def compose(self) -> ComposeResult:
        with Vertical():
            yield Label(Text(self.title_text, style="bold"))
            yield TextArea(self.initial, id="text")
            with Horizontal():
                yield Button("Cancel (Esc)", id="cancel")
                yield Button(self.save_label, id="save", variant="primary")

    def on_mount(self) -> None:
        self.query_one(TextArea).focus()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "save":
            self.action_save()
        else:
            self.dismiss(None)

    def action_save(self) -> None:
        text = self.query_one(TextArea).text.strip()
        self.dismiss(text or None)

    def action_cancel(self) -> None:
        self.dismiss(None)


class InputPrompt(ModalScreen[str | None]):
    DEFAULT_CSS = """
    InputPrompt { align: center middle; }
    InputPrompt > Vertical { width: 72; max-width: 95%; height: auto; border: thick $accent; background: $surface; padding: 1 2; }
    InputPrompt Label { margin-bottom: 1; }
    InputPrompt .hint { color: $text-muted; margin-top: 1; }
    InputPrompt Horizontal { height: auto; align-horizontal: right; margin-top: 1; }
    InputPrompt Button { margin-left: 1; }
    """
    BINDINGS = [Binding("escape", "cancel", "Cancel")]

    def __init__(self, title: str, initial: str = "", placeholder: str = "", ok_label: str = "OK (Enter)", hint: str = "") -> None:
        super().__init__()
        self.title_text = title
        self.initial = initial
        self.placeholder = placeholder
        self.ok_label = ok_label
        self.hint = hint

    def compose(self) -> ComposeResult:
        from textual.widgets import Input

        with Vertical():
            yield Label(Text(self.title_text, style="bold"))
            yield Input(self.initial, placeholder=self.placeholder, id="value")
            if self.hint:
                yield Static(self.hint, classes="hint")
            with Horizontal():
                yield Button("Cancel (Esc)", id="cancel")
                yield Button(self.ok_label, id="ok", variant="primary")

    def on_mount(self) -> None:
        self.query_one("#value").focus()

    def on_input_submitted(self, event) -> None:
        event.stop()
        self._finish()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "ok":
            self._finish()
        else:
            self.dismiss(None)

    def _finish(self) -> None:
        value = self.query_one("#value").value.strip()
        self.dismiss(value or None)

    def action_cancel(self) -> None:
        self.dismiss(None)


class PickDialog(ModalScreen[str | None]):
    DEFAULT_CSS = """
    PickDialog { align: center middle; }
    PickDialog > Vertical { width: 80; max-width: 95%; height: auto; max-height: 85%; border: thick $accent; background: $surface; padding: 1 2; }
    PickDialog OptionList { height: auto; max-height: 24; margin-top: 1; }
    PickDialog .hint { color: $text-muted; }
    PickDialog .pick-buttons { height: auto; align-horizontal: right; margin-top: 1; }
    """
    BINDINGS = [Binding("escape", "cancel", "Cancel"), Binding("down", "into_list", show=False)]

    def __init__(self, title: str, items: list[tuple[str, str]], hint: str = "Type to filter, Enter to choose, Esc to cancel.") -> None:
        super().__init__()
        self.title_text = title
        self.items = items
        self.hint = hint

    def compose(self) -> ComposeResult:
        from textual.widgets import Input

        with Vertical():
            yield Label(Text(self.title_text, style="bold"))
            yield Static(self.hint, classes="hint")
            yield Input(placeholder="Filter", id="filter")
            yield OptionList(*[Option(label, id=key) for label, key in self.items], id="pick")
            with Horizontal(classes="pick-buttons"):
                yield Button("Cancel (Esc)", id="pick-cancel")

    def on_mount(self) -> None:
        self.query_one("#filter").focus()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "pick-cancel":
            self.dismiss(None)

    def on_input_changed(self, event) -> None:
        needle = event.value.lower().strip()
        opts = self.query_one(OptionList)
        opts.clear_options()
        opts.add_options([Option(label, id=key) for label, key in self.items if needle in label.lower()])
        if opts.option_count:
            opts.highlighted = 0

    def on_input_submitted(self, event) -> None:
        event.stop()
        opts = self.query_one(OptionList)
        if opts.option_count:
            index = opts.highlighted if opts.highlighted is not None else 0
            self.dismiss(opts.get_option_at_index(index).id)

    def action_into_list(self) -> None:
        self.query_one(OptionList).focus()

    def on_option_list_option_selected(self, event: OptionList.OptionSelected) -> None:
        self.dismiss(event.option.id)

    def action_cancel(self) -> None:
        self.dismiss(None)


class ContextMenu(ModalScreen[str | None]):
    DEFAULT_CSS = """
    ContextMenu { background: transparent; }
    ContextMenu OptionList { width: auto; min-width: 26; max-width: 50; height: auto; max-height: 20; border: round $accent; background: $surface; }
    """
    BINDINGS = [Binding("escape", "close", "Close")]

    def __init__(self, items: list[tuple[str, str]], x: int, y: int) -> None:
        super().__init__()
        self.items = items
        self.at = (x, y)

    def compose(self) -> ComposeResult:
        yield OptionList(*[Option(label, id=key) for label, key in self.items], id="menu")

    def on_mount(self) -> None:
        menu = self.query_one(OptionList)
        w, h = self.app.size
        x = min(self.at[0], max(0, w - 32))
        y = min(self.at[1], max(0, h - len(self.items) - 3))
        menu.styles.offset = (x, y)
        menu.focus()

    def on_option_list_option_selected(self, event: OptionList.OptionSelected) -> None:
        self.dismiss(event.option.id)

    def on_click(self, event: events.Click) -> None:
        if event.widget is self:
            self.dismiss(None)

    def action_close(self) -> None:
        self.dismiss(None)


class TextViewer(ModalScreen[None]):
    DEFAULT_CSS = """
    TextViewer { align: center middle; }
    TextViewer > Vertical { width: 90%; height: 90%; border: thick $accent; background: $surface; padding: 0 1; }
    TextViewer VerticalScroll { height: 1fr; }
    TextViewer Horizontal { height: auto; align-horizontal: right; }
    TextViewer Button { margin-left: 1; }
    """
    BINDINGS = [Binding("escape", "close", "Close")]

    def __init__(self, title: str, body: str, markdown: bool = True, buttons: list[tuple[str, str]] | None = None, on_button: Callable[[str], None] | None = None) -> None:
        super().__init__()
        self.title_text = title
        self.body = body
        self.markdown = markdown
        self.buttons = buttons or []
        self.on_button = on_button

    def compose(self) -> ComposeResult:
        with Vertical():
            yield Label(Text(self.title_text, style="bold"))
            with VerticalScroll():
                if self.markdown:
                    yield Markdown(self.body)
                else:
                    yield Static(Text(self.body))
            with Horizontal():
                for label, key in self.buttons:
                    yield Button(label, id=f"b-{key}")
                yield Button("Close (Esc)", id="close", variant="primary")

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id or ""
        if bid == "close":
            self.dismiss(None)
        elif bid.startswith("b-") and self.on_button:
            self.dismiss(None)
            self.on_button(bid[2:])

    def action_close(self) -> None:
        self.dismiss(None)


class GraphView(Widget, can_focus=True):
    DEFAULT_CSS = """
    GraphView { height: auto; min-height: 5; padding: 0 1; }
    """
    BOX_W = 18

    class BoxClicked(Message):
        def __init__(self, agent: str, chain: int, button: int, sx: int, sy: int) -> None:
            super().__init__()
            self.agent = agent
            self.chain = chain
            self.button = button
            self.sx = sx
            self.sy = sy

    def __init__(self, state: WorkspaceState, plain: bool = False, **kw) -> None:
        super().__init__(**kw)
        self.state = state
        self.plain = plain
        self.boxes: list[tuple[str, int, int]] = []
        self._drag: str | None = None

    def order(self) -> list[str]:
        ids = ["manager", *[a.id for a in self.state.team.agents]]
        saved = [i for i in (self.state.layout.get("graph") or []) if i in ids]
        return saved + [i for i in ids if i not in saved]

    def get_content_height(self, container, viewport, width: int) -> int:
        if self.plain:
            return len(self.order()) + 1
        per_row = max(1, (width - 2) // (self.BOX_W + 2))
        rows = (len(self.order()) + per_row - 1) // per_row
        return rows * 4 + 1

    def render(self) -> Text:
        order = self.order()
        names = {a.id: a.name for a in self.state.team.agents}
        names["manager"] = "Manager"
        if self.plain:
            out = Text()
            for aid in order:
                if aid == "manager":
                    continue
                agent = self.state.team.get(aid)
                out.append(f"{aid} talks to: {', '.join(agent.talks_to) if agent else ''}\n")
            return out
        width = max(20, self.size.width - 2)
        per_row = max(1, width // (self.BOX_W + 2))
        self.boxes = []
        lines: list[list[tuple[str, Style]]] = []
        for i, aid in enumerate(order):
            r, c = divmod(i, per_row)
            while len(lines) < (r + 1) * 4:
                lines.append([(" ", Style())] * width)
            x = c * (self.BOX_W + 2)
            y = r * 4
            self.boxes.append((aid, x, y))
            label = f"{names.get(aid, aid)}"[: self.BOX_W - 4]
            sub = aid[: self.BOX_W - 4]
            rows = [
                "╭" + "─" * (self.BOX_W - 2) + "╮",
                "│ " + label.ljust(self.BOX_W - 4) + " │",
                "│ " + sub.ljust(self.BOX_W - 4) + " │",
                "╰" + "─" * (self.BOX_W - 2) + "╯",
            ]
            for j, row in enumerate(rows):
                line = lines[y + j]
                for k, ch in enumerate(row):
                    if x + k < width:
                        line[x + k] = (ch, Style(bold=j == 1))
                lines[y + j] = line
        out = Text()
        for line in lines:
            for ch, st in line:
                out.append(ch, st)
            out.append("\n")
        return out

    def box_at(self, x: int, y: int) -> str | None:
        if self.plain:
            order = [o for o in self.order() if o != "manager"]
            return order[y] if 0 <= y < len(order) else None
        for aid, bx, by in self.boxes:
            if bx <= x - 1 < bx + self.BOX_W and by <= y < by + 4:
                return aid
        return None

    def on_click(self, event: events.Click) -> None:
        aid = self.box_at(event.x, event.y)
        if aid:
            self.post_message(self.BoxClicked(aid, event.chain, event.button, event.screen_x, event.screen_y))

    def on_mouse_down(self, event: events.MouseDown) -> None:
        self._drag = self.box_at(event.x, event.y)

    def on_mouse_up(self, event: events.MouseUp) -> None:
        src, self._drag = self._drag, None
        dst = self.box_at(event.x, event.y)
        if src and dst and src != dst:
            order = self.order()
            i, j = order.index(src), order.index(dst)
            order[i], order[j] = order[j], order[i]
            layout = dict(self.state.layout)
            layout["graph"] = order
            self.state.layout = layout
            save_yaml(self.state.paths.layout, layout)
            self.refresh(layout=True)


def edges(state: WorkspaceState) -> list[tuple[str, str, bool]]:
    out: list[tuple[str, str, bool]] = []
    seen: set[tuple[str, str]] = set()
    for a in state.team.agents:
        for t in a.talks_to:
            key = tuple(sorted((a.id, t)))
            if key in seen:
                continue
            seen.add(key)  # type: ignore[arg-type]
            out.append((a.id, t, state.team.mutual(a.id, t)))
    return out
