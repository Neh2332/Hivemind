from __future__ import annotations

from pathlib import Path

import pytest

from hivemind.paths import WorkspacePaths
from hivemind.store.files import (
    TeamError,
    dump_task,
    dump_team,
    format_message,
    load_channels,
    load_tasks,
    load_team,
    parse_channel,
    parse_task,
    parse_team,
    read_events,
)


def test_team_round_trip(fixture_ws: Path):
    paths = WorkspacePaths(fixture_ws)
    team = load_team(paths)
    assert [a.id for a in team.agents] == ["dev", "reviewer"]
    again = parse_team(dump_team(team))
    assert again.model_dump() == team.model_dump()


def test_task_round_trip(fixture_ws: Path):
    paths = WorkspacePaths(fixture_ws)
    tasks, errors = load_tasks(paths)
    assert not errors
    t = tasks[0]
    assert t.id == 7 and t.status == "in_progress" and t.plan_review == "PASS"
    assert "Token registered" in t.sections["Acceptance criteria"]
    again = parse_task(dump_task(t), t.path)
    assert again.model_dump() == t.model_dump()
    assert t.needs_you and "APNs" in t.needs_you[0]


def test_channel_round_trip_and_flags(fixture_ws: Path):
    chans = load_channels(WorkspacePaths(fixture_ws))
    msgs = chans["dev--reviewer"]
    assert len(msgs) == 3
    assert msgs[0].signed and msgs[0].task == 7
    assert not msgs[2].signed
    assert "unsigned" in msgs[2].flags and "privileged request" in msgs[2].flags
    text = "".join(format_message(m.sender, m.recipient, m.body, m.task, m.ts) for m in msgs[:2])
    again = parse_channel(text, "dev--reviewer")
    assert [(m.sender, m.recipient, m.body) for m in again] == [(m.sender, m.recipient, m.body) for m in msgs[:2]]


def test_malformed_events_are_skipped_and_counted(fixture_ws: Path):
    res = read_events(WorkspacePaths(fixture_ws).events)
    assert len(res.events) == 2
    assert res.skipped == 2


def test_incremental_event_read(tmp_path: Path):
    p = tmp_path / "events.jsonl"
    p.write_text('{"ts":"2026-01-01T00:00:00Z","type":"stop"}\n', encoding="utf-8")
    first = read_events(p)
    with open(p, "a", encoding="utf-8") as fh:
        fh.write('{"ts":"2026-01-01T00:00:01Z","type":"prompt"}\n{"ts":"partial')
    second = read_events(p, first.offset)
    assert [e.type for e in second.events] == ["prompt"]


@pytest.mark.parametrize(
    "yaml_text, expected",
    [
        ("agents:\n  - id: Dev!\n    name: D\n    purpose: x\n", "agents.Dev!.id"),
        ("agents:\n  - id: dev\n    name: D\n    purpose: ''\n", "agents.dev.purpose"),
        ("agents:\n  - id: dev\n    name: D\n    purpose: x\n    talks_to: [ghost]\n", "ghost"),
        ("agents:\n  - id: a\n    name: A\n    purpose: x\n  - id: a\n    name: B\n    purpose: y\n", "duplicate id 'a'"),
        ("agents:\n  - id: dev\n    name: D\n    purpose: x\n    tools: [Teleport]\n", "unknown tools: Teleport"),
        ("agents: [\n", "not valid YAML"),
    ],
)
def test_invalid_team_names_the_field(yaml_text: str, expected: str):
    with pytest.raises(TeamError) as exc:
        parse_team(yaml_text)
    assert expected in str(exc.value)


def test_hash_in_title_round_trips(tmp_path: Path):
    from hivemind.store.files import create_task, load_task

    paths = WorkspacePaths(tmp_path)
    t = create_task(paths, "Fix issue #12", kind="quick")
    assert load_task(paths, t.id).title == "Fix issue #12"
    tasks, errors = load_tasks(paths)
    assert not errors and [x.title for x in tasks] == ["Fix issue #12"]


def test_heading_inside_section_text_cannot_replace_a_section(tmp_path: Path):
    from hivemind.store.files import append_task_log, create_task, load_task, save_task
    from hivemind.workflow import _append_log

    paths = WorkspacePaths(tmp_path)
    t = create_task(paths, "Notes", kind="quick")
    t.sections["Summary"] = "real summary"
    append_task_log(t, "dev: pasted\n## Summary\nold notes")
    save_task(t)
    text = Path(t.path).read_text(encoding="utf-8")
    assert "\n\\## Summary\nold notes" in text
    again = load_task(paths, t.id)
    assert again.sections["Summary"] == "real summary"
    assert "\n## Summary\nold notes" in again.sections["Log"]
    assert parse_task(dump_task(again), t.path).model_dump() == again.model_dump()
    Path(t.path).write_text(_append_log(text, "- hivemind: synced"), encoding="utf-8")
    synced = load_task(paths, t.id)
    assert synced.sections["Summary"] == "real summary"
    assert synced.sections["Log"].endswith("old notes\n- hivemind: synced")


def test_front_matter_that_is_not_a_mapping_is_a_clear_error(tmp_path: Path):
    from hivemind.store.files import load_task

    paths = WorkspacePaths(tmp_path)
    paths.tasks.mkdir(parents=True)
    (paths.tasks / "0001-x.md").write_text("---\n- title: x\n---\n## Goal\n", encoding="utf-8")
    with pytest.raises(ValueError, match="^0001-x.md: front matter is not a mapping$"):
        load_task(paths, 1)
    assert load_tasks(paths)[1] == ["0001-x.md: front matter is not a mapping"]
    (paths.tasks / "0001-x.md").write_text("---\ntitle: [x\n---\n## Goal\n", encoding="utf-8")
    with pytest.raises(ValueError, match="^0001-x.md: "):
        load_task(paths, 1)
    (paths.tasks / "0001-x.md").write_text("---\nid: x\ntitle: t\n---\n## Goal\n", encoding="utf-8")
    with pytest.raises(ValueError, match="^0001-x.md: id"):
        load_task(paths, 1)


def test_escaped_heading_lines_round_trip(tmp_path: Path):
    from hivemind.store.files import create_task, load_task, save_task

    paths = WorkspacePaths(tmp_path)
    t = create_task(paths, "Escapes", kind="quick")
    t.sections["Log"] = "\\## literal\n## heading\n\\\\## two"
    save_task(t)
    again = load_task(paths, t.id)
    assert again.sections["Log"] == "\\## literal\n## heading\n\\\\## two"
    assert "literal" not in again.sections and "heading" not in again.sections


def test_architect_id_is_reserved():
    from pydantic import ValidationError

    from hivemind.store.models import Agent

    with pytest.raises(ValidationError, match="reserved"):
        Agent(id="architect", name="A", purpose="p")
    assert Agent(id="watcher", name="W", purpose="p").id == "watcher"


def test_load_json_dict_default_rejects_other_types(tmp_path: Path):
    from hivemind.store.files import load_json

    p = tmp_path / "x.json"
    p.write_text("[1]", encoding="utf-8")
    assert load_json(p, {}) == {}
    assert load_json(p, []) == [1]
