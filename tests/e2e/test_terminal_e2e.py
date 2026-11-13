from __future__ import annotations

import random
import time

import pytest

from e2e.harness import TermDriver

pytestmark = pytest.mark.e2e

FIRST_PAINT_MS = 5000
OPEN_WORKSPACE_MS = 3000
KEY_REDRAW_MS = 400
GIT_FIRST_LOAD_MS = 1500
TAB_CONTENT = [
    ("Team", "+ New (n)"),
    ("Board", "Backlog"),
    ("Activity", "Pause feed (p)"),
    ("Git", "Initialize a git repository here"),
]


@pytest.fixture
def demo(tmp_path):
    import os

    os.environ["HIVEMIND_HOME"] = str(tmp_path / "home")
    os.environ["HIVEMIND_WORKSPACES_ROOT"] = str(tmp_path / "Hivemind")
    from hivemind import mock
    from hivemind.init import init_workspace
    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import create_task

    root = tmp_path / "Hivemind" / "Demo"
    init_workspace(root, template="software", name="Demo")
    paths = WorkspacePaths(root)
    rng = random.Random(3)
    for _ in range(150):
        mock.step(paths, rng)
    for i in range(12):
        create_task(paths, f"Task {i}", kind="quick")
    return tmp_path


@pytest.fixture
def term(demo):
    driver = TermDriver(demo)
    yield driver
    driver.stop()
    print("\n" + driver.report())


def test_keyboard_flow(term):
    assert term.start() < FIRST_PAINT_MS
    s = term.step("n opens the wizard", lambda: term.press("n"), "Name (required)")
    assert s.ok and s.ms < KEY_REDRAW_MS
    term.type("Gamma")
    assert term.step("ctrl+s creates", lambda: term.press("ctrl+s"), "Created Gamma", timeout=15).ok
    assert term.wait_for("Gamma")
    term.settle()
    term.press("home")
    s = term.step("enter opens Demo", lambda: term.press("enter"), "f8 Layout", timeout=OPEN_WORKSPACE_MS / 1000 + 5)
    assert s.ok and s.ms < OPEN_WORKSPACE_MS, term.text()
    for key, (label, expect) in zip("1236", TAB_CONTENT, strict=True):
        s = term.step(f"key {key} shows {label}", lambda k=key: term.press(k), expect)
        limit = GIT_FIRST_LOAD_MS if label == "Git" else KEY_REDRAW_MS
        assert s.ok and s.ms < limit, f"{label}: {s.ms:.0f} ms"
    assert term.step("ctrl+p palette", lambda: term.press("ctrl+p"), "Search for commands").ok
    assert term.step("esc closes palette", lambda: term.press("esc"), "Search for commands", absent=True).ok
    assert term.step("? help", lambda: term.press("?"), "Hivemind help").ok
    assert term.step("esc closes help", lambda: term.press("esc"), "Hivemind help", absent=True).ok
    assert term.step("ctrl+l back to Lobby", lambda: term.press("ctrl+l"), "Today's usage", timeout=10).ok
    assert term.step("ctrl+q asks before quitting", lambda: term.press("ctrl+q"), "Quit", timeout=5).ok
    term.press("enter")
    assert term.wait_for("Quit", timeout=10, absent=True)


def git(root, *args):
    import subprocess

    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, check=True).stdout


@pytest.fixture
def gitdemo(tmp_path):
    import os

    os.environ["HIVEMIND_HOME"] = str(tmp_path / "home")
    os.environ["HIVEMIND_WORKSPACES_ROOT"] = str(tmp_path / "Hivemind")
    from hivemind.init import init_workspace

    root = tmp_path / "Hivemind" / "Repo"
    root.mkdir(parents=True)
    git(root, "init", "-q", "-b", "main")
    git(root, "config", "user.email", "e2e@example.com")
    git(root, "config", "user.name", "E2E")
    git(root, "config", "commit.gpgsign", "false")
    (root / "README.md").write_text("hello\n", encoding="utf-8")
    git(root, "add", "README.md")
    git(root, "commit", "-q", "-m", "init")
    init_workspace(root, template="software", name="Repo")
    return tmp_path, root


def test_git_sync_flow(gitdemo):
    home, root = gitdemo
    term = TermDriver(home)
    try:
        term.start()
        assert term.step("click the Repo card", lambda: term.click_label("Hivemind\\Repo"), "f8 Layout", timeout=10).ok
        term.settle()
        assert term.step("click the Git tab", lambda: term.click_label("6 Git"), "Stage/Unstage", timeout=10).ok
        assert term.wait_for("main", timeout=5)
        (root / "notes.txt").write_text("from outside\n", encoding="utf-8")
        assert term.step("a file made outside shows up", lambda: None, "notes.txt", timeout=10).ok
        git(root, "switch", "-q", "-c", "feature/e2e")
        assert term.step("a branch switched outside shows up", lambda: None, "feature/e2e", timeout=10).ok
        assert term.step("click Stage all", lambda: term.click_label("Stage all"), "notes.txt", timeout=5).ok
        term.settle()
        assert term.step("click the commit box", lambda: term.click_label("Commit message"), "Commit message", timeout=5).ok
        term.type("Add notes from the e2e test")
        term.settle()
        before = git(root, "rev-parse", "HEAD")
        term.click_label("Commit")
        deadline = time.time() + 10
        while time.time() < deadline and git(root, "rev-parse", "HEAD") == before:
            time.sleep(0.2)
        assert "Add notes from the e2e test" in git(root, "log", "-1", "--format=%s"), term.text()
        assert term.step("the change list empties after the commit", lambda: None, "No changes", timeout=10).ok, term.text()
        (root / "README.md").write_text("hello\nchanged outside\n", encoding="utf-8")
        assert term.step("an edit made outside shows up", lambda: None, "No changes", timeout=10, absent=True).ok
        git(root, "commit", "-q", "-am", "outside commit")
        assert term.step("a commit made outside clears the change list", lambda: None, "No changes", timeout=10).ok, term.text()
        assert not git(root, "status", "--porcelain", "--untracked-files=no").strip()
    finally:
        term.stop()
        print("\n" + term.report())


def test_mouse_only_flow(term):
    term.start()
    assert term.step("click + New workspace", lambda: term.click_label("+ New workspace (n)"), "Name (required)").ok
    term.settle()
    term.type("Mousey")
    assert term.step("click Create", lambda: term.click_label("Create (Ctrl+S)"), "Created Mousey", timeout=15).ok
    term.settle()
    assert term.step("click the Demo card", lambda: term.click_label("Hivemind\\Demo"), "f8 Layout", timeout=10).ok
    term.settle()
    for label, expect in TAB_CONTENT:
        assert term.step(f"click tab {label}", lambda lab=label: term.click_label(lab), expect).ok, label
    term.settle()
    assert term.step("click Lobby button", lambda: term.click_label("Lobby"), "Today's usage", timeout=10).ok
