from __future__ import annotations

import subprocess
from pathlib import Path

from conftest import click_ready

from hivemind import gitclient as g
from hivemind.tui.app import HivemindApp
from hivemind.tui.chat import ui_prefs, workspace_prefs
from hivemind.tui.git_pane import GitPane
from hivemind.tui.widgets import ConfirmDialog, InputPrompt


def git(root: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, check=True).stdout


async def wait_for(pilot, cond, tries: int = 80) -> bool:
    for _ in range(tries):
        if cond():
            return True
        await pilot.pause(0.05)
    return cond()


def test_status_parses_staged_unstaged_and_untracked(ws):
    (ws / "README.md").write_text("changed\n", encoding="utf-8")
    (ws / "new.txt").write_text("x\n", encoding="utf-8")
    git(ws, "add", "README.md")
    (ws / "README.md").write_text("changed again\n", encoding="utf-8")
    st = g.status(ws)
    assert st.branch == "main" and st.is_repo
    assert [c.path for c in st.staged] == ["README.md"]
    assert sorted(c.path for c in st.unstaged) == ["README.md", "new.txt"]
    assert "+changed" in g.file_diff(ws, st.staged[0], True)
    assert "+x" in g.file_diff(ws, next(c for c in st.unstaged if c.untracked), False)


def test_branch_stash_and_log(ws):
    assert g.create_branch(ws, "feature/a").ok
    assert g.head_branch(ws) == "feature/a"
    (ws / "README.md").write_text("wip\n", encoding="utf-8")
    assert g.stash_push(ws, "wip").ok
    assert g.stashes(ws)[0].subject.endswith("wip")
    assert g.stash_apply(ws, "stash@{0}", pop=True).ok
    assert g.stage_all(ws).ok and g.commit(ws, "feature work").ok
    assert g.checkout(ws, "main").ok
    assert g.merge(ws, "feature/a").ok
    subjects = [c.subject for c in g.log(ws) if c.sha]
    assert subjects[0] == "feature work"
    names = {b.name: b for b in g.branches(ws)}
    assert names["main"].current and "feature/a" in names
    assert g.undo_last_commit(ws).ok
    assert git(ws, "log", "-1", "--format=%s").strip() == "hivemind init"
    assert [c.path for c in g.status(ws).staged] == ["README.md"]


def test_push_publishes_to_a_local_remote(ws, tmp_path):
    remote = tmp_path / "remote.git"
    subprocess.run(["git", "init", "-q", "--bare", str(remote)], check=True)
    assert not g.push(ws).ok
    assert g.add_remote(ws, "origin", str(remote)).ok
    assert g.push(ws).ok
    st = g.status(ws)
    assert st.upstream == "origin/main" and st.ahead == 0
    (ws / "README.md").write_text("more\n", encoding="utf-8")
    assert g.stage_all(ws).ok and g.commit(ws, "more").ok
    assert g.status(ws).ahead == 1
    assert g.sync(ws).ok and g.status(ws).ahead == 0


async def test_git_tab_stage_and_commit(ws):
    (ws / "notes.txt").write_text("hello\n", encoding="utf-8")
    app = HivemindApp(root=ws)
    async with app.run_test(size=(180, 50)) as pilot:
        await pilot.pause(0.2)
        await pilot.press("6")
        pane = app.screen.query_one(GitPane)
        assert app.screen.active_tab == "git"
        assert await wait_for(pilot, lambda: pane.status is not None and "U:notes.txt" in pane.files)
        assert "main" in str(app.screen.query_one("#git-head").render())
        lst = pane.query_one("#git-files")
        lst.focus()
        idx = next(i for i in range(lst.option_count) if lst.get_option_at_index(i).id == "U:notes.txt")
        lst.highlighted = idx
        await pilot.press("s")
        assert await wait_for(pilot, lambda: "S:notes.txt" in pane.files)
        await pilot.press("c")
        await pilot.press(*"add notes")
        await pilot.press("ctrl+s")
        assert await wait_for(pilot, lambda: "add notes" in git(ws, "log", "-1", "--format=%s"))
        assert await wait_for(pilot, lambda: pane.status is not None and not pane.status.changes)
        assert pane.query_one("#git-msg").text == ""
        assert any("git commit" in line for line in pane.output_log)


async def test_git_tab_commit_with_nothing_staged_asks(ws):
    (ws / "README.md").write_text("edited\n", encoding="utf-8")
    app = HivemindApp(root=ws, start_tab="git")
    async with app.run_test(size=(180, 50)) as pilot:
        pane = app.screen.query_one(GitPane)
        assert await wait_for(pilot, lambda: pane.status is not None and pane.status.unstaged)
        pane.query_one("#git-msg").text = "quick fix"
        await click_ready(pilot, "#git-commit")
        assert await wait_for(pilot, lambda: isinstance(app.screen, ConfirmDialog))
        await click_ready(pilot, "#ok")
        assert await wait_for(pilot, lambda: "quick fix" in git(ws, "log", "-1", "--format=%s"))


async def test_git_tab_new_branch_and_views_are_remembered(ws):
    app = HivemindApp(root=ws, start_tab="git")
    async with app.run_test(size=(180, 50)) as pilot:
        pane = app.screen.query_one(GitPane)
        assert await wait_for(pilot, lambda: pane.status is not None)
        pane.query_one("#git-views").active = "git-v-branches"
        assert await wait_for(pilot, lambda: "B:main" in pane.branch_items)
        await pilot.click("#git-br-new")
        assert await wait_for(pilot, lambda: isinstance(app.screen, InputPrompt))
        await pilot.press(*"feature/x", "enter")
        assert await wait_for(pilot, lambda: g.head_branch(ws) == "feature/x")
        assert await wait_for(pilot, lambda: "feature/x" in str(app.screen.query_one("#hdr-path").render()), tries=60)
    assert workspace_prefs(ws).get("git_view") == "branches"
    assert workspace_prefs(ws).get("tab") == "git"


async def test_prefs_saved_and_restored(ws):
    app = HivemindApp(root=ws)
    async with app.run_test(size=(160, 44)) as pilot:
        await pilot.pause(0.2)
        await pilot.press("4")
        app.theme = "hivemind-light"
        await pilot.pause(0.1)
        app.screen.action_cycle_layout()
        await pilot.pause(0.1)
    prefs = ui_prefs()
    assert prefs["theme"] == "hivemind-light"
    assert prefs["chat_layout"] == "chat"
    assert prefs["last_workspace"] == str(ws.resolve())
    app = HivemindApp(lobby=True, reopen_last=True)
    async with app.run_test(size=(160, 44)) as pilot:
        await pilot.pause(0.3)
        assert app.theme == "hivemind-light"
        assert app.screen.active_tab == "channels"
        assert app.screen.layout_mode == "chat"


def test_workspace_inside_another_repo_is_kept_separate(tmp_path):
    from hivemind import gitops
    from hivemind.init import init_workspace

    outer = tmp_path / "outer"
    outer.mkdir()
    git(outer, "init", "-q", "-b", "main")
    (outer / "outer.txt").write_text("x\n", encoding="utf-8")
    inner = outer / "inner"
    report = init_workspace(inner)
    assert any("inside another git repository" in w for w in report.warnings)
    st = g.status(inner)
    assert not st.is_repo and "inside the repository" in st.error
    assert g.head_branch(inner) == ""
    assert not gitops.is_repo(inner)
    exclude = outer / ".git" / "info" / "exclude"
    assert "hivemind" not in (exclude.read_text(encoding="utf-8") if exclude.exists() else "")
    assert g.init(inner).ok
    assert g.status(inner).is_repo and g.status(inner).changes == []
