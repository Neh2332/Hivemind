from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from hivemind import beads, paths

REAL_LIST = [
    {"id": "app-q39", "title": "First task", "description": "desc one", "status": "open", "priority": 1, "issue_type": "task",
     "created_at": "2026-11-12T20:23:53Z", "updated_at": "2026-11-12T20:23:53Z", "dependency_count": 0, "dependent_count": 1, "comment_count": 0},
    {"id": "app-0eg", "title": "Second task", "status": "open", "priority": 2, "issue_type": "feature",
     "created_at": "2026-11-12T20:23:54Z", "updated_at": "2026-11-12T20:23:54Z",
     "dependencies": [{"issue_id": "app-0eg", "depends_on_id": "app-q39", "type": "blocks", "created_at": "2026-11-12T20:23:54Z", "metadata": "{}"}],
     "dependency_count": 1, "dependent_count": 0, "comment_count": 0},
]
REAL_SHOW = {"id": "app-0eg", "title": "Second task", "status": "open", "priority": 2, "issue_type": "feature",
             "dependencies": [{"id": "app-q39", "title": "First task", "status": "open", "priority": 1, "issue_type": "task", "dependency_type": "blocks"}]}


def calls() -> list[list[str]]:
    log = Path(os.environ["FAKE_BD_LOG"])
    return [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()] if log.exists() else []


