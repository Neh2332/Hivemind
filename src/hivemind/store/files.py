from __future__ import annotations

import json
import os
import re
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml
from pydantic import ValidationError

from hivemind import atomicio, filelock
from hivemind.paths import WorkspacePaths, slugify
from hivemind.store.models import TASK_SECTIONS, Event, Message, Task, Team

SIGNATURE = "Message from Claude Agent🤖"
HEADER_RE = re.compile(
    r"^### (?P<ts>\S+) (?P<sender>[\w-]+) -> (?P<recipient>[\w-]+)(?: \[task (?P<task>\d+)\])?\s*$"
)
PRIVILEGED_RE = re.compile(
    r"\b(merge|push|main|secrets?|api[ _-]?keys?|keys?|tokens?|credentials?|\.env)\b", re.I
)


CHANNEL_FRESH_NS = 2_000_000_000
_YAML_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)


def safe_yaml(text: str):
    return yaml.load(text, Loader=_YAML_LOADER)


class TeamError(Exception):
    def __init__(self, messages: list[str]):
        super().__init__("\n".join(messages))
        self.messages = messages


def now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def read_text(path: Path) -> str:
    for attempt in range(5):
        try:
            return path.read_text(encoding="utf-8", errors="replace")
        except PermissionError:
            time.sleep(0.01 * (attempt + 1))
    return path.read_text(encoding="utf-8", errors="replace")


def write_text(path: Path, text: str) -> None:
    atomicio.write_text(path, text)


def append_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(10):
        try:
            with open(path, "a", encoding="utf-8", newline="\n") as fh:
                fh.write(text)
            return
        except PermissionError:
            time.sleep(0.01 * (attempt + 1))
    with open(path, "a", encoding="utf-8", newline="\n") as fh:
        fh.write(text)


def format_validation_error(err: ValidationError) -> list[str]:
    out = []
    for e in err.errors():
        loc = ".".join(str(p) for p in e["loc"])
        msg = e["msg"].removeprefix("Value error, ")
        out.append(f"{loc}: {msg}" if loc else msg)
    return out


def parse_team(text: str) -> Team:
    try:
        data = safe_yaml(text) or {}
    except yaml.YAMLError as exc:
        raise TeamError([f"team.yaml is not valid YAML: {exc}"]) from exc
    if not isinstance(data, dict):
        raise TeamError(["team.yaml must be a mapping at the top level"])
    try:
        return Team.model_validate(data)
    except ValidationError as exc:
        messages = format_validation_error(exc)
        agents = data.get("agents") or []
        named = []
        for m in messages:
            match = re.match(r"agents\.(\d+)\.(.*)", m)
            if match and int(match.group(1)) < len(agents):
                aid = (agents[int(match.group(1))] or {}).get("id", match.group(1))
                named.append(f"agents.{aid}.{match.group(2)}")
            else:
                named.append(m)
        raise TeamError(named) from exc


def load_team(paths: WorkspacePaths) -> Team:
    if not paths.team.exists():
        return Team()
    return parse_team(read_text(paths.team))


def dump_team(team: Team) -> str:
    data = team.model_dump(mode="json")
    for agent in data["agents"]:
        if not agent.get("effort"):
            agent.pop("effort", None)
    if not data.get("caps"):
        data.pop("caps", None)
    if not data.get("model_caps"):
        data.pop("model_caps", None)
    return "# Hivemind team. Source of truth for agents and the talk graph.\n" + yaml.safe_dump(
        data, sort_keys=False, allow_unicode=True, width=100
    )


def save_team(paths: WorkspacePaths, team: Team) -> None:
    Team.model_validate(team.model_dump())
    write_text(paths.team, dump_team(team))


FRONT_RE = re.compile(r"\A---\s*\n(.*?)\n---\s*\n?", re.S)
SECTION_RE = re.compile(r"^## (.+?)\s*$", re.M)
HEADING_RE = re.compile(r"^(\\*)## ", re.M)
ESCAPED_HEADING_RE = re.compile(r"^\\(\\*## )", re.M)
TASK_FIELDS = ["id", "title", "status", "kind", "assignee", "branch", "created", "plan_review", "review", "plan_approved"]


def parse_task(text: str, path: str = "") -> Task:
    match = FRONT_RE.match(text)
    if not match:
        raise ValueError("task file has no front matter")
    meta = safe_yaml(match.group(1)) or {}
    if not isinstance(meta, dict):
        raise ValueError("front matter is not a mapping")
    body = text[match.end():]
    sections: dict[str, str] = {}
    parts = SECTION_RE.split(body)
    for i in range(1, len(parts), 2):
        name = re.sub(r"\s*\(.*\)$", "", parts[i]).strip()
        sections[name] = ESCAPED_HEADING_RE.sub(r"\1", parts[i + 1].strip("\n"))
    extra = {k: v for k, v in meta.items() if k not in TASK_FIELDS}
    fields = {k: meta[k] for k in TASK_FIELDS if k in meta and meta[k] is not None}
    for key in ("created", "branch", "assignee", "plan_review", "review"):
        if key in fields:
            fields[key] = str(fields[key])
    from hivemind.policy import parse_front

    strict = parse_front(text)
    for key in ("status", "kind", "plan_review", "review"):
        value = strict.get(key)
        if isinstance(value, str) and value:
            fields[key] = value
        else:
            fields.pop(key, None)
    if strict.get("plan_approved") is True:
        fields["plan_approved"] = True
    else:
        fields.pop("plan_approved", None)
    return Task(**fields, sections=sections, path=path, extra=extra)


