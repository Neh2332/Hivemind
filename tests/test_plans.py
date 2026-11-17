from __future__ import annotations

import json
import os
import time
from pathlib import Path
from uuid import uuid4

import pytest

from hivemind import plans
from hivemind.paths import encode_project_dir


def claude() -> Path:
    return Path(os.environ["CLAUDE_CONFIG_DIR"])


def _line(obj) -> str:
    return json.dumps(obj, separators=(",", ":"))


def _filler(n: int) -> list[str]:
    out: list[str] = []
    size = 0
    while size < n:
        line = _line({"type": "assistant", "text": "x" * 1000})
        out.append(line)
        size += len(line) + 1
    return out


def transcript(ws: Path, slug=None, cwd=None, pad=0, mention=None, after=0) -> Path:
    folder = claude() / "projects" / encode_project_dir(ws.resolve())
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{uuid4()}.jsonl"
    lines = [_line({"type": "user", "message": {"content": "hi"}}) for _ in range(3)]
    lines += _filler(pad)
    if slug:
        obj = {"type": "user", "slug": slug, "sessionId": path.stem}
        if cwd is not None:
            obj["cwd"] = str(cwd)
        lines.append(_line(obj))
    if mention:
        lines.append(_line({"type": "user", "message": {"content": [{"type": "tool_result", "content": f'"slug":"{mention}"'}]}}))
    lines += _filler(after)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def plan(folder: Path, name: str, text: str = "# Plan\n", mtime: float | None = None) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{name}.md"
    path.write_bytes(text.encode("utf-8"))
    if mtime is not None:
        os.utime(path, (mtime, mtime))
    return path


def settings(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"plansDirectory": value}), encoding="utf-8")


def names(idx, source=None) -> list[str]:
    return [pf.name for pf in idx.files if source is None or pf.source == source]


def pf_for(path: Path) -> plans.PlanFile:
    st = path.stat()
    return plans.PlanFile("task", path.stem, path, path.parent, st.st_mtime, st.st_size, st.st_mtime_ns, False)


@pytest.fixture(autouse=True)
def _fresh():
    plans.clear_caches()
    yield
    plans.clear_caches()


@pytest.fixture
def ws(tmp_path) -> Path:
    root = tmp_path / "ws"
    (root / ".hivemind" / "plans").mkdir(parents=True)
    return root


def task_dir(ws: Path) -> Path:
    return ws / ".hivemind" / "plans"


def test_task_plans_newest_first(ws):
    now = time.time()
    a = plan(task_dir(ws), "0001-alpha", "# Alpha\n", now - 100)
    b = plan(task_dir(ws), "0002-beta", "# Beta plan\n", now - 10)
    idx = plans.index(ws)
    assert names(idx) == ["0002-beta", "0001-alpha"]
    first, second = idx.files
    assert first.source == "task" and first.size == b.stat().st_size and first.modified == b.stat().st_mtime
    assert second.size == a.stat().st_size and not first.agent
    assert not idx.truncated and not idx.partial


def test_heading_after_status_line(ws):
    path = plan(task_dir(ws), "0001-x", "Status: draft\n\nIntro\n\n# Real title #\n\n## Later\n")
    assert plans.title_of(pf_for(path)) == "Real title"


def test_heading_inside_fence_is_skipped(ws):
    path = plan(task_dir(ws), "0001-x", "```\n# Not this\n```\n## Yes this ##\n")
    assert plans.title_of(pf_for(path)) == "Yes this"


def test_no_heading_gives_none(ws):
    path = plan(task_dir(ws), "0001-x", "Just text\n#not a heading\n")
    assert plans.title_of(pf_for(path)) is None


def test_bad_names_are_not_listed(ws):
    for name in ("a.b", "a b", "-lead", "_lead"):
        plan(task_dir(ws), name)
    (task_dir(ws) / "notes.txt").write_text("x", encoding="utf-8")
    (task_dir(ws) / "upper.MD").write_text("# Up\n", encoding="utf-8")
    (task_dir(ws) / "folder.md").mkdir()
    assert names(plans.index(ws)) == ["upper"]


