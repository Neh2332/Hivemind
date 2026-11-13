from __future__ import annotations

import json
import os
import sys
import time

import pytest
from conftest import click_ready

from hivemind import search, testrunner


@pytest.fixture
def code(tmp_path):
    root = tmp_path / "proj"
    (root / "src").mkdir(parents=True)
    (root / "src" / "app.py").write_text("def login(email):\n    if not email:\n        raise ValueError('email')\n    return True\n", encoding="utf-8")
    (root / "src" / "Login.tsx").write_text("export const Login = () => <form>Login</form>\n", encoding="utf-8")
    (root / "node_modules" / "x").mkdir(parents=True)
    (root / "node_modules" / "x" / "i.js").write_text("login()\n", encoding="utf-8")
    (root / ".git").mkdir()
    (root / ".git" / "config").write_text("login\n", encoding="utf-8")
    (root / "image.bin").write_bytes(b"login\0\0\0")
    return root


@pytest.fixture(params=["python", "ripgrep"])
def engine(request, monkeypatch):
    if request.param == "python":
        monkeypatch.setattr(search, "rg_exe", lambda: None)
    elif search.rg_exe() is None:
        pytest.skip("ripgrep is not installed")
    return request.param


def test_search_skips_vendor_git_and_binary(code, engine):
    hits, used, truncated = search.search(code, "login")
    assert {h.path for h in hits} == {"src/app.py", "src/Login.tsx"}
    assert not truncated and (used == "ripgrep") == (engine == "ripgrep")
    first = next(h for h in hits if h.path == "src/app.py")
    assert first.line == 1 and first.col == 5


def test_search_case_and_regex(code, engine):
    assert {h.path for h in search.search(code, "Login")[0]} == {"src/Login.tsx"}
    assert {h.path for h in search.search(code, "login", case=True)[0]} == {"src/app.py"}
    assert {h.path for h in search.search(code, "login")[0]} == {"src/app.py", "src/Login.tsx"}
    hits, _, _ = search.search(code, r"raise \w+Error", regex=True)
    assert [(h.path, h.line) for h in hits] == [("src/app.py", 3)]
    assert search.search(code, "raise \\w+Error")[0] == []
    with pytest.raises(ValueError):
        search.search(code, "([", regex=True)


def test_search_patterns_that_look_like_flags(code, engine):
    (code / "notes.md").write_text("use --force carefully\n", encoding="utf-8")
    hits, _, _ = search.search(code, "--force")
    assert [h.path for h in hits] == ["notes.md"]


def test_search_limit(code, engine):
    (code / "many.txt").write_text("hit\n" * 2000, encoding="utf-8")
    for i in range(30):
        (code / f"f{i}.txt").write_text("hit\n" * 40, encoding="utf-8")
    hits, _, truncated = search.search(code, "hit", limit=100)
    assert len(hits) == 100 and truncated


def test_read_file_stays_inside(code, tmp_path):
    (tmp_path / "secret.txt").write_text("x", encoding="utf-8")
    text, note = search.read_file(code, "../secret.txt")
    assert text == "" and "outside" in note
    text, note = search.read_file(code, "image.bin")
    assert text == "" and "Binary" in note
    text, note = search.read_file(code, "src/app.py", limit=10)
    assert len(text) == 10 and "first 10" in note


def test_detect_test_commands(tmp_path):
    py = tmp_path / "py"
    (py / "tests").mkdir(parents=True)
    (py / "tests" / "test_a.py").write_text("def test_a(): pass\n", encoding="utf-8")
    assert [c.argv for c in testrunner.detect(py)] == [["python", "-m", "pytest", "-q"]]
    (py / "uv.lock").write_text("", encoding="utf-8")
    assert testrunner.detect(py)[0].argv == ["uv", "run", "pytest", "-q"]
    js = tmp_path / "js"
    js.mkdir()
    (js / "package.json").write_text(json.dumps({"scripts": {"test": "vitest run"}}), encoding="utf-8")
    (js / "pnpm-lock.yaml").write_text("", encoding="utf-8")
    assert testrunner.detect(js)[0].argv == ["pnpm", "test"]
    blank = tmp_path / "blank"
    blank.mkdir()
    (blank / "package.json").write_text(json.dumps({"scripts": {"test": 'echo "Error: no test specified" && exit 1'}}), encoding="utf-8")
    assert testrunner.detect(blank) == []
    multi = tmp_path / "multi"
    multi.mkdir()
    (multi / "Cargo.toml").write_text("", encoding="utf-8")
    (multi / "go.mod").write_text("", encoding="utf-8")
    (multi / "Makefile").write_text("build:\n\tx\ntest:\n\ty\n", encoding="utf-8")
    assert [c.label for c in testrunner.detect(multi)] == ["cargo test", "go test", "make test"]


@pytest.mark.parametrize("bad", ["pytest | tee x", "npm test && rm -rf /", "a; b", "a > out", "echo $(whoami)", "x `y`", ""])
def test_commands_run_without_a_shell(bad):
    with pytest.raises(ValueError):
        testrunner.split_command(bad)


