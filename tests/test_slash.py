from __future__ import annotations

import json
import os

import pytest
from fastapi.testclient import TestClient

from hivemind import gelato_skills, slash
from hivemind.registry import find_entry
from hivemind.server.app import create_app

TOKEN = "t" * 40


def _put(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _by_name(rows):
    return {r["name"]: r for r in rows}


@pytest.fixture
def dirs(tmp_path):
    root = tmp_path / "proj"
    home = tmp_path / "home"
    root.mkdir()
    home.mkdir()
    return root, home


def test_builtins_present(dirs):
    rows, truncated = slash.list_commands(*dirs)
    got = _by_name(rows)
    assert not truncated
    assert {"compact", "clear", "rewind", "skills"} <= set(got)
    assert got["compact"]["source"] == "built-in"
    assert all(r["description"] for r in rows)


def test_front_matter_and_fallback(dirs):
    root, home = dirs
    _put(root / ".claude" / "commands" / "review.md", "---\ndescription: \"Review a file\"\nargument-hint: [file]\n---\nBody line\n")
    _put(root / ".claude" / "commands" / "plain.md", "\n\nFirst real line " + "x" * 200 + "\nsecond\n")
    got = _by_name(slash.list_commands(root, home)[0])
    assert got["review"] == {"name": "review", "description": "Review a file", "hint": "[file]", "source": "project", "aliases": [], "opens": "turn"}
    assert got["plain"]["description"].startswith("First real line")
    assert len(got["plain"]["description"]) == 120
    assert got["plain"]["hint"] == ""


def test_nested_folders_use_colon(dirs):
    root, home = dirs
    _put(home / "commands" / "a" / "b" / "deep.md", "hi\n")
    got = _by_name(slash.list_commands(root, home)[0])
    assert got["a:b:deep"]["source"] == "user"


def test_skills_name_or_folder(dirs):
    root, home = dirs
    _put(root / ".claude" / "skills" / "folder-name" / "SKILL.md", "---\ndescription: One\n---\n")
    _put(home / "skills" / "other" / "SKILL.md", "---\nname: renamed\ndescription: Two\n---\n")
    _put(home / "skills" / "other" / "notes.md", "not a skill\n")
    got = _by_name(slash.list_commands(root, home)[0])
    assert got["folder-name"]["source"] == "project skill"
    assert got["renamed"]["source"] == "user skill"
    assert "other" not in got and "notes" not in got


def test_project_wins_over_user(dirs):
    root, home = dirs
    _put(home / "commands" / "same.md", "user version\n")
    _put(root / ".claude" / "commands" / "same.md", "project version\n")
    got = _by_name(slash.list_commands(root, home)[0])
    assert got["same"]["source"] == "project"
    assert got["same"]["description"] == "project version"


def test_bad_names_skipped(dirs):
    root, home = dirs
    _put(root / ".claude" / "commands" / "good.md", "ok\n")
    _put(root / ".claude" / "commands" / "bad name.md", "no\n")
    _put(root / ".claude" / "commands" / ".hidden.md", "no\n")
    _put(root / ".claude" / "commands" / ("x" * 81 + ".md"), "no\n")
    names = {r["name"] for r in slash.list_commands(root, home)[0]}
    assert "good" in names
    assert "bad name" not in names and ".hidden" not in names and "x" * 81 not in names


def test_large_file_read_is_capped(dirs, monkeypatch):
    root, home = dirs
    path = root / ".claude" / "commands" / "big.md"
    _put(path, "---\ndescription: Big\n---\n" + "a" * 1_000_000)
    seen = []
    real = open

    def spy(file, mode="r", *a, **kw):
        f = real(file, mode, *a, **kw)
        if str(file).endswith("big.md"):
            orig = f.read

            def read(n=-1):
                seen.append(n)
                return orig(n)

            return type("F", (), {"read": staticmethod(read), "__enter__": lambda s: s, "__exit__": lambda s, *e: f.close()})()
        return f

    monkeypatch.setattr("builtins.open", spy)
    got = _by_name(slash.list_commands(root, home)[0])
    assert got["big"]["description"] == "Big"
    assert seen == [gelato_skills.SKILL_MAX]


def test_bad_utf8_tolerated(dirs):
    root, home = dirs
    path = root / ".claude" / "commands" / "odd.md"
    path.parent.mkdir(parents=True)
    path.write_bytes(b"---\ndescription: caf\xe9 \xff\n---\n")
    got = _by_name(slash.list_commands(root, home)[0])
    assert "caf" in got["odd"]["description"]


def test_entry_cap_and_truncated(dirs):
    root, home = dirs
    for i in range(600):
        _put(root / ".claude" / "commands" / f"c{i:03d}.md", "x\n")
    rows, truncated = slash.list_commands(root, home)
    assert len(rows) == 500
    assert truncated


def test_symlinked_folder_outside_is_skipped(dirs, tmp_path):
    root, home = dirs
    outside = tmp_path / "outside"
    _put(outside / "secret.md", "leak\n")
    _put(outside / "evil" / "SKILL.md", "leak\n")
    (root / ".claude" / "commands").mkdir(parents=True)
    (root / ".claude" / "skills").mkdir(parents=True)
    try:
        os.symlink(outside, root / ".claude" / "commands" / "link", target_is_directory=True)
        os.symlink(outside / "evil", root / ".claude" / "skills" / "evil", target_is_directory=True)
        os.symlink(outside / "secret.md", root / ".claude" / "commands" / "file.md")
    except (OSError, NotImplementedError):
        pytest.skip("symlinks not available")
    names = {r["name"] for r in slash.list_commands(root, home)[0]}
    assert not {"link:secret", "secret", "evil", "file"} & names


def test_the_skills_scan_does_not_descend_past_the_skill_folders(dirs, monkeypatch):
    root, home = dirs
    _put(root / ".claude" / "skills" / "top" / "SKILL.md", "---\ndescription: One\n---\n")
    _put(root / ".claude" / "skills" / "top" / "a" / "b" / "c" / "SKILL.md", "deep\n")
    visited = []
    real_walk = os.walk

    def spy(top, *a, **kw):
        for dirpath, dirnames, filenames in real_walk(top, *a, **kw):
            visited.append(os.path.relpath(dirpath, top))
            yield dirpath, dirnames, filenames

    monkeypatch.setattr(slash.os, "walk", spy)
    got = _by_name(slash.list_commands(root, home)[0])
    assert got["top"]["source"] == "project skill"
    assert not any(v.count(os.sep) >= 1 and v.startswith("top" + os.sep) for v in visited)
    assert "top" in visited


def test_missing_roots_are_fine(dirs):
    root, home = dirs
    rows, truncated = slash.list_commands(root / "nope", home / "nope")
    assert len(rows) == len(slash.BUILTIN) and not truncated


def _install(home, install, name="demo"):
    _put(home / "plugins" / "installed_plugins.json", json.dumps({"version": 2, "plugins": {f"{name}@market": [{"scope": "user", "installPath": str(install)}]}}))


def test_builtin_rows_have_aliases_and_a_valid_opens(dirs):
    got = _by_name(slash.list_commands(*dirs)[0])
    assert got["clear"]["aliases"] == ["reset", "new"]
    assert {r["opens"] for r in got.values()} == {"dialog", "output", "turn"}
    assert all(isinstance(r["aliases"], list) and r["hint"] == "" for r in got.values())


def test_plugin_commands_resolve_inside_the_install_path_only(dirs, tmp_path):
    root, home = dirs
    install = tmp_path / "cache" / "demo"
    outside = tmp_path / "outside"
    _put(install / "commands" / "hello.md", "Say hello\n")
    _put(outside / "stolen.md", "leak\n")
    _put(outside / "SKILL.md", "leak\n")
    _install(home, install)
    try:
        os.symlink(outside / "stolen.md", install / "commands" / "stolen.md")
        os.symlink(outside, install / "skills", target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks not available")
    got = _by_name(slash.list_commands(root, home)[0])
    assert got["demo:hello"]["source"] == "plugin" and got["demo:hello"]["opens"] == "turn"
    assert "demo:stolen" not in got and "demo:outside" not in got and "demo:SKILL" not in got


def test_plugin_entries_are_capped_with_the_rest(dirs, tmp_path):
    root, home = dirs
    install = tmp_path / "cache" / "big"
    for i in range(600):
        _put(install / "commands" / f"c{i:03d}.md", "x\n")
    _install(home, install, "big")
    rows, truncated = slash.list_commands(root, home)
    assert len(rows) == 500 and truncated
    assert {b["name"] for b in slash.BUILTIN} <= {r["name"] for r in rows}
    assert [r["name"] for r in rows] == sorted(r["name"] for r in rows)


@pytest.mark.parametrize("path", ["\\\\server\\share\\demo", "//server/share/demo", "relative/demo"])
def test_plugin_install_paths_that_are_not_local_absolute_are_skipped(dirs, path):
    root, home = dirs
    _put(home / "plugins" / "installed_plugins.json", json.dumps({"plugins": {"demo@market": [{"installPath": path}]}}))
    assert slash._plugin_roots(home) == []


@pytest.mark.parametrize("text", ["not json", "[]", '{"plugins": []}', '{"plugins": {"a@b": [5, {"installPath": 3}]}}'])
def test_bad_plugin_files_are_ignored(dirs, text):
    root, home = dirs
    _put(home / "plugins" / "installed_plugins.json", text)
    rows, truncated = slash.list_commands(root, home)
    assert len(rows) == len(slash.BUILTIN) and not truncated


def test_route_needs_token_and_lists(ws, monkeypatch, tmp_path):
    home = tmp_path / "chome"
    _put(home / "commands" / "mine.md", "user cmd\n")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(home))
    _put(ws / ".claude" / "commands" / "proj.md", "---\ndescription: P\n---\n")
    slug = find_entry(ws).slug
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        assert c.get(f"/api/claude/ws/{slug}/commands").status_code == 401
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        data = c.get(f"/api/claude/ws/{slug}/commands").json()
        assert data["truncated"] is False
        got = _by_name(data["commands"])
        assert got["mine"]["source"] == "user" and got["proj"]["description"] == "P"
        assert got["clear"]["aliases"] == ["reset", "new"] and got["model"]["opens"] == "dialog"
        assert c.get("/api/claude/ws/nope/commands").status_code == 404


def test_route_reads_the_commands_of_the_active_account(ws, monkeypatch, tmp_path):
    from hivemind import accounts

    default = tmp_path / "chome"
    work = tmp_path / "work-home"
    _put(default / "commands" / "from-default.md", "d\n")
    _put(work / "commands" / "from-work.md", "w\n")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(default))
    monkeypatch.setattr(accounts, "active", lambda: accounts.Account("work", work))
    slug = find_entry(ws).slug
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        got = _by_name(c.get(f"/api/claude/ws/{slug}/commands").json()["commands"])
        assert got["from-work"]["source"] == "user" and "from-default" not in got