def test_missing_task_folder_is_empty(tmp_path):
    idx = plans.index(tmp_path / "nothing")
    assert idx.files == [] and not idx.truncated and not idx.partial


def test_claude_plan_listed_for_workspace_session(ws):
    transcript(ws, slug="steady-dazzling-nova", cwd=ws)
    path = plan(claude() / "plans", "steady-dazzling-nova", "# Claude plan\n")
    idx = plans.index(ws)
    assert names(idx, "claude") == ["steady-dazzling-nova"]
    pf = idx.files[0]
    assert pf.path == path and not pf.agent and pf.folder == claude() / "plans"


def test_claude_plan_without_session_is_not_listed(ws):
    transcript(ws, slug="other-slug", cwd=ws)
    plan(claude() / "plans", "lonely-plan")
    assert names(plans.index(ws), "claude") == []


def test_subagent_plans(ws):
    transcript(ws, slug="s-one", cwd=ws)
    for name in ("s-one-agent-abc123", "s-one-agentx", "s-one-other", "s-two-agent-abc"):
        plan(claude() / "plans", name)
    idx = plans.index(ws)
    assert names(idx, "claude") == ["s-one-agent-abc123"]
    assert idx.files[0].agent is True


def test_slug_only_in_tool_output_is_not_matched(ws):
    path = transcript(ws, mention="other-slug")
    plan(claude() / "plans", "other-slug")
    assert plans.session_slug(path) == (None, None)
    assert names(plans.index(ws), "claude") == []


def test_similar_project_folders_do_not_mix(tmp_path):
    app = tmp_path / "app"
    app2 = tmp_path / "app-2"
    app.mkdir()
    app2.mkdir()
    transcript(app, slug="slug-a", cwd=app)
    transcript(app2, slug="slug-b", cwd=app2)
    plan(claude() / "plans", "slug-a")
    plan(claude() / "plans", "slug-b")
    assert names(plans.index(app)) == ["slug-a"]
    assert names(plans.index(app2)) == ["slug-b"]


def test_same_encoded_folder_with_other_cwd_does_not_count(tmp_path):
    mine = tmp_path / "my-app"
    mine.mkdir()
    transcript(mine, slug="space-slug", cwd=tmp_path / "my app")
    plan(claude() / "plans", "space-slug")
    assert names(plans.index(mine)) == []


def test_cwd_in_subfolder_counts(ws):
    transcript(ws, slug="sub-slug", cwd=ws / "src" / "deep")
    plan(claude() / "plans", "sub-slug")
    assert names(plans.index(ws)) == ["sub-slug"]


def test_missing_cwd_counts(ws):
    transcript(ws, slug="no-cwd")
    plan(claude() / "plans", "no-cwd")
    assert names(plans.index(ws)) == ["no-cwd"]


def test_slug_found_only_inside_the_tail(ws):
    inside = transcript(ws, slug="tail-in", cwd=ws, after=400 * 1024)
    outside = transcript(ws, slug="tail-out", cwd=ws, after=600 * 1024)
    assert plans.session_slug(inside) == ("tail-in", str(ws))
    assert plans.session_slug(outside) == (None, None)


def test_transcript_without_marker_is_not_parsed(ws, monkeypatch):
    path = transcript(ws, pad=50_000)
    calls = []
    real = json.loads
    monkeypatch.setattr(plans.json, "loads", lambda *a, **k: calls.append(1) or real(*a, **k))
    assert plans.session_slug(path) == (None, None)
    assert calls == []


def test_slug_with_spaces_around_the_colon_is_matched(ws):
    folder = claude() / "projects" / encode_project_dir(ws.resolve())
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{uuid4()}.jsonl"
    spaced = '{"type": "user", "slug" : "spaced-slug", "cwd": ' + json.dumps(str(ws)) + "}"
    path.write_text(_line({"type": "user"}) + "\n" + spaced + "\n", encoding="utf-8")
    assert plans.session_slug(path) == ("spaced-slug", str(ws))
    plan(claude() / "plans", "spaced-slug")
    assert names(plans.index(ws), "claude") == ["spaced-slug"]