def dump_task(task: Task) -> str:
    meta: dict[str, Any] = {
        "id": task.id,
        "title": task.title,
        "status": task.status,
        "kind": task.kind,
        "assignee": task.assignee,
        "branch": task.branch,
        "created": task.created,
    }
    if task.plan_review:
        meta["plan_review"] = task.plan_review
    if task.review:
        meta["review"] = task.review
    if task.plan_approved:
        meta["plan_approved"] = True
    meta.update(task.extra)
    head = yaml.safe_dump(meta, sort_keys=False, allow_unicode=True, width=200).strip()
    names = list(TASK_SECTIONS) + [s for s in task.sections if s not in TASK_SECTIONS]
    body = []
    for name in names:
        content = HEADING_RE.sub(r"\\\1## ", task.sections.get(name, "").strip("\n"))
        body.append(f"## {name}\n{content}\n" if content else f"## {name}\n")
    return f"---\n{head}\n---\n" + "\n".join(body)


def task_files(paths: WorkspacePaths) -> list[Path]:
    if not paths.tasks.exists():
        return []
    return sorted(p for p in paths.tasks.glob("*.md") if re.match(r"^\d+-", p.name))


def load_tasks(paths: WorkspacePaths) -> tuple[list[Task], list[str]]:
    tasks, errors = [], []
    for p in task_files(paths):
        try:
            tasks.append(parse_task(read_text(p), str(p)))
        except Exception as exc:
            errors.append(f"{p.name}: {exc}")
    return tasks, errors


def find_task(paths: WorkspacePaths, task_id: int) -> Path | None:
    for p in task_files(paths):
        if p.name.startswith(f"{task_id:04d}-"):
            return p
    return None


def load_task(paths: WorkspacePaths, task_id: int) -> Task | None:
    p = find_task(paths, task_id)
    if not p:
        return None
    try:
        return parse_task(read_text(p), str(p))
    except ValidationError as exc:
        raise ValueError(f"{p.name}: {'; '.join(format_validation_error(exc))}") from exc
    except (ValueError, yaml.YAMLError) as exc:
        raise ValueError(f"{p.name}: {exc}") from exc


def save_task(task: Task) -> None:
    write_text(Path(task.path), dump_task(task))


def next_task_id(paths: WorkspacePaths) -> int:
    ids = [int(p.name.split("-", 1)[0]) for p in task_files(paths)]
    return max(ids, default=0) + 1