def test_split_command_keeps_windows_paths():
    argv = testrunner.split_command('"C:\\Program Files\\Python\\python.exe" -m pytest -q')
    if os.name == "nt":
        assert argv == ["C:\\Program Files\\Python\\python.exe", "-m", "pytest", "-q"]
    assert testrunner.split_command("uv run pytest -q") == ["uv", "run", "pytest", "-q"]


PYTEST_OUT = """============================= test session starts =============================
collected 3 items

tests/test_login.py .F.                                                  [100%]

================================== FAILURES ===================================
____________________________ test_empty_email ____________________________
tests/test_login.py:12: AssertionError
=========================== short test summary info ===========================
FAILED tests/test_login.py::test_empty_email - AssertionError: boom
========================= 1 failed, 2 passed in 0.12s =========================
"""
JEST_OUT = """FAIL src/login.test.ts
  ● login › rejects empty email

    expect(received).toBe(expected)
      at Object.<anonymous> (src/login.test.ts:14:5)

Tests:       1 failed, 4 passed, 5 total
"""
CARGO_OUT = """running 3 tests
---- tests::it_fails stdout ----
thread panicked
test result: FAILED. 2 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out
"""
GO_OUT = """--- FAIL: TestLogin (0.00s)
    login_test.go:9: wanted error
--- PASS: TestOther (0.00s)
FAIL
FAIL\texample.com/app\t0.1s
"""


@pytest.mark.parametrize("output,framework,passed,failed,first,path,line", [
    (PYTEST_OUT, "pytest", 2, 1, "tests/test_login.py::test_empty_email", "tests/test_login.py", 12),
    (JEST_OUT, "jest", 4, 1, "login › rejects empty email", "src/login.test.ts", 14),
    (CARGO_OUT, "cargo", 2, 1, "tests::it_fails", "", 0),
    (GO_OUT, "go", 1, 1, "TestLogin", "login_test.go", 9),
])
def test_parse_outputs(output, framework, passed, failed, first, path, line):
    s = testrunner.parse(output)
    assert (s.framework, s.passed, s.failed) == (framework, passed, failed)
    assert s.failures[0].name == first and s.failures[0].path == path and s.failures[0].line == line


def test_parse_unknown_output_uses_exit_code():
    s = testrunner.parse("all good\n")
    assert not s.counted and s.line(0) == "passed" and s.line(2) == "failed (exit code 2)"


def test_start_and_stop(tmp_path):
    proc = testrunner.start(tmp_path, [sys.executable, "-c", "print('hello')"])
    assert proc.stdout.read().strip() == "hello" and proc.wait(timeout=10) == 0
    slow = testrunner.start(tmp_path, [sys.executable, "-c", "import time\nprint('x', flush=True)\ntime.sleep(60)"])
    assert slow.stdout.readline().strip() == "x"
    t = time.time()
    testrunner.stop(slow)
    slow.wait(timeout=15)
    assert time.time() - t < 15
    with pytest.raises(ValueError):
        testrunner.start(tmp_path, ["definitely-not-a-real-program-xyz"])


async def wait_for(pilot, cond, tries=100):
    for _ in range(tries):
        await pilot.pause(0.05)
        if cond():
            return True
    return False


@pytest.mark.tui
async def test_files_tab_search_view_and_editor(ws, monkeypatch):
    from hivemind.tui.app import HivemindApp
    from hivemind.tui.widgets import ContextMenu

    monkeypatch.setattr(search, "rg_exe", lambda: None)
    (ws / "src").mkdir(exist_ok=True)
    (ws / "src" / "app.py").write_text("one\ntwo\ndef login():\n    pass\n", encoding="utf-8")
    opened = []
    monkeypatch.setattr(HivemindApp, "open_in_editor", lambda self, target, line=None, root=None: opened.append((target.name, line)))
    app = HivemindApp(root=ws, start_tab="files")
    async with app.run_test(size=(180, 50)) as pilot:
        await pilot.pause(0.4)
        pane = app.screen.pane("files")
        await pilot.click("#files-q")
        await pilot.press(*"def login")
        await pilot.press("enter")
        assert await wait_for(pilot, lambda: pane.query_one("#files-results").option_count > 0)
        assert pane.hits[0].path == "src/app.py" and pane.hits[0].line == 3
        results = pane.query_one("#files-results")
        assert await wait_for(pilot, lambda: results.region.height > 2)
        await pilot.click("#files-results", offset=(4, 1))
        assert await wait_for(pilot, lambda: pane.current == "src/app.py")
        assert pane.current_line == 3
        await pilot.click("#files-open")
        await pilot.pause(0.1)
        assert opened[-1] == ("app.py", 3)
        await pilot.click("#files-results", offset=(4, 1), button=3)
        await pilot.pause(0.2)
        assert isinstance(app.screen, ContextMenu)
        app.pop_screen()
        await pilot.click("#files-refresh")
        await pilot.pause(0.2)
        assert pane.query_one("#files-tree").display