def test_unreadable_transcript_is_not_cached(tmp_path):
    assert plans.session_slug(tmp_path / "gone.jsonl") == (None, None)
    assert plans._slugs == {}


def test_cache_avoids_rereads(ws, monkeypatch):
    found = transcript(ws, slug="cached-slug", cwd=ws)
    empty = transcript(ws)
    plan(claude() / "plans", "cached-slug")
    reads: list[Path] = []
    real = plans._read_slug
    monkeypatch.setattr(plans, "_read_slug", lambda p, s: reads.append(p) or real(p, s))
    assert names(plans.index(ws)) == ["cached-slug"]
    assert len(reads) == 2
    reads.clear()
    assert names(plans.index(ws)) == ["cached-slug"]
    assert reads == []
    with open(empty, "a", encoding="utf-8") as fh:
        fh.write(_line({"type": "user"}) + "\n")
    with open(found, "a", encoding="utf-8") as fh:
        fh.write(_line({"type": "user"}) + "\n")
    plans.index(ws)
    assert reads == [empty]


def test_time_budget_marks_partial_and_next_call_finishes(ws):
    now = time.time()
    first = transcript(ws, slug="b-one", cwd=ws)
    second = transcript(ws, slug="b-two", cwd=ws)
    os.utime(first, (now, now))
    os.utime(second, (now - 50, now - 50))
    plan(claude() / "plans", "b-one")
    plan(claude() / "plans", "b-two")
    ticks = iter([0.0, 0.0])
    idx = plans.index(ws, clock=lambda: next(ticks, 100.0))
    assert idx.partial is True
    assert names(idx) == ["b-one"]
    idx = plans.index(ws)
    assert idx.partial is False
    assert sorted(names(idx)) == ["b-one", "b-two"]


def test_plans_directory_in_root_is_searched_first(ws):
    settings(ws / ".claude" / "settings.local.json", "plans")
    transcript(ws, slug="local-slug", cwd=ws)
    path = plan(ws / "plans", "local-slug")
    folders = plans.claude_folders(ws)
    assert folders[0] == (ws / "plans").resolve()
    assert folders[1] == claude() / "plans"
    idx = plans.index(ws)
    assert names(idx) == ["local-slug"]
    assert idx.files[0].path.resolve() == path.resolve()


def test_plans_directory_outside_root_is_ignored(ws):
    settings(ws / ".claude" / "settings.local.json", "../plans")
    assert plans.plans_directory(ws) is None
    assert plans.claude_folders(ws) == [claude() / "plans"]


def test_plans_directory_with_backslash_off_windows(ws, monkeypatch):
    settings(ws / ".claude" / "settings.local.json", "docs\\plans")
    if os.name == "nt":
        assert plans.plans_directory(ws) == (ws / "docs" / "plans").resolve()
    monkeypatch.setattr(plans, "_setting", lambda root: "docs\\plans")
    monkeypatch.setattr(plans.os, "name", "posix")
    found = plans.plans_directory(ws)
    monkeypatch.undo()
    assert found is None


def test_plans_directory_equal_to_task_plans_is_not_a_claude_folder(ws):
    settings(ws / ".claude" / "settings.local.json", ".hivemind/plans")
    assert plans.plans_directory(ws) == (ws / ".hivemind" / "plans").resolve()
    assert plans.claude_folders(ws) == [claude() / "plans"]


def test_plans_directory_dot_lists_only_slug_files(ws):
    settings(ws / ".claude" / "settings.local.json", ".")
    transcript(ws, slug="dot-slug", cwd=ws)
    plan(ws, "dot-slug")
    plan(ws, "README", "# Readme\n")
    assert names(plans.index(ws), "claude") == ["dot-slug"]


