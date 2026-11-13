from __future__ import annotations

from pydantic import ValidationError
from rich.text import Text
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical, VerticalScroll
from textual.screen import ModalScreen
from textual.widgets import Button, Checkbox, Input, Label, Select, SelectionList, Static, TextArea

from hivemind.paths import slugify
from hivemind.store.files import format_validation_error
from hivemind.store.models import AGENT_COLORS, ALL_TOOLS, Agent, Team
from hivemind.templates import AGENT_TEMPLATES, next_worker_name

ROLES = ["developer", "reviewer", "researcher", "designer", "release", "analyst", "writer", "planner", "custom"]


class AgentForm(ModalScreen[Agent | None]):
    DEFAULT_CSS = """
    AgentForm { align: center middle; }
    AgentForm > Vertical { width: 96; height: 92%; border: thick $accent; background: $surface; padding: 0 1; }
    AgentForm VerticalScroll { height: 1fr; }
    AgentForm .row { height: auto; }
    AgentForm .field-label { margin-top: 1; text-style: bold; }
    AgentForm TextArea { height: 5; }
    AgentForm SelectionList { height: auto; max-height: 12; }
    AgentForm .half { width: 1fr; height: auto; }
    AgentForm #errors { color: $error; height: auto; }
    AgentForm #buttons { height: auto; align-horizontal: right; padding: 1 0 0 0; }
    AgentForm #buttons Button { margin-left: 1; min-width: 14; }
    AgentForm Checkbox { width: auto; }
    """
    BINDINGS = [Binding("escape", "cancel", "Cancel"), Binding("ctrl+s", "save", "Save")]

    def __init__(self, team: Team, agent: Agent | None = None) -> None:
        super().__init__()
        self.team = team
        self.editing = agent
        self._id_touched = agent is not None

    def compose(self) -> ComposeResult:
        a = self.editing
        others = [x.id for x in self.team.agents if not a or x.id != a.id]
        with Vertical():
            yield Label(Text("Edit agent" if a else "New agent", style="bold"))
            with VerticalScroll():
                if not a:
                    yield Label("Start from a template (optional)", classes="field-label")
                    yield Select([(n, n) for n in AGENT_TEMPLATES], prompt="Blank", id="template", allow_blank=True)
                with Horizontal(classes="row"):
                    with Vertical(classes="half"):
                        yield Label("Name (required)", classes="field-label")
                        yield Input(a.name if a else next_worker_name([x.name for x in self.team.agents]), placeholder="Worker 1", id="name")
                    with Vertical(classes="half"):
                        yield Label("ID (a-z0-9-)", classes="field-label")
                        yield Input(a.id if a else "", placeholder="auto from name", id="aid", disabled=a is not None)
                yield Label("Purpose (required)", classes="field-label")
                yield TextArea(a.purpose if a else "", id="purpose")
                yield Label("Persona", classes="field-label")
                yield TextArea(a.persona if a else "", id="persona")
                with Horizontal(classes="row"):
                    with Vertical(classes="half"):
                        yield Label("Role", classes="field-label")
                        yield Select([(r, r) for r in ROLES], value=a.role if a else "custom", id="role", allow_blank=False)
                    with Vertical(classes="half"):
                        yield Label("Color", classes="field-label")
                        yield Select([(c, c) for c in AGENT_COLORS], value=a.color if a else AGENT_COLORS[len(self.team.agents) % len(AGENT_COLORS)], id="color", allow_blank=False)
                yield Label("Tiers", classes="field-label")
                tiers = a.tiers if a else ["chat", "work"]
                with Horizontal(classes="row"):
                    yield Checkbox("chat (Haiku)", "chat" in tiers, id="tier-chat")
                    yield Checkbox("work (Sonnet)", "work" in tiers, id="tier-work")
                    yield Checkbox("deep (Opus)", "deep" in tiers, id="tier-deep")
                yield Label("Tools", classes="field-label")
                tools = a.tools if a else ["Read", "Grep", "Glob"]
                yield SelectionList[str](*[(t, t, t in tools) for t in ALL_TOOLS if t not in ("WebFetch", "WebSearch")], id="tools")
                yield Static(Text("Web access is set by role and tier (see PLAN: Internet access by role).", style="dim"))
                yield Label("Folder access (comma separated, relative to the workspace)", classes="field-label")
                yield Input(", ".join(a.paths) if a else ".", id="paths")
                yield Label("Talks to", classes="field-label")
                talks = a.talks_to if a else ["manager"]
                yield SelectionList[str](*[(o, o, o in talks) for o in ["manager", *others]], id="talks")
                yield Static("", id="errors")
            with Horizontal(id="buttons"):
                yield Button("Cancel (Esc)", id="cancel")
                yield Button("Save (Ctrl+S)", id="save", variant="primary")

    def on_mount(self) -> None:
        self.query_one("#name", Input).focus()

    def on_input_changed(self, event: Input.Changed) -> None:
        if event.input.id == "name" and not self._id_touched:
            self.query_one("#aid", Input).value = slugify(event.value)[:24] if event.value else ""
        elif event.input.id == "aid" and event.input.has_focus:
            self._id_touched = True

    def on_select_changed(self, event: Select.Changed) -> None:
        if event.select.id != "template" or event.value is Select.NULL:
            return
        tpl = AGENT_TEMPLATES[str(event.value)]
        if not self._id_touched:
            base, n, ids = tpl["id"], 2, {x.id for x in self.team.agents}
            new_id = base
            while new_id in ids:
                new_id = f"{base}{n}"
                n += 1
            self.query_one("#aid", Input).value = new_id
        self.query_one("#purpose", TextArea).text = tpl["purpose"]
        self.query_one("#persona", TextArea).text = tpl["persona"]
        self.query_one("#role", Select).value = tpl["role"]
        self.query_one("#color", Select).value = tpl["color"]
        for t in ("chat", "work", "deep"):
            self.query_one(f"#tier-{t}", Checkbox).value = t in tpl["tiers"]
        tools = self.query_one("#tools", SelectionList)
        tools.deselect_all()
        for t in tpl["tools"]:
            if t not in ("WebFetch", "WebSearch"):
                tools.select(t)
        talks = self.query_one("#talks", SelectionList)
        talks.deselect_all()
        valid = {"manager", *[x.id for x in self.team.agents]}
        for t in tpl["talks_to"]:
            if t in valid:
                talks.select(t)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "save":
            self.action_save()
        else:
            self.dismiss(None)

    def action_cancel(self) -> None:
        self.dismiss(None)

    def action_save(self) -> None:
        tiers = [t for t in ("chat", "work", "deep") if self.query_one(f"#tier-{t}", Checkbox).value]
        data = dict(
            id=self.query_one("#aid", Input).value.strip() or slugify(self.query_one("#name", Input).value),
            name=self.query_one("#name", Input).value.strip(),
            purpose=self.query_one("#purpose", TextArea).text.strip(),
            persona=self.query_one("#persona", TextArea).text.strip(),
            role=self.query_one("#role", Select).value,
            color=self.query_one("#color", Select).value,
            tiers=tiers,
            tools=list(self.query_one("#tools", SelectionList).selected),
            paths=[p.strip() for p in self.query_one("#paths", Input).value.split(",") if p.strip()] or ["."],
            talks_to=list(self.query_one("#talks", SelectionList).selected),
        )
        if self.editing:
            data["effort"] = self.editing.effort
        errors = self.query_one("#errors", Static)
        try:
            agent = Agent.model_validate(data)
        except ValidationError as exc:
            errors.update(Text("\n".join(format_validation_error(exc)), style="bold"))
            return
        agents = [x for x in self.team.agents if not self.editing or x.id != self.editing.id]
        if any(x.id == agent.id for x in agents):
            errors.update(Text(f"id: '{agent.id}' is already used by another agent", style="bold"))
            return
        try:
            Team.model_validate({**self.team.model_dump(), "agents": [x.model_dump() for x in agents] + [agent.model_dump()]})
        except ValidationError as exc:
            errors.update(Text("\n".join(format_validation_error(exc)), style="bold"))
            return
        self.dismiss(agent)