@pytest.mark.tui
async def test_tests_tab_runs_and_lists_failures(ws, monkeypatch):
    from hivemind.tui.app import HivemindApp
    from hivemind.tui.widgets import ConfirmDialog, InputPrompt

    script = ws / "fake_tests.py"
    script.write_text("print('tests/test_login.py:12: AssertionError')\n"
                      "print('FAILED tests/test_login.py::test_empty_email - AssertionError')\n"
                      "print('==== 1 failed, 2 passed in 0.10s ====')\n"
                      "raise SystemExit(1)\n", encoding="utf-8")
    (ws / "tests").mkdir(exist_ok=True)
    (ws / "tests" / "test_login.py").write_text("\n" * 20, encoding="utf-8")
    app = HivemindApp(root=ws, start_tab="tests")
    async with app.run_test(size=(180, 50)) as pilot:
        await pilot.pause(0.4)
        pane = app.screen.pane("tests")
        await pilot.click("#tests-edit")
        await pilot.pause(0.2)
        assert isinstance(app.screen, InputPrompt)
        app.screen.query_one("#value").value = f'"{sys.executable}" fake_tests.py'
        await click_ready(pilot, "#ok")
        await pilot.pause(0.2)
        assert pane.command().endswith("fake_tests.py")
        await pilot.click("#tests-run")
        await pilot.pause(0.2)
        assert isinstance(app.screen, ConfirmDialog)
        await click_ready(pilot, "#ok")
        assert await wait_for(pilot, lambda: pane.failures, tries=200)
        summary = str(pane.query_one("#tests-summary").render())
        assert "failed" in summary and "1 failed" in summary and "2 passed" in summary
        await pilot.click("#tests-failures", offset=(4, 1))
        await pilot.pause(0.3)
        assert app.screen.active_tab == "files"
        assert app.screen.pane("files").current == "tests/test_login.py"
        events = (ws / ".hivemind" / "events.jsonl").read_text(encoding="utf-8")
        assert '"type": "tests"' in events


@pytest.mark.tui
async def test_shell_tab(ws, monkeypatch):
    from hivemind.tui import devtools
    from hivemind.tui.app import HivemindApp
    from hivemind.tui.terminal import TerminalView

    monkeypatch.setattr(devtools, "default_shell", lambda: [sys.executable, "-c", "import time\nprint('shell ready', flush=True)\ntime.sleep(60)"])
    app = HivemindApp(root=ws, start_tab="shell")
    async with app.run_test(size=(180, 50)) as pilot:
        await pilot.pause(0.4)
        pane = app.screen.pane("shell")
        await pilot.click("#shell-new")
        await pilot.pause(0.5)
        shells = app.shells[str(ws)]
        assert len(shells) == 1 and shells[0].alive
        assert pane.query(TerminalView)
        await pilot.click("#shell-new")
        await pilot.pause(0.5)
        assert len(app.shells[str(ws)]) == 2
        first = app.shells[str(ws)][1]
        await pilot.click("#shell-close")
        await pilot.pause(0.5)
        assert len(app.shells[str(ws)]) == 1 and not first.alive
    assert not any(s.alive for s in app.shells[str(ws)])


@pytest.mark.tui
async def test_sessions_hub_across_workspaces(ws, tmp_path, monkeypatch):
    from hivemind.init import init_workspace
    from hivemind.transcripts import project_dir
    from hivemind.tui.app import HivemindApp

    other = tmp_path / "Other"
    init_workspace(other, template="blank", name="Other")
    for root, sid, prompt in ((ws, "aaaaaaaa-1111-2222-3333-444444444444", "fix login"), (other, "bbbbbbbb-1111-2222-3333-444444444444", "write docs")):
        d = project_dir(root)
        d.mkdir(parents=True, exist_ok=True)
        (d / f"{sid}.jsonl").write_text(json.dumps({"type": "user", "timestamp": "2026-11-08T08:00:00Z", "message": {"content": prompt}}) + "\n", encoding="utf-8")
    opened = []
    app = HivemindApp(root=ws, start_tab="chats")
    async with app.run_test(size=(180, 50)) as pilot:
        await pilot.pause(0.6)
        app.open_workspace = lambda root, start_chat=False: opened.append((root, start_chat))
        pane = app.screen.pane("chats")
        table = pane.query_one("#chat-table")
        assert table.row_count == 1
        await pilot.click("#chat-all")
        assert await wait_for(pilot, lambda: table.row_count == 2)
        assert "Workspace" in [str(c.label) for c in table.columns.values()]
        row = next(r for r in range(2) if str(table.coordinate_to_cell_key((r, 0)).row_key.value).endswith("bbbbbbbb-1111-2222-3333-444444444444"))
        table.move_cursor(row=row)
        await pilot.click("#chat-resume")
        await pilot.pause(0.2)
        assert opened and opened[-1][1] is True and opened[-1][0].name == "Other"
        assert os.environ.pop("HIVEMIND_RESUME_SESSION") == "bbbbbbbb-1111-2222-3333-444444444444"