def test_plans_directory_lookup_order(ws):
    local = ws / ".claude" / "settings.local.json"
    project = ws / ".claude" / "settings.json"
    settings(local, "a")
    settings(project, "b")
    settings(claude() / "settings.json", "c")
    assert plans.plans_directory(ws) == (ws / "a").resolve()
    local.unlink()
    assert plans.plans_directory(ws) == (ws / "b").resolve()
    project.unlink()
    assert plans.plans_directory(ws) == (ws / "c").resolve()


def test_plans_directory_skips_broken_json(ws):
    (ws / ".claude").mkdir()
    (ws / ".claude" / "settings.local.json").write_text("{not json", encoding="utf-8")
    settings(ws / ".claude" / "settings.json", "b")
    assert plans.plans_directory(ws) == (ws / "b").resolve()


def test_plans_directory_ignores_non_string(ws):
    settings(ws / ".claude" / "settings.local.json", 5)
    settings(ws / ".claude" / "settings.json", "b")
    assert plans.plans_directory(ws) == (ws / "b").resolve()


def test_missing_claude_home_gives_no_rows(ws):
    assert not claude().exists()
    idx = plans.index(ws)
    assert idx.files == [] and idx.folders == [claude() / "plans"]
    plan(claude() / "plans", "no-project")
    assert plans.index(ws).files == []
    transcript(ws, slug="no-project", cwd=ws)
    (claude() / "plans" / "no-project.md").unlink()
    (claude() / "plans").rmdir()
    assert plans.index(ws).files == []


def test_same_name_in_both_folders_newer_wins(ws):
    settings(ws / ".claude" / "settings.local.json", "plans")
    transcript(ws, slug="dup-name", cwd=ws)
    now = time.time()
    local = plan(ws / "plans", "dup-name", "# Local\n", now - 100)
    home = plan(claude() / "plans", "dup-name", "# Home\n", now)
    idx = plans.index(ws)
    assert [pf.path for pf in idx.files] == [home]
    os.utime(local, (now + 10, now + 10))
    plans.clear_caches()
    idx = plans.index(ws)
    assert [pf.path.resolve() for pf in idx.files] == [local.resolve()]


def test_row_cap(ws, monkeypatch):
    now = time.time()
    for i in range(5):
        plan(task_dir(ws), f"000{i}-p", mtime=now - 100 + i)
    monkeypatch.setattr(plans, "MAX_ROWS", 3)
    idx = plans.index(ws)
    assert idx.truncated is True
    assert names(idx) == ["0004-p", "0003-p", "0002-p"]


def test_folder_entry_cap(ws, monkeypatch):
    for i in range(5):
        plan(task_dir(ws), f"000{i}-p")
    monkeypatch.setattr(plans, "MAX_FOLDER_ENTRIES", 2)
    assert len(plans.index(ws).files) == 2


def test_symlinks_are_skipped(ws, tmp_path):
    target = plan(tmp_path / "elsewhere", "0009-secret")
    try:
        os.symlink(target, task_dir(ws) / "0009-secret.md")
    except (OSError, NotImplementedError):
        pytest.skip("symlinks are not available")
    plan(task_dir(ws), "0001-real")
    assert names(plans.index(ws)) == ["0001-real"]


def test_find(ws, tmp_path):
    plan(task_dir(ws), "0001-x")
    transcript(ws, slug="find-slug", cwd=ws)
    plan(claude() / "plans", "find-slug")
    other = tmp_path / "other"
    other.mkdir()
    transcript(other, slug="other-proj", cwd=other)
    plan(claude() / "plans", "other-proj")
    assert plans.find(ws, "task", "0001-x").name == "0001-x"
    assert plans.find(ws, "claude", "find-slug").source == "claude"
    for bad in ("..", "a/b", "a\\b", "C:x", "x.md", "", "a" * 152, "0001-x.md"):
        assert plans.find(ws, "task", bad) is None
    assert plans.find(ws, "other", "0001-x") is None
    assert plans.find(ws, "claude", "0001-x") is None
    assert plans.find(ws, "claude", "other-proj") is None
    assert plans.find(other, "claude", "other-proj") is not None


