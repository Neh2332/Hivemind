from __future__ import annotations

import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

Tier = Literal["chat", "work", "deep"]
Role = Literal[
    "developer",
    "reviewer",
    "researcher",
    "designer",
    "release",
    "analyst",
    "writer",
    "planner",
    "custom",
]
Effort = Literal["low", "medium", "high", "xhigh", "max"]
Priority = Literal["high", "normal", "low"]

TIER_SUFFIX: dict[str, str] = {"chat": "-chat", "work": "", "deep": "-deep"}
TIER_MODEL: dict[str, str] = {"chat": "haiku", "work": "sonnet", "deep": "opus"}
MODEL_TIER: dict[str, str] = {v: k for k, v in TIER_MODEL.items()}
ALL_TOOLS = [
    "Read",
    "Grep",
    "Glob",
    "Edit",
    "Write",
    "Bash",
    "PowerShell",
    "WebFetch",
    "WebSearch",
    "NotebookEdit",
]
AGENT_COLORS = ["red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"]
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
RESERVED_IDS = {"manager", "ask", "ask-quick", "intern", "architect", "user", "hivemind"}

DEFAULT_DOCS_ALLOWLIST = [
    "github.com",
    "raw.githubusercontent.com",
    "docs.github.com",
    "developer.mozilla.org",
    "reactnative.dev",
    "docs.expo.dev",
    "react.dev",
    "www.typescriptlang.org",
    "nodejs.org",
    "www.npmjs.com",
    "developer.apple.com",
    "developer.android.com",
    "docs.python.org",
    "pypi.org",
    "stackoverflow.com",
    "code.claude.com",
    "docs.claude.com",
]


class Agent(BaseModel):
    id: str
    name: str
    purpose: str
    persona: str = ""
    role: Role = "custom"
    tiers: list[Tier] = Field(default_factory=lambda: ["chat", "work"])
    tools: list[str] = Field(default_factory=lambda: ["Read", "Grep", "Glob"])
    paths: list[str] = Field(default_factory=lambda: ["."])
    talks_to: list[str] = Field(default_factory=lambda: ["manager"])
    color: str = "blue"
    effort: dict[str, Effort] = Field(default_factory=dict)

    @field_validator("id")
    @classmethod
    def _id_format(cls, v: str) -> str:
        if not ID_RE.match(v):
            raise ValueError("id must be lowercase letters, digits and dashes (a-z0-9-)")
        if v in RESERVED_IDS:
            raise ValueError(f"id '{v}' is reserved")
        if v.endswith("-chat") or v.endswith("-deep"):
            raise ValueError("id must not end with -chat or -deep (those are tier suffixes)")
        return v

    @field_validator("name", "purpose")
    @classmethod
    def _required(cls, v: str) -> str:
        if not v or not v.strip():
            raise ValueError("is required")
        return v.strip()

    @field_validator("tiers")
    @classmethod
    def _tiers(cls, v: list[str]) -> list[str]:
        if not v:
            raise ValueError("pick at least one tier")
        order = ["chat", "work", "deep"]
        return sorted(set(v), key=order.index)

    @field_validator("tools")
    @classmethod
    def _tools(cls, v: list[str]) -> list[str]:
        unknown = [t for t in v if t not in ALL_TOOLS]
        if unknown:
            raise ValueError(f"unknown tools: {', '.join(unknown)}")
        return [t for t in ALL_TOOLS if t in v]

    @field_validator("color")
    @classmethod
    def _color(cls, v: str) -> str:
        if v not in AGENT_COLORS:
            raise ValueError(f"color must be one of {', '.join(AGENT_COLORS)}")
        return v

    def variant(self, tier: str) -> str:
        return self.id + TIER_SUFFIX[tier]


class ManagerConfig(BaseModel):
    model: Literal["opus", "sonnet"] = "opus"
    effort: Effort = "high"


class Team(BaseModel):
    version: int = 1
    manager: ManagerConfig = Field(default_factory=ManagerConfig)
    memory: Literal["native", "claude-mem"] = "native"
    approve_plans: bool = False
    use_branches: bool = False
    base_branch: str = ""
    effort: dict[Tier, Effort] = Field(
        default_factory=lambda: {"chat": "high", "work": "high", "deep": "high"}
    )
    caps: dict[Tier, int] = Field(default_factory=dict)
    model_caps: dict[Literal["haiku", "sonnet", "opus"], int] = Field(default_factory=dict)
    sound: bool = False
    docs_allowlist: list[str] = Field(default_factory=lambda: list(DEFAULT_DOCS_ALLOWLIST))
    agents: list[Agent] = Field(default_factory=list)

    @model_validator(mode="after")
    def _graph(self) -> Team:
        seen: set[str] = set()
        for agent in self.agents:
            if agent.id in seen:
                raise ValueError(f"agents: duplicate id '{agent.id}'")
            seen.add(agent.id)
        valid = seen | {"manager"}
        for agent in self.agents:
            for target in agent.talks_to:
                if target not in valid:
                    raise ValueError(
                        f"agents.{agent.id}.talks_to: '{target}' is not an agent id or 'manager'"
                    )
                if target == agent.id:
                    raise ValueError(f"agents.{agent.id}.talks_to: an agent cannot talk to itself")
        return self

    def get(self, agent_id: str) -> Agent | None:
        base = base_agent_id(agent_id)
        for agent in self.agents:
            if agent.id == base:
                return agent
        return None

    def effort_for(self, agent: Agent, tier: str) -> str:
        return agent.effort.get(tier) or self.effort.get(tier, "high")  # type: ignore[arg-type]

    def mutual(self, a: str, b: str) -> bool:
        def lists(x: str, y: str) -> bool:
            if x == "manager":
                return True
            ag = self.get(x)
            return bool(ag and y in ag.talks_to)

        return lists(a, b) and lists(b, a)