def test_merge_init_adds_unknown_names_and_keeps_known_rows(dirs):
    rows, _ = slash.list_commands(*dirs)
    merged, truncated = slash.merge_init(rows, ["/compact", "reset", "ping", "bad name", 5, "ping"])
    got = _by_name(merged)
    assert not truncated
    assert got["ping"] == {"name": "ping", "description": "", "hint": "", "source": "claude", "aliases": [], "opens": "turn"}
    assert got["compact"]["source"] == "built-in"
    assert "reset" not in got and "bad name" not in got
    assert len(merged) == len(rows) + 1
    assert [r["name"] for r in merged] == sorted(r["name"] for r in merged)


def test_merge_init_ignores_a_non_list_and_caps_the_total(dirs):
    rows, _ = slash.list_commands(*dirs)
    assert slash.merge_init(rows, None) == (rows, False)
    merged, truncated = slash.merge_init(rows, [f"x{i}" for i in range(600)])
    assert len(merged) == slash.MAX_ENTRIES and truncated


def test_route_merges_the_init_commands_of_a_connected_chat(ws, monkeypatch, tmp_path):
    from types import SimpleNamespace

    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "chome"))
    slug = find_entry(ws).slug
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        url = f"/api/claude/ws/{slug}/commands"
        chat = SimpleNamespace(connected=False, public_state=lambda: {"slash_commands": ["/ping", "compact"]})
        app.state.chats.sessions[slug] = chat
        assert "ping" not in _by_name(c.get(url).json()["commands"])
        chat.connected = True
        got = _by_name(c.get(url).json()["commands"])
        assert got["ping"]["source"] == "claude" and got["compact"]["source"] == "built-in"
        del app.state.chats.sessions[slug]
