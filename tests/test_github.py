from __future__ import annotations

import json

import pytest
from conftest import click_ready, wait_for

from hivemind import ghclient as gh


@pytest.fixture
def gh_log(tmp_path, monkeypatch):
    log = tmp_path / "gh.log"
    monkeypatch.setenv("FAKE_GH_LOG", str(log))

    def calls() -> list[list[str]]:
        return [json.loads(x) for x in log.read_text(encoding="utf-8").splitlines()] if log.exists() else []

    return calls


def test_runs_and_states(ws, gh_log):
    found, err = gh.runs(ws)
    assert not err and [r.id for r in found] == [101, 102, 103]
    assert [r.state for r in found] == ["failed", "passed", "running"]
    only, _ = gh.runs(ws, branch="feature")
    assert only == []
    assert gh_log()[-1][:2] == ["run", "list"] and "--branch" in gh_log()[-1]


def test_branch_names_cannot_become_flags(ws, gh_log):
    found, err = gh.runs(ws, branch="--repo=evil/x")
    assert found == [] and "Unusual" in err
    assert not gh_log()


def test_jobs_logs_rerun(ws, gh_log):
    jobs, _ = gh.jobs(ws, 101)
    assert jobs[0].name == "test" and ("Run tests", "failure") in jobs[0].steps
    assert "test_empty_email" in gh.failed_log(ws, 101).output
    assert gh.rerun(ws, 101).ok
    assert gh_log()[-1] == ["run", "rerun", "101", "--failed"]
    with pytest.raises(ValueError):
        gh.rerun(ws, "101; rm -rf /")


def test_repo_detection(ws, monkeypatch):
    assert gh.repo_of(ws) == ("me/app", "")
    monkeypatch.setenv("FAKE_GH_MODE", "no-remote")
    repo, err = gh.repo_of(ws)
    assert repo is None and "no GitHub remote" in err


def test_auth_status(monkeypatch):
    assert gh.auth_status() == (True, "signed in as me")
    monkeypatch.setenv("FAKE_GH_MODE", "signed-out")
    ok, msg = gh.auth_status()
    assert not ok and "gh auth login" in msg


def test_missing_gh(monkeypatch):
    monkeypatch.setenv("HIVEMIND_GH", "")
    monkeypatch.setattr("hivemind.paths.safe_which", lambda name: None)
    assert not gh.available()
    res = gh.gh(None, "auth", "status")
    assert not res.ok and "not installed" in res.output


def test_repos_owners_and_bad_names(gh_log):
    found, _ = gh.repos()
    assert [r.name for r in found] == ["me/notes", "me/app"]
    assert found[1].private and found[1].language == "TypeScript"
    assert gh.owners() == (["me", "acme"], "")
    found, err = gh.repos("-evil")
    assert found == [] and err
    assert all("-evil" not in c for c in gh_log())


def test_clone_validates_and_clones(tmp_path, gh_log):
    assert not gh.clone("not a repo", tmp_path / "x").ok
    assert not gh.clone("--upload-pack=x/y", tmp_path / "x").ok
    full = tmp_path / "full"
    full.mkdir()
    (full / "a.txt").write_text("x", encoding="utf-8")
    assert "not empty" in gh.clone("me/app", full).output
    dest = tmp_path / "Hivemind" / "app"
    assert gh.clone("me/app", dest).ok
    assert (dest / "README.md").exists()
    assert gh_log()[-1] == ["repo", "clone", "me/app", str(dest), "--", "--quiet"]


def test_gh_never_prompts_and_never_pages(monkeypatch):
    env = gh._env()
    assert env["GH_PROMPT_DISABLED"] == "1" and env["GH_PAGER"] == "cat" and env["GIT_TERMINAL_PROMPT"] == "0"