def base_agent_id(variant: str) -> str:
    for suffix in ("-chat", "-deep"):
        if variant.endswith(suffix):
            return variant[: -len(suffix)]
    return variant


def tier_of(variant: str) -> str:
    if variant.endswith("-chat"):
        return "chat"
    if variant.endswith("-deep"):
        return "deep"
    if variant in ("ask-quick", "intern"):
        return "chat"
    if variant in ("manager", ""):
        return "deep"
    return "work"


TaskStatus = Literal[
    "backlog",
    "planning",
    "plan_review",
    "in_progress",
    "in_review",
    "needs_approval",
    "changes_requested",
    "done",
]
STATUSES: list[str] = list(TaskStatus.__args__)  # type: ignore[attr-defined]
BOARD_COLUMNS: list[tuple[str, list[str]]] = [
    ("Backlog", ["backlog"]),
    ("In progress", ["planning", "plan_review", "in_progress", "changes_requested"]),
    ("In review", ["in_review"]),
    ("Needs approval", ["needs_approval"]),
    ("Done", ["done"]),
]
COLUMN_STATUS: dict[str, str] = {
    "Backlog": "backlog",
    "In progress": "in_progress",
    "In review": "in_review",
    "Needs approval": "needs_approval",
    "Done": "done",
}
TASK_SECTIONS = ["Goal", "Acceptance criteria", "Log", "Summary", "Review", "User notes"]


class Task(BaseModel):
    id: int
    title: str
    status: TaskStatus = "backlog"
    kind: Literal["dev", "quick"] = "dev"
    assignee: str = ""
    branch: str = ""
    created: str = ""
    plan_review: str = ""
    review: str = ""
    plan_approved: bool = False
    sections: dict[str, str] = Field(default_factory=dict)
    path: str = ""
    extra: dict = Field(default_factory=dict)

    @property
    def stem(self) -> str:
        from pathlib import Path

        return Path(self.path).stem if self.path else f"{self.id:04d}"

    @property
    def log_lines(self) -> list[str]:
        return [ln for ln in self.sections.get("Log", "").splitlines() if ln.strip()]

    @property
    def needs_you(self) -> list[str]:
        open_items = []
        for line in self.log_lines:
            low = line.lower()
            if "! needs you" in low or "! injection suspected" in low:
                if "[resolved]" not in low:
                    open_items.append(line)
        return open_items

    @property
    def last_status_line(self) -> str:
        for line in reversed(self.log_lines):
            if "status:" in line.lower():
                return line.split("status:", 1)[1].strip() if "status:" in line else line
        return ""

    @property
    def verdict(self) -> str:
        if self.review:
            return self.review.upper()
        text = self.sections.get("Review", "")
        if re.search(r"\bPASS\b", text):
            return "PASS"
        if re.search(r"\bFAIL\b", text):
            return "FAIL"
        return ""


class Message(BaseModel):
    ts: str
    sender: str
    recipient: str
    task: int | None = None
    body: str
    channel: str = ""
    signed: bool = False
    flags: list[str] = Field(default_factory=list)


class Event(BaseModel):
    ts: str
    type: str
    agent: str = "manager"
    task: int | None = None
    detail: str = ""
    tool: str = ""
    session: str = ""
    extra: dict = Field(default_factory=dict)

    @property
    def when(self) -> datetime | None:
        try:
            return datetime.fromisoformat(self.ts.replace("Z", "+00:00"))
        except ValueError:
            return None


class WorkspaceEntry(BaseModel):
    slug: str
    name: str
    path: str
    color: str = "blue"
    icon: str = "◆"
    priority: Priority = "normal"
    paused: bool = False
    archived: bool = False
    created: str = ""
    template: str = "blank"


class Defaults(BaseModel):
    workspaces_root: str = ""
    usage_soft_cap_tokens_per_day: int = 0
    compact_pct: int = 30
    effort: Effort = "high"
    memory: Literal["native", "claude-mem"] = "native"
    sound: bool = False
    theme: str = "hivemind-dark"
