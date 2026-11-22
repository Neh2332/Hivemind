from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

FIXTURE = Path(__file__).parent / "fixtures" / "workspace"
TESTS = Path(__file__).parent
TUI_FILES = {
    "test_tui.py",
    "test_workspaces_ui.py",
    "test_git_pane.py",
    "test_terminal.py",
    "test_terminal_render.py",
    "test_mouse_audit.py",
}


def pytest_collection_modifyitems(config, items):
    snapshots = TESTS / "snapshots"
    for item in items:
        path = item.path
        if (path.parent == TESTS and path.name in TUI_FILES) or snapshots in path.parents:
            item.add_marker(pytest.mark.tui)


async def wait_for(pilot, cond, timeout: float = 10.0, what: str = "condition") -> None:
    deadline = time.monotonic() + timeout
    while not cond():
        if time.monotonic() > deadline:
            raise AssertionError(f"timed out waiting for {what}")
        await pilot.pause(0.05)


async def click_ready(pilot, selector: str, *, offset: tuple[int, int] = (0, 0), timeout: float = 10.0) -> None:
    from textual.css.query import NoMatches

    def ready() -> bool:
        try:
            w = pilot.app.screen.query_one(selector)
        except NoMatches:
            return False
        return w.display and w.region.area > 0

    await wait_for(pilot, ready, timeout, f"{selector} to have a size")
    assert await pilot.click(selector, offset=offset), f"click on {selector} missed"


def run_hook(payload: dict | str, cwd: Path, env: dict | None = None) -> tuple[int, str, float]:
    data = payload if isinstance(payload, str) else json.dumps(payload)
    t = time.perf_counter()
    proc = subprocess.run([sys.executable, "-m", "hivemind.hook"], input=data.encode("utf-8"), capture_output=True, cwd=str(cwd),
                          env={**os.environ, **env} if env else None)
    return proc.returncode, proc.stdout.decode("utf-8"), time.perf_counter() - t


@pytest.fixture(autouse=True)
def isolated_home(tmp_path, monkeypatch):
    home = tmp_path / "hmhome"
    monkeypatch.setenv("HIVEMIND_HOME", str(home))
    monkeypatch.setenv("HIVEMIND_WORKSPACES_ROOT", str(tmp_path / "Hivemind"))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "claude-home"))
    monkeypatch.setenv("HIVEMIND_ACCOUNTS_ROOT", str(tmp_path / "userhome"))
    monkeypatch.delenv("HIVEMIND_CLAUDE_BASE", raising=False)
    monkeypatch.delenv("CLAUDE_PROJECT_DIR", raising=False)
    monkeypatch.delenv("CLAUDE_CODE_ENTRYPOINT", raising=False)
    monkeypatch.delenv("CLAUDECODE", raising=False)
    monkeypatch.delenv("HIVEMIND_DESKTOP", raising=False)
    monkeypatch.delenv("HIVEMIND_EDITOR", raising=False)
    monkeypatch.delenv("HIVEMIND_WORKSPACE", raising=False)
    monkeypatch.delenv("HIVEMIND_TERM_ID", raising=False)
    monkeypatch.setenv("HIVEMIND_NO_AUTOSTART", "1")
    monkeypatch.setenv("HIVEMIND_NO_SOUND", "1")
    monkeypatch.setenv("HIVEMIND_NO_SPLASH", "1")
    monkeypatch.setenv("HIVEMIND_GH", str(Path(__file__).parent / "fixtures" / "fake_gh.py"))
    monkeypatch.delenv("FAKE_GH_MODE", raising=False)
    monkeypatch.setenv("HIVEMIND_BD", str(Path(__file__).parent / "fixtures" / "fake_bd.py"))
    monkeypatch.setenv("FAKE_BD_STATE", str(tmp_path / "fake-bd-state.json"))
    monkeypatch.setenv("FAKE_BD_LOG", str(tmp_path / "fake-bd.log"))
    return home


def git(root: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, check=True).stdout


@pytest.fixture
def repo(tmp_path, git_isolated) -> Path:
    root = tmp_path / "app"
    root.mkdir()
    git(root, "init", "-q", "-b", "main")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "user.name", "Test")
    git(root, "config", "commit.gpgsign", "false")
    (root / "README.md").write_text("hello\n", encoding="utf-8")
    git(root, "add", ".")
    git(root, "commit", "-q", "-m", "init")
    return root


@pytest.fixture
def fixture_ws(tmp_path) -> Path:
    dest = tmp_path / "fixture"
    shutil.copytree(FIXTURE, dest)
    return dest