def create_task(
    paths: WorkspacePaths,
    title: str,
    assignee: str = "",
    kind: str = "dev",
    goal: str = "",
    criteria: str = "",
    branch: bool = False,
) -> Task:
    paths.tasks.mkdir(parents=True, exist_ok=True)
    with filelock.workspace_lock(paths.root, "tasks", filelock.USER_WAIT_S):
        tid = next_task_id(paths)
        for _ in range(50):
            stem = f"{tid:04d}-{slugify(title)[:40].strip('-')}"
            task = Task(
                id=tid,
                title=title,
                status="backlog",
                kind=kind,  # type: ignore[arg-type]
                assignee=assignee,
                branch=f"hivemind/{stem}" if branch and kind == "dev" else "",
                created=now_iso(),
                sections={"Goal": goal, "Acceptance criteria": criteria},
                path=str(paths.tasks / f"{stem}.md"),
            )
            if find_task(paths, tid) is None:
                try:
                    fd = os.open(task.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
                except FileExistsError:
                    fd = None
                if fd is not None:
                    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
                        fh.write(dump_task(task))
                    return task
            tid += 1
    raise OSError("could not reserve a task id")


def append_task_log(task: Task, line: str) -> None:
    current = task.sections.get("Log", "").rstrip("\n")
    stamp = now_iso()
    entry = line if line.startswith("- ") else f"- {stamp} {line}"
    task.sections["Log"] = f"{current}\n{entry}".strip("\n")


def channel_name(a: str, b: str) -> str:
    x, y = sorted([a, b])
    return f"{x}--{y}"


def parse_channel(text: str, channel: str = "") -> list[Message]:
    messages: list[Message] = []
    current: dict | None = None
    lines: list[str] = []

    def flush() -> None:
        if current is None:
            return
        body = "\n".join(lines).strip("\n")
        signed = body.rstrip().endswith(SIGNATURE)
        flags = []
        if not signed:
            flags.append("unsigned")
        if PRIVILEGED_RE.search(body.replace(SIGNATURE, "")):
            flags.append("privileged request")
        messages.append(
            Message(
                ts=current["ts"],
                sender=current["sender"],
                recipient=current["recipient"],
                task=int(current["task"]) if current["task"] else None,
                body=body,
                channel=channel,
                signed=signed,
                flags=flags,
            )
        )

    for line in text.splitlines():
        match = HEADER_RE.match(line)
        if match:
            flush()
            current = match.groupdict()
            lines = []
        elif current is not None:
            lines.append(line)
    flush()
    return messages


def load_channels(paths: WorkspacePaths) -> dict[str, list[Message]]:
    out: dict[str, list[Message]] = {}
    if not paths.channels.exists():
        return out
    for p in sorted(paths.channels.glob("*.md")):
        out[p.stem] = parse_channel(read_text(p), p.stem)
    return out


def format_message(sender: str, recipient: str, body: str, task: int | None = None, ts: str | None = None) -> str:
    stamp = ts or now_iso()
    tag = f" [task {task}]" if task is not None else ""
    text = re.sub(r"(?m)^###", " ###", body.rstrip())
    if not text.endswith(SIGNATURE):
        text = f"{text}\n{SIGNATURE}"
    return f"### {stamp} {sender} -> {recipient}{tag}\n{text}\n\n"


def send_message(paths: WorkspacePaths, sender: str, recipient: str, body: str, task: int | None = None) -> Path:
    path = paths.channels / f"{channel_name(sender, recipient)}.md"
    with filelock.workspace_lock(paths.root, "runtime", filelock.USER_WAIT_S):
        append_text(path, format_message(sender, recipient, body, task))
        record_channel_heads(paths, path)
    return path


def record_channel_heads(paths: WorkspacePaths, path: Path) -> None:
    def change(data: dict) -> bool:
        heads = data.get("channel_heads")
        if not isinstance(heads, dict):
            return False
        heads[path.name] = len(re.findall(r"(?m)^### \S+ ([\w-]+) -> ([\w-]+)", read_text(path)))
        stats = data.get("channel_stats")
        if not isinstance(stats, dict):
            stats = data["channel_stats"] = {}
        try:
            st = path.stat()
            stats[path.name] = None if time.time_ns() - st.st_mtime_ns < CHANNEL_FRESH_NS else [st.st_mtime_ns, st.st_size]
        except OSError:
            stats.pop(path.name, None)
        return True

    atomicio.update_json(paths.hm / "runtime.json", change, lock_path=filelock.workspace_lock_path(paths.root, "runtime"),
                         timeout=filelock.USER_WAIT_S)


@dataclass
class EventLoad:
    events: list[Event] = field(default_factory=list)
    skipped: int = 0
    offset: int = 0


def parse_event_line(line: str) -> Event | None:
    line = line.strip()
    if not line:
        return None
    try:
        data = json.loads(line)
        if not isinstance(data, dict) or "type" not in data or "ts" not in data:
            return None
        known = {k: data[k] for k in ("ts", "type", "agent", "task", "detail", "tool", "session") if k in data}
        if known.get("agent") is None:
            known.pop("agent", None)
        extra = {k: v for k, v in data.items() if k not in known}
        return Event(**known, extra=extra)
    except Exception:
        return None


def read_events(path: Path, offset: int = 0, limit_bytes: int | None = 4_000_000) -> EventLoad:
    result = EventLoad(offset=offset)
    if not path.exists():
        return EventLoad(offset=0)
    size = path.stat().st_size
    if offset > size:
        offset = 0
    truncated = False
    if limit_bytes and offset == 0 and size > limit_bytes:
        offset = size - limit_bytes
        truncated = True
    with open(path, "rb") as fh:
        fh.seek(offset)
        data = fh.read()
    if truncated:
        nl = data.find(b"\n")
        data = data[nl + 1:] if nl >= 0 else b""
        offset += nl + 1 if nl >= 0 else 0
    end = data.rfind(b"\n")
    if end < 0:
        return EventLoad(offset=offset)
    chunk = data[: end + 1]
    for raw in chunk.decode("utf-8", errors="replace").splitlines():
        if not raw.strip():
            continue
        ev = parse_event_line(raw)
        if ev is None:
            result.skipped += 1
        else:
            result.events.append(ev)
    result.offset = offset + end + 1
    return result


def write_event(paths: WorkspacePaths, event: dict) -> None:
    event.setdefault("ts", now_iso())
    append_text(paths.events, json.dumps(event, ensure_ascii=False) + "\n")


def load_json(path: Path, default: Any) -> Any:
    try:
        data = json.loads(read_text(path))
    except Exception:
        return default
    if isinstance(default, dict) and not isinstance(data, dict):
        return default
    return data


def save_json(path: Path, data: Any) -> None:
    write_text(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def load_yaml(path: Path, default: Any) -> Any:
    try:
        data = safe_yaml(read_text(path))
        return default if data is None else data
    except Exception:
        return default


def save_yaml(path: Path, data: Any) -> None:
    write_text(path, yaml.safe_dump(data, sort_keys=False, allow_unicode=True))
