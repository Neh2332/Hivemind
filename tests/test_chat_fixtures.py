from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

FIXTURES = Path(__file__).parent / "fixtures" / "chat"
SCENARIOS = ["basic", "plan", "interrupt", "steer", "model", "mode", "slash", "subagent", "resume", "env", "hooks", "memory", "orphan", "ratelimit", "askrule"]
DIRS = {"out", "in", "can_use_tool", "hook", "note"}
PRIVATE = re.compile(r"[A-Za-z]:[\\/]+Users|/home/|/Users/|AppData|America/Toronto|[\w.+-]+@[\w-]+\.[\w.-]+|\bsk-[A-Za-z0-9_-]{8,}", re.I)
ACCOUNT_KEYS = {"email", "emailAddress", "organization", "organization_uuid", "organizationName", "organizationUuid", "account", "account_uuid", "accountUuid", "orgName", "orgId"}


def rows(name: str) -> list[dict]:
    return [json.loads(line) for line in (FIXTURES / f"{name}.ndjson").read_text(encoding="utf-8").splitlines() if line.strip()]


def joined_deltas(data: list[dict]) -> list[str]:
    open_blocks: dict[tuple, list[str]] = {}
    done: list[str] = []
    for row in data:
        raw = row.get("raw") or {}
        event = raw.get("event") if raw.get("type") == "stream_event" else None
        if not event:
            continue
        key = (raw.get("parent_tool_use_id"), event.get("index"))
        if event.get("type") == "content_block_start":
            open_blocks[key] = []
        elif event.get("type") == "content_block_delta":
            delta = event["delta"]
            open_blocks.setdefault(key, []).append(delta.get("text") or delta.get("partial_json") or delta.get("thinking") or "")
        elif event.get("type") == "content_block_stop":
            done.append("".join(open_blocks.pop(key, [])))
    return done + ["".join(v) for v in open_blocks.values()]


def home_name_pattern():
    name = Path.home().name
    if not name or name == "USER":
        return None
    forms = {name, name.replace(" ", "-"), name.replace(" ", "_")}
    return re.compile("|".join(re.escape(f) for f in forms))


def keys(value):
    if isinstance(value, dict):
        for k, v in value.items():
            yield k
            yield from keys(v)
    elif isinstance(value, list):
        for v in value:
            yield from keys(v)


@pytest.mark.parametrize("name", SCENARIOS)
def test_fixture_exists_and_is_clean(name):
    path = FIXTURES / f"{name}.ndjson"
    assert path.is_file(), name
    text = path.read_text(encoding="utf-8")
    data = rows(name)
    assert data
    mine = home_name_pattern()
    for chunk in [text, *joined_deltas(data)]:
        assert not PRIVATE.search(chunk), PRIVATE.search(chunk).group(0)
        if mine and mine.search(chunk):
            pytest.fail("home user name found")
    for row in data:
        assert row["dir"] in DIRS, row
    assert not ACCOUNT_KEYS & set(keys(data)), name


@pytest.mark.parametrize("name", SCENARIOS)
def test_fixture_has_frames_or_is_a_note_only_scenario(name):
    dirs = {r["dir"] for r in rows(name)}
    assert "note" in dirs
    if name != "orphan":
        assert "out" in dirs


def test_ratelimit_fixture_says_whether_it_is_synthetic():
    flags = [r["synthetic"] for r in rows("ratelimit") if r["dir"] == "note" and "synthetic" in r]
    assert flags and all(isinstance(f, bool) for f in flags)
    types = {r["raw"].get("type") for r in rows("ratelimit") if r["dir"] == "out"}
    assert {"rate_limit_event", "result"} <= types


def test_session_ids_are_replaced_by_one_fixed_value_per_scenario():
    ids = {r["raw"]["session_id"] for r in rows("basic") if r["dir"] == "out" and "session_id" in r["raw"]}
    assert len(ids) == 1