@pytest.fixture
def ws(repo) -> Path:
    from hivemind.init import init_workspace

    init_workspace(repo, template="software")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "--allow-empty", "-m", "hivemind init")
    return repo


@pytest.fixture
def git_isolated(monkeypatch, tmp_path) -> None:
    empty = tmp_path / "gitconfig-empty"
    empty.write_text("", encoding="utf-8")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(empty))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")


def _bare(path: Path) -> Path:
    subprocess.run(["git", "init", "--bare", "-q", "-b", "main", str(path)], capture_output=True, text=True, check=True)
    return path


@pytest.fixture
def remote(repo, git_isolated, tmp_path) -> Path:
    bare = _bare(tmp_path / "remote.git")
    git(repo, "remote", "add", "origin", str(bare))
    git(repo, "push", "-q", "-u", "origin", "main")
    return bare


@pytest.fixture
def other_clone(remote, tmp_path) -> Path:
    dest = tmp_path / "other"
    subprocess.run(["git", "clone", "-q", "-b", "main", str(remote), str(dest)], capture_output=True, text=True, check=True)
    git(dest, "config", "user.email", "other@example.com")
    git(dest, "config", "user.name", "Other")
    git(dest, "config", "commit.gpgsign", "false")
    return dest


def commit_push(clone: Path, name: str, text: str, msg: str, *refspec: str) -> None:
    (clone / name).write_text(text, encoding="utf-8")
    git(clone, "add", name)
    git(clone, "commit", "-q", "-m", msg)
    git(clone, "push", "-q", "origin", *(refspec or ("main",)))


@pytest.fixture
def second_remote(repo, git_isolated, tmp_path) -> Path:
    bare = _bare(tmp_path / "second.git")
    git(repo, "remote", "add", "up", str(bare))
    return bare


FAKE_CLAUDE = TESTS / "fixtures" / "fake_claude.py"
FAKE_SCENARIOS = TESTS / "fixtures" / "fake_claude"


class FakeClaude:
    def __init__(self, log: Path, state_dir: Path, projects: Path):
        self.log = log
        self.state_dir = state_dir
        self.projects = projects

    def log_bytes(self) -> list[bytes]:
        try:
            text = self.log.read_text(encoding="ascii")
        except OSError:
            return []
        return [bytes.fromhex(line) for line in text.splitlines() if line]

    def state(self) -> dict:
        for path in sorted(self.state_dir.glob("*.json")):
            try:
                return json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
        return {}

    def transcript(self) -> list[dict]:
        path = self.state().get("transcript_path")
        if not path or not Path(path).is_file():
            return []
        return [json.loads(line) for line in Path(path).read_text(encoding="utf-8").splitlines() if line.strip()]

    def wait_for(self, cond, timeout: float = 10.0, what: str = "the fake claude"):
        deadline = time.monotonic() + timeout
        while True:
            got = cond()
            if got:
                return got
            if time.monotonic() > deadline:
                raise AssertionError(f"timed out waiting for {what}")
            time.sleep(0.05)

    def wait_log(self, count: int, timeout: float = 10.0) -> list[bytes]:
        return self.wait_for(lambda: self.log_bytes() if len(self.log_bytes()) >= count else None, timeout, f"{count} logged tokens")


@pytest.fixture
def parity_claude(tmp_path, monkeypatch):
    from hivemind import launch

    def start(scenario: str | None = None, root: Path | None = None) -> FakeClaude:
        home = Path(os.environ["CLAUDE_CONFIG_DIR"])
        log = tmp_path / "fake-claude.log"
        state_dir = (root or tmp_path / "fake-workspace") / ".hivemind" / "chat"
        projects = home / "projects" / "proj"
        monkeypatch.setattr(launch, "claude_args", lambda r, resume=True, session_id=None: [sys.executable, "-u", str(FAKE_CLAUDE)])
        monkeypatch.setenv("FAKE_CLAUDE_LOG", str(log))
        monkeypatch.setenv("FAKE_CLAUDE_STATE", str(state_dir))
        monkeypatch.setenv("FAKE_CLAUDE_PROJECTS", str(projects))
        if scenario:
            monkeypatch.setenv("FAKE_CLAUDE_SCRIPT", str(FAKE_SCENARIOS / f"{scenario}.json"))
        else:
            monkeypatch.delenv("FAKE_CLAUDE_SCRIPT", raising=False)
        return FakeClaude(log, state_dir, projects)

    return start