@pytest.fixture
def bd_root(tmp_path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    assert beads.init(root).ok
    return root


def test_normalize_real_list_shape():
    first, second = (beads.normalize(r) for r in REAL_LIST)
    assert first == {"id": "app-q39", "title": "First task", "status": "open", "priority": 1, "type": "task", "labels": [],
                     "assignee": "", "description": "desc one", "blocked_by": []}
    assert second["type"] == "feature" and second["blocked_by"] == ["app-q39"]


def test_normalize_show_shape_and_variants():
    assert beads.normalize(REAL_SHOW)["blocked_by"] == ["app-q39"]
    assert beads.normalize({"id": "x", "type": "bug", "priority": "P3", "labels": ["ui", "p"]})["type"] == "bug"
    assert beads.normalize({"priority": "P3"})["priority"] == 3
    assert beads.normalize({"priority": True})["priority"] is None
    assert beads.normalize({"priority": "high"})["priority"] is None
    assert beads.normalize({})["priority"] is None and beads.normalize({})["labels"] == []
    assert beads.normalize("junk")["id"] == ""
    deps = [{"depends_on_id": "a", "type": "blocks"}, {"depends_on_id": "p", "type": "parent-child"}, "b", {"id": "c"}, 5]
    assert beads.normalize({"dependencies": deps})["blocked_by"] == ["a", "b", "c"]


def test_bd_exe_prefers_env_then_native_exe(tmp_path, monkeypatch):
    assert beads.bd_exe().endswith("fake_bd.py")
    monkeypatch.delenv("HIVEMIND_BD")
    npm = tmp_path / "npm"
    native = npm / "node_modules" / "@beads" / "bd" / "bin" / "bd.exe"
    native.parent.mkdir(parents=True)
    (npm / "bd.cmd").write_text("@echo off\n", encoding="utf-8")
    monkeypatch.setattr(paths, "safe_which", lambda n: str(npm / "bd.cmd") if n == "bd" else None)
    assert beads.bd_exe() == str(npm / "bd.cmd")
    native.write_bytes(b"MZ")
    assert beads.bd_exe() == str(native)
    monkeypatch.setattr(paths, "safe_which", lambda n: None)
    assert beads.bd_exe() is None
    assert not beads.ready(tmp_path).ok and "not installed" in beads.ready(tmp_path).error


def test_init_only_once(tmp_path):
    root = tmp_path / "p"
    root.mkdir()
    assert beads.init(root).ok and (root / ".beads").is_dir()
    assert beads.init(root).ok
    assert [c[0] for c in calls()].count("init") == 1
    assert calls()[0] == ["init", "--quiet", "--stealth"]


def test_create_ready_list_and_status(bd_root):
    a = beads.create(bd_root, "First task", priority=1, description="desc one")
    assert a.ok and a.data["id"] == "bd-1" and a.data["type"] == "task" and a.data["priority"] == 1
    b = beads.create(bd_root, "-tricky title", type="feature", blocked_by=["bd-1"])
    assert b.ok and b.data["title"] == "-tricky title"
    assert ["create", "--title=-tricky title", "-t", "feature", "-p", "2", "--deps", "blocked-by:bd-1", "--json"] in calls()
    ready = beads.ready(bd_root)
    assert ready.ok and [i["id"] for i in ready.data] == ["bd-1"]
    listed = beads.issues(bd_root)
    assert [i["blocked_by"] for i in listed.data] == [[], ["bd-1"]]
    assert beads.set_status(bd_root, "bd-1", "claim").data["status"] == "in_progress"
    assert beads.set_status(bd_root, "bd-2", "block").data["status"] == "blocked"
    assert beads.set_status(bd_root, "bd-2", "reopen").data["status"] == "open"
    closed = beads.set_status(bd_root, "bd-1", "close")
    assert closed.ok and closed.data["status"] == "closed"
    assert ["close", "bd-1", "--reason=Closed in Hivemind", "--json"] in calls()
    assert [i["id"] for i in beads.ready(bd_root).data] == ["bd-2"]
    assert len(beads.issues(bd_root, include_closed=False).data) == 1
    assert beads.counts(beads.issues(bd_root).data) == {"open": 1, "in_progress": 0, "blocked": 0, "closed": 1, "total": 2}
    assert ["list", "--all", "-n", "500", "--json"] in calls() and ["ready", "-n", "50", "--json"] in calls()


def test_parent_and_reason(bd_root):
    epic = beads.create(bd_root, "Epic", type="epic")
    story = beads.create(bd_root, "Story", type="story", parent=epic.data["id"])
    assert story.ok and story.data["type"] == "story"
    assert beads.set_status(bd_root, story.data["id"], "close", "  shipped it ").ok
    assert ["close", "bd-2", "--reason=shipped it", "--json"] in calls()


def test_errors_come_back_as_messages(bd_root, tmp_path):
    res = beads.set_status(bd_root, "bd-99", "close")
    assert not res.ok and 'no issue found matching "bd-99"' in res.error
    plain = tmp_path / "plain"
    plain.mkdir()
    assert "no beads database" in beads.ready(plain).error


@pytest.mark.parametrize("kwargs", [
    {"title": ""}, {"title": "x" * 201}, {"title": "ok", "type": "decision"}, {"title": "ok", "priority": 5},
    {"title": "ok", "priority": True}, {"title": "ok", "blocked_by": ["bad id"]}, {"title": "ok", "parent": "--evil"},
    {"title": "ok", "description": "d" * 5001},
])
def test_create_validates(bd_root, kwargs):
    with pytest.raises(ValueError):
        beads.create(bd_root, **kwargs)


@pytest.mark.parametrize("issue_id, action", [("-x", "close"), ("a b", "claim"), ("x" * 65, "claim"), ("bd-1", "delete")])
def test_set_status_validates(bd_root, issue_id, action):
    with pytest.raises(ValueError):
        beads.set_status(bd_root, issue_id, action)


@pytest.mark.parametrize("text, char", [("a & b", "&"), ("a | b", "|"), ("50%", "%"), ('say "hi"', '"'), ("wow!", "!"), ("two\nlines", "a line break")])
def test_cmd_shim_refuses_metacharacters(bd_root, monkeypatch, tmp_path, text, char):
    shim = tmp_path / "bd.cmd"
    shim.write_text("@echo off\n", encoding="utf-8")
    monkeypatch.setenv("HIVEMIND_BD", str(shim))
    res = beads.create(bd_root, text)
    assert not res.ok and res.error == f"That text has a character Windows can't pass to bd safely: {char}"
    assert calls() == [["init", "--quiet", "--stealth"]]


def test_plain_text_passes_the_cmd_guard():
    assert beads._unsafe_for_cmd("C:/npm/bd.cmd", ["create", "--title=Fix login (form)", "--deps", "blocked-by:bd-1"]) == ""
    assert beads._unsafe_for_cmd("C:/npm/bd.exe", ["create", "--title=a & b"]) == ""


def test_non_json_output_is_an_error(bd_root, tmp_path, monkeypatch):
    script = tmp_path / "weird_bd.py"
    script.write_text("print('hello')\n", encoding="utf-8")
    monkeypatch.setenv("HIVEMIND_BD", str(script))
    res = beads.ready(bd_root)
    assert not res.ok and "did not answer with JSON" in res.error


def test_beads_uses_only_stdlib_and_paths():
    src = Path(beads.__file__).read_text(encoding="utf-8")
    for bad in ("socket", "urllib", "http.client", "shell=True", "ghclient", "gitclient"):
        assert bad not in src