@pytest.mark.tui
async def test_github_tab_actions_with_the_mouse(ws, gh_log):
    from hivemind.tui.app import HivemindApp
    from hivemind.tui.widgets import ConfirmDialog, TextViewer

    app = HivemindApp(root=ws, start_tab="github")
    async with app.run_test(size=(180, 50)) as pilot:
        dash = app.screen
        pane = dash.pane("github")
        await wait_for(pilot, lambda: pane.query_one("#gh-runs").row_count, what="the run table")
        head = str(pane.query_one("#gh-head").render())
        assert "me/app" in head and "signed in as me" in head and "1 failed" in head
        table = pane.query_one("#gh-runs")
        assert table.row_count == 3
        await pilot.click("#gh-jobs")
        await wait_for(pilot, lambda: isinstance(app.screen, TextViewer), what="the jobs viewer")
        app.pop_screen()
        await pilot.pause(0.1)
        await pilot.click("#gh-logs")
        await wait_for(pilot, lambda: isinstance(app.screen, TextViewer), what="the log viewer")
        assert "test_empty_email" in app.screen.body
        app.pop_screen()
        await pilot.pause(0.1)
        await pilot.click("#gh-rerun")
        await pilot.pause(0.2)
        assert isinstance(app.screen, ConfirmDialog)
        await click_ready(pilot, "#ok")
        await wait_for(pilot, lambda: any(c[:2] == ["run", "rerun"] for c in gh_log()), what="the rerun call")
        assert ["run", "rerun", "101", "--failed"] in gh_log()
        def reload_done():
            calls = gh_log()
            at = next(i for i, c in enumerate(calls) if c[:2] == ["run", "rerun"])
            return any(c[:2] == ["run", "list"] for c in calls[at + 1:])

        await wait_for(pilot, reload_done, what="the run list reload after the rerun")
        before = len(gh_log())
        await click_ready(pilot, "#gh-branch")
        await wait_for(pilot, lambda: any(c[:2] == ["run", "list"] for c in gh_log()[before:]), what="run list after the branch toggle")
        assert pane.branch_only is False
        assert "off" in str(pane.query_one("#gh-branch").label)
        assert not any("--branch" in c for c in gh_log()[before:] if c[:2] == ["run", "list"])


@pytest.mark.tui
async def test_clone_from_the_lobby(ws, tmp_path, monkeypatch):
    from hivemind.registry import find_entry
    from hivemind.tui.app import HivemindApp
    from hivemind.tui.github import ClonePicker
    from hivemind.tui.widgets import ConfirmDialog, InputPrompt

    monkeypatch.setenv("HIVEMIND_WORKSPACES_ROOT", str(tmp_path / "HM"))
    app = HivemindApp(lobby=True)
    async with app.run_test(size=(180, 50)) as pilot:
        await pilot.pause(0.4)
        await pilot.click("#lobby-clone")
        await pilot.pause(0.2)
        picker = app.screen
        assert isinstance(picker, ClonePicker)
        table = picker.query_one("#clone-table")
        for _ in range(60):
            await pilot.pause(0.05)
            if table.row_count:
                break
        assert table.row_count == 2
        picker.query_one("#clone-filter").value = "notes"
        await pilot.pause(0.2)
        assert table.row_count == 1
        await pilot.click("#clone-go")
        await pilot.pause(0.2)
        assert isinstance(app.screen, InputPrompt)
        dest = app.screen.query_one("#value").value
        assert dest.endswith("notes")
        await click_ready(pilot, "#ok")
        for _ in range(100):
            await pilot.pause(0.05)
            if isinstance(app.screen, ConfirmDialog):
                break
        assert isinstance(app.screen, ConfirmDialog)
        entry = find_entry(__import__("pathlib").Path(dest))
        assert entry is not None and entry.name == "notes"
        assert (__import__("pathlib").Path(dest) / ".hivemind" / "team.yaml").exists()
        await click_ready(pilot, "#cancel")
        await pilot.pause(0.2)


@pytest.mark.parametrize("name", ["-x/y", "x/-y", "../x", "x/y/z", "x y/z", "x/y;rm", ".x/y", "x/..", "x/."])
def test_repo_names_that_could_become_flags_or_paths_are_refused(name, tmp_path, gh_log):
    assert not gh.REPO_RE.match(name)
    assert not gh.clone(name, tmp_path / "d").ok
    with pytest.raises(ValueError):
        gh.open_in_browser(None, repo=name)
    assert not gh_log()
