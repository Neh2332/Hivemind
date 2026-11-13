from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

CHARS_PER_TOKEN = 4
BUDGETS = {
    "manager": 15_000,
    "agent": 10_000,
    "deep": 12_000,
    "worker": 6_000,
    "handoff": 8_000,
    "claude_md": 24_000,
}
WHAT = {
    "manager": "read on every manager turn",
    "agent": "read each time that agent runs",
    "deep": "read each time that Opus planner runs",
    "worker": "read when the worker runs",
    "handoff": "read at the start of every session",
    "claude_md": "your CLAUDE.md, read on every turn",
}


@dataclass
class Item:
    name: str
    kind: str
    chars: int
    budget: int

    @property
    def tokens(self) -> int:
        return self.chars // CHARS_PER_TOKEN

    @property
    def over(self) -> bool:
        return self.chars > self.budget

    def line(self) -> str:
        mark = "over budget" if self.over else "ok"
        return f"{self.name}: about {self.tokens:,} tokens ({self.chars:,} of {self.budget:,} characters, {WHAT[self.kind]}) {mark}"


def _size(path: Path) -> int:
    try:
        return len(path.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return 0


def manager_section(root: Path) -> int:
    from hivemind.gen.manager import END, START

    try:
        text = (root / "CLAUDE.local.md").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return 0
    head = START.split(" (")[0]
    if head not in text or END not in text:
        return 0
    return len(head + text.split(head, 1)[1].split(END, 1)[0] + END)


def report(root: Path) -> list[Item]:
    items = [Item("Manager instructions (CLAUDE.local.md)", "manager", manager_section(root), BUDGETS["manager"])]
    agents = root / ".claude" / "agents"
    if agents.is_dir():
        for p in sorted(agents.glob("*.md")):
            kind = "deep" if p.stem.endswith("-deep") else "worker" if p.stem.startswith("w-") else "agent"
            items.append(Item(f"Agent {p.stem}", kind, _size(p), BUDGETS[kind]))
    handoff = root / ".hivemind" / "memory" / "handoff.md"
    if handoff.exists():
        items.append(Item("Memory handoff (.hivemind/memory/handoff.md)", "handoff", _size(handoff), BUDGETS["handoff"]))
    claude_md = root / "CLAUDE.md"
    if claude_md.exists():
        items.append(Item("Your CLAUDE.md", "claude_md", _size(claude_md), BUDGETS["claude_md"]))
    return items


def warnings(root: Path) -> list[str]:
    return [i.line() for i in report(root) if i.over]
