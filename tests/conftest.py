from __future__ import annotations

import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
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


REAL_TEMP = Path(tempfile.gettempdir())
OUR_TEMP_PREFIXES = ("hm-", "hivemind", "alignctl-", "pytest-")
TEMP_VARS = ("TEMP", "TMP", "TMPDIR")
_RESULT = pytest.StashKey[dict]()
_TEMP_BEFORE = pytest.StashKey[set]()


def _clear_readonly(func, path, exc) -> None:
    if isinstance(exc, FileNotFoundError):
        return
    try:
        os.chmod(path, stat.S_IWRITE)
        func(path)
    except OSError:
        pass


def rmtree_robust(path: Path | str, tries: int = 3) -> bool:
    kw = {"onexc": _clear_readonly} if sys.version_info >= (3, 12) else {"onerror": lambda f, p, ei: _clear_readonly(f, p, ei[1])}
    for i in range(tries):
        if not os.path.lexists(path):
            return True
        shutil.rmtree(path, **kw)
        if not os.path.lexists(path):
            return True
        time.sleep(0.1 * (i + 1))
    return not os.path.lexists(path)


def _temp_names() -> set[str]:
    try:
        return {e.name for e in os.scandir(REAL_TEMP)}
    except OSError:
        return set()


def _is_worker(config) -> bool:
    return hasattr(config, "workerinput")


def pytest_sessionstart(session):
    if not _is_worker(session.config):
        session.config.stash[_TEMP_BEFORE] = _temp_names()


@pytest.hookimpl(wrapper=True, tryfirst=True)
def pytest_runtest_makereport(item, call):
    rep = yield
    item.stash.setdefault(_RESULT, {})[rep.when] = rep.passed
    return rep


@pytest.fixture(scope="session", autouse=True)
def _session_temp(tmp_path_factory):
    folder = tmp_path_factory.mktemp("systemp", numbered=False)
    old_env = {k: os.environ.get(k) for k in TEMP_VARS}
    old_dir = tempfile.tempdir
    for k in TEMP_VARS:
        os.environ[k] = str(folder)
    tempfile.tempdir = str(folder)
    try:
        yield folder
    finally:
        tempfile.tempdir = old_dir
        for k, v in old_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        rmtree_robust(folder)


@pytest.fixture(autouse=True)
def _remove_passed_tmp_path(request, tmp_path):
    yield
    if request.config.getini("tmp_path_retention_policy") == "failed" and request.node.stash.get(_RESULT, {}).get("call", False):
        rmtree_robust(tmp_path)


@pytest.hookimpl(trylast=True)
def pytest_sessionfinish(session, exitstatus):
    config = session.config
    if _is_worker(config) or _TEMP_BEFORE not in config.stash:
        return
    factory = getattr(config, "_tmp_path_factory", None)
    basetemp = getattr(factory, "_basetemp", None)
    given = getattr(factory, "_given_basetemp", None)
    if basetemp is not None and given is None and exitstatus == 0:
        rmtree_robust(basetemp)
        root = Path(basetemp).parent
        for garbage in root.glob("garbage-*"):
            rmtree_robust(garbage)
        current = root / "pytest-current"
        if current.is_symlink() and not current.exists():
            try:
                current.unlink()
            except OSError:
                pass
        try:
            root.rmdir()
        except OSError:
            pass
    report = config.pluginmanager.get_plugin("terminalreporter")
    new = sorted(_temp_names() - config.stash[_TEMP_BEFORE])
    ours = [n for n in new if n.lower().startswith(OUR_TEMP_PREFIXES) and not (exitstatus != 0 and n.lower().startswith("pytest-of-"))]
    others = [n for n in new if n not in ours and not n.lower().startswith("pytest-of-")]
    if report is not None:
        for n in others[:20]:
            report.write_line(f"warning: new entry in the system Temp folder after the tests: {REAL_TEMP / n}")
        for n in ours:
            report.write_line(f"error: the tests left this in the system Temp folder: {REAL_TEMP / n}", red=True)
    if ours and session.exitstatus == 0:
        session.exitstatus = pytest.ExitCode.TESTS_FAILED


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
    for key in [k for k in os.environ if k in {"CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SSE_PORT"}
                or (k.startswith("HIVEMIND_") and k.endswith("TOKEN")) or (k.startswith("ANTHROPIC_") and k.endswith(("_KEY", "_TOKEN")))]:
        monkeypatch.delenv(key)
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


