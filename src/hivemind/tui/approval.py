from __future__ import annotations

from rich.text import Text
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical, VerticalScroll
from textual.screen import ModalScreen
from textual.widgets import Button, Label, Static

RISK_LABELS = {"low": "Low risk", "medium": "Be careful", "high": "High risk"}


class Details(VerticalScroll, can_focus=False):
    pass


class DecisionDialog(ModalScreen[str | None]):
    DEFAULT_CSS = """
    DecisionDialog { align: center middle; background: $background 60%; }
    DecisionDialog > Vertical { width: 96; max-width: 96%; height: auto; max-height: 90%; border: thick $warning; background: $surface; padding: 1 2; }
    DecisionDialog .title { text-style: bold; color: $warning; margin-bottom: 1; }
    DecisionDialog .what { border: round $panel-lighten-2; padding: 0 1; height: auto; max-height: 14; margin-bottom: 1; }
    DecisionDialog .meta { color: $text-muted; margin-bottom: 1; height: auto; }
    DecisionDialog .why { margin-bottom: 1; height: auto; }
    DecisionDialog .summary { margin-bottom: 1; height: auto; }
    DecisionDialog #decision-buttons { height: auto; align-horizontal: right; }
    DecisionDialog #decision-buttons Button { margin-left: 1; min-width: 14; }
    """
    BINDINGS = [
        Binding("y", "choose('approve')", "Approve"),
        Binding("n", "choose('reject')", "Deny"),
        Binding("escape", "choose('reject')", "Deny"),
    ]

    def __init__(self, title: str, what: str, why: str, meta: str, options: list[tuple[str, str, str]], default: str = "reject", summary: str = "", risk: str = "") -> None:
        super().__init__()
        self.title_text = title
        self.what = what
        self.why = why
        self.meta = meta
        self.options = options
        self.default = default
        self.summary = summary
        self.risk = risk
        self.AUTO_FOCUS = f"#opt-{default}"

    def compose(self) -> ComposeResult:
        with Vertical():
            yield Label(self.title_text, classes="title")
            yield Static(Text(self.meta), classes="meta")
            if self.summary:
                yield Static(Text.assemble((f"{RISK_LABELS.get(self.risk, 'Check this')}: ", "bold"), self.summary), classes="summary")
            with Details(classes="what"):
                yield Static(Text(self.what))
            yield Static(Text.assemble(("Why this needs you: ", "bold"), self.why), classes="why")
            with Horizontal(id="decision-buttons"):
                for label, key, variant in self.options:
                    yield Button(label, id=f"opt-{key}", variant=variant)

    def on_mount(self) -> None:
        self.app.chime()
        self.call_after_refresh(self._focus_default)

    def _focus_default(self) -> None:
        try:
            self.query_one(f"#opt-{self.default}", Button).focus()
        except Exception:
            pass

    def on_button_pressed(self, event: Button.Pressed) -> None:
        self.dismiss((event.button.id or "opt-").removeprefix("opt-"))

    def action_choose(self, key: str) -> None:
        keys = {k for _, k, _ in self.options}
        if key in keys:
            self.dismiss(key)
        elif key == "reject" and "block" in keys:
            self.dismiss("block")
        elif key == "approve" and "allow" in keys:
            self.dismiss("allow")


def approval_dialog(entry: dict, workspace: str) -> DecisionDialog:
    tool = entry.get("tool", "")
    detail = entry.get("detail", "")
    task = entry.get("task")
    meta = f"Workspace: {workspace}   Agent: {entry.get('agent', 'manager')}   Tool: {tool}" + (f"   Task: {task}" if task else "")
    verb = "run" if tool in ("Bash", "PowerShell") else "use"
    return DecisionDialog(
        f"Approve this action? ({entry.get('agent', 'manager')} wants to {verb} {tool})",
        detail or "(no details)",
        entry.get("reason", ""),
        meta,
        [
            ("Deny (n)", "reject", "error"),
            ("Always approve this command" if tool in ("Bash", "PowerShell") else "Always approve this action", "always", "default"),
            ("Approve (y)", "approve", "success"),
        ],
        default="reject",
        summary=str(entry.get("summary", "")),
        risk=str(entry.get("risk", "")),
    )


def injection_dialog(entry: dict, workspace: str) -> DecisionDialog:
    task = entry.get("task")
    meta = f"Workspace: {workspace}   Found in: {entry.get('source', '')}" + (f"   Task: {task} (delegation paused)" if task else "")
    return DecisionDialog(
        "Possible prompt injection",
        str(entry.get("detail", "")),
        "Text an agent wrote or read looks like it is trying to give instructions or hide content. "
        "Allow if it is harmless (delegation resumes). Block to move the file to .hivemind/quarantine/.",
        meta,
        [
            ("Block (quarantine)", "block", "error"),
            ("Later", "later", "default"),
            ("Allow (resume)", "allow", "success"),
        ],
        default="block",
    )