def test_find_task_plan_does_not_read_transcripts(ws, monkeypatch):
    plan(task_dir(ws), "0001-x")
    transcript(ws, slug="find-slug", cwd=ws)

    def boom(*a, **k):
        raise AssertionError("transcripts were read")

    monkeypatch.setattr(plans, "_read_slug", boom)
    monkeypatch.setattr(plans.transcripts, "list_session_files", boom)
    monkeypatch.setattr(plans, "claude_folders", boom)
    assert plans.find(ws, "task", "0001-x").name == "0001-x"
    assert plans.find(ws, "task", "0002-missing") is None


def test_find_gone_file(ws):
    path = plan(task_dir(ws), "0001-x")
    assert plans.find(ws, "task", "0001-x") is not None
    path.unlink()
    assert plans.find(ws, "task", "0001-x") is None


def test_read_plan_cuts_large_file(ws):
    line = "x" * 99 + "\n"
    path = task_dir(ws) / "0001-big.md"
    path.write_bytes((line * 12_000).encode("utf-8"))
    text, truncated = plans.read_plan(pf_for(path))
    assert truncated is True
    assert len(text.encode("utf-8")) < plans.MAX_PLAN_BYTES
    assert text.endswith("x") and set(text.split("\n")) == {"x" * 99}


def test_read_plan_small_file(ws):
    path = plan(task_dir(ws), "0001-x", "# T\n\nbody\n")
    assert plans.read_plan(pf_for(path)) == ("# T\n\nbody\n", False)


def test_read_plan_invalid_bytes(ws):
    path = task_dir(ws) / "0001-bad.md"
    path.write_bytes(b"\xff\xfe# T\n\x80")
    text, truncated = plans.read_plan(pf_for(path))
    assert text == "\ufffd\ufffd# T\n\ufffd" and truncated is False
    assert plans.title_of(pf_for(path)) is None


def test_read_plan_drops_bom(ws):
    path = task_dir(ws) / "0001-bom.md"
    path.write_bytes(b"\xef\xbb\xbf# Title\nbody\n")
    assert plans.read_plan(pf_for(path)) == ("# Title\nbody\n", False)
    assert plans.title_of(pf_for(path)) == "Title"


def test_title_strips_control_characters_and_is_capped(ws):
    path = plan(task_dir(ws), "0001-x", "# A\x01B " + "y" * 300 + "\n")
    title = plans.title_of(pf_for(path))
    assert title.startswith("AB ") and len(title) == 200


def test_display_path(ws, tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("HOME", str(home))
    assert plans.display_path(ws, ws / ".hivemind" / "plans" / "0001-x.md") == ".hivemind/plans/0001-x.md"
    assert plans.display_path(ws, home / ".claude" / "plans" / "a.md") == "~/.claude/plans/a.md"
    elsewhere = tmp_path / "other" / "b.md"
    assert plans.display_path(ws, elsewhere) == elsewhere.as_posix()
    bases = plans.DisplayBases(ws)
    for path in (ws / ".hivemind" / "plans" / "0001-x.md", home / ".claude" / "plans" / "a.md", elsewhere, ws, home):
        assert plans.display_path(ws, path, bases) == plans.display_path(ws, path)


def test_display_path_resolves_each_parent_once(ws, monkeypatch):
    for i in range(20):
        plan(task_dir(ws), f"{i:04d}-x")
    bases = plans.DisplayBases(ws)
    calls: list[str] = []
    real = os.path.realpath
    monkeypatch.setattr(plans.os.path, "realpath", lambda p, *a, **k: calls.append(str(p)) or real(p, *a, **k))
    for f in task_dir(ws).iterdir():
        assert plans.display_path(ws, f, bases).startswith(".hivemind/plans/")
    assert len(calls) <= 2