def _root_forms(root: Path) -> list[str]:
    text = str(root)
    return [text.replace("\\", "\\\\"), text, root.as_posix()]


def _rooted_files(root: Path) -> list[Path]:
    forms = _root_forms(root)
    found = []
    for path in root.rglob("*"):
        if ".git" in path.relative_to(root).parts or not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        if any(f in text for f in forms):
            found.append(path.relative_to(root))
    return found


def _rebase_root(root: Path, files: list[Path], old: Path, new: Path) -> None:
    from hivemind.gen.agents import HEADER_PREFIX, content_hash

    pairs = list(zip(_root_forms(old), _root_forms(new), strict=True))
    for rel in files:
        path = root / rel
        text = path.read_bytes().decode("utf-8")
        for a, b in pairs:
            text = text.replace(a, b)
        head = text.find(HEADER_PREFIX)
        if head >= 0 and re.search(r"hash:[0-9a-f]{12} -->", text):
            rest = text[head:]
            body = rest.partition("\n")[2]
            text = re.sub(r"hash:[0-9a-f]{12} -->", f"hash:{content_hash(text[:head] + body)} -->", text, count=1)
        path.write_bytes(text.encode("utf-8"))


@pytest.fixture(scope="session")
def _templates(tmp_path_factory):
    from hivemind.init import init_workspace

    base = tmp_path_factory.mktemp("templates")
    empty = base / "gitconfig-empty"
    empty.write_text("", encoding="utf-8")
    mp = pytest.MonkeyPatch()
    for key, value in {
        "GIT_CONFIG_GLOBAL": str(empty),
        "GIT_CONFIG_NOSYSTEM": "1",
        "HIVEMIND_HOME": str(base / "hmhome"),
        "HIVEMIND_WORKSPACES_ROOT": str(base / "Hivemind"),
        "CLAUDE_CONFIG_DIR": str(base / "claude-home"),
        "HIVEMIND_ACCOUNTS_ROOT": str(base / "userhome"),
    }.items():
        mp.setenv(key, value)
    try:
        plain = base / "plain" / "app"
        plain.mkdir(parents=True)
        git(plain, "init", "-q", "-b", "main")
        git(plain, "config", "user.email", "test@example.com")
        git(plain, "config", "user.name", "Test")
        git(plain, "config", "commit.gpgsign", "false")
        (plain / "README.md").write_text("hello\n", encoding="utf-8")
        git(plain, "add", ".")
        git(plain, "commit", "-q", "-m", "init")
        initialised = base / "initialised" / "app"
        shutil.copytree(plain, initialised)
        init_workspace(initialised, template="software", register_ws=False)
        git(initialised, "add", "-A")
        git(initialised, "commit", "-q", "--allow-empty", "-m", "hivemind init")
    finally:
        mp.undo()
    return plain, initialised, _rooted_files(initialised)


@pytest.fixture
def repo(tmp_path, git_isolated, _templates) -> Path:
    return Path(shutil.copytree(_templates[0], tmp_path / "app"))


@pytest.fixture
def fixture_ws(tmp_path) -> Path:
    dest = tmp_path / "fixture"
    shutil.copytree(FIXTURE, dest)
    return dest


@pytest.fixture
def ws(repo, _templates) -> Path:
    from hivemind.registry import register

    template = _templates[1]
    for item in template.iterdir():
        if item.name == ".git":
            continue
        if item.is_dir():
            shutil.copytree(item, repo / item.name, dirs_exist_ok=True)
        else:
            shutil.copy2(item, repo / item.name)
    shutil.copy2(template / ".git" / "info" / "exclude", repo / ".git" / "info" / "exclude")
    _rebase_root(repo, _templates[2], template.resolve(), repo.resolve())
    git(repo, "commit", "-q", "--allow-empty", "-m", "hivemind init")
    register(repo, template="software")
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


@pytest.fixture
def fake_sdk():
    from fixtures.fake_sdk import FakeSdk

    return FakeSdk()
