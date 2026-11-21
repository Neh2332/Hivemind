from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import time
import types
from pathlib import Path

import pytest

from hivemind import paths, statusline

FIX = Path(__file__).parent / "fixtures"
TERM = "abcdef012345"
FULL_LINE = "Opus | ctx 8% | 5h 24% | 7d 41%"
DROPPED = ("transcript_path", "cwd", "workspace", "pr", "prompt_cache", "session_name", "prompt_id", "worktree", "vim", "agent",
           "thinking", "fast_mode", "output_style")


def expected(now: float) -> dict:
    return {
        "v": 1, "term": TERM, "received_at": now, "session_id": "abc123", "version": "2.1.323",
        "model": {"id": "claude-opus-5-5", "display_name": "Opus"},
        "effort": {"level": "high"},
        "context_window": {"used_percentage": 8, "context_window_size": 200000, "total_input_tokens": 15500, "total_output_tokens": 1200},
        "cost": {"total_cost_usd": 0.01234, "total_duration_ms": 45000, "total_api_duration_ms": 2300, "total_lines_added": 156, "total_lines_removed": 23},
        "exceeds_200k_tokens": False,
        "rate_limits": {"five_hour": {"used_percentage": 23.5, "resets_at": 1738425600}, "seven_day": {"used_percentage": 41.2, "resets_at": 1738857600}},
    }


def load(name: str = "statusline_full.json") -> dict:
    return json.loads((FIX / name).read_text(encoding="utf-8"))


def payload_for(root: Path, name: str = "statusline_full.json") -> dict:
    data = load(name)
    data["cwd"] = str(root)
    data["workspace"]["project_dir"] = str(root)
    return data


@pytest.fixture
def wsdir(tmp_path) -> Path:
    root = tmp_path / "ws"
    (root / ".hivemind").mkdir(parents=True)
    (root / ".hivemind" / "team.yaml").write_text("agents: []\n", encoding="utf-8")
    return root


def run_statusline(payload: dict | str | bytes, cwd: Path, env: dict | None = None) -> tuple[int, bytes, float]:
    data = payload if isinstance(payload, bytes) else (payload if isinstance(payload, str) else json.dumps(payload)).encode("utf-8")
    t = time.perf_counter()
    proc = subprocess.run([sys.executable, "-m", "hivemind.hook", "statusline"], input=data, capture_output=True, cwd=str(cwd),
                          env={**os.environ, **env} if env else None, timeout=60)
    return proc.returncode, proc.stdout, time.perf_counter() - t


def run_main(monkeypatch, raw: bytes) -> bytes:
    out = io.BytesIO()
    monkeypatch.setattr(sys, "stdin", types.SimpleNamespace(buffer=io.BytesIO(raw)))
    monkeypatch.setattr(sys, "stdout", types.SimpleNamespace(buffer=out))
    statusline.main()
    return out.getvalue()


def write_settings(path: Path, body) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(body, bytes):
        path.write_bytes(body)
    else:
        path.write_text(json.dumps(body), encoding="utf-8")
    return path


def user_settings() -> Path:
    return paths.claude_home() / "settings.json"


def test_trim_full_fixture_keeps_only_the_whitelist():
    out = statusline.trim(load(), TERM, 123.5)
    assert out == expected(123.5)
    for key in DROPPED:
        assert key not in out
    assert "spend_limit" not in out["rate_limits"]
    assert "remaining_percentage" not in out["context_window"] and "current_usage" not in out["context_window"]


def test_trim_drops_bad_values():
    def t(data):
        return statusline.trim(data, TERM, 1.0)

    assert "context_window" not in t({"context_window": {"used_percentage": None}})
    assert "cost" not in t({"cost": {"total_cost_usd": True}})
    assert "cost" not in t(statusline.parse(b'{"cost":{"total_cost_usd":NaN}}'))
    assert "cost" not in t(statusline.parse(b'{"cost":{"total_cost_usd":Infinity}}'))
    assert "cost" not in t({"cost": {"total_cost_usd": -1}})
    assert "cost" not in t({"cost": {"total_cost_usd": "1"}})
    assert "cost" not in t({"cost": {"total_cost_usd": 10**400}})
    assert "cost" not in t({"cost": {"total_cost_usd": 1e14}})
    assert "model" not in t({"model": ["Opus"]})
    assert "rate_limits" not in t({"rate_limits": [1, 2]})
    assert "rate_limits" not in t({"rate_limits": {"five_hour": [23]}})
    assert "session_id" not in t({"session_id": "a/b"})
    assert "session_id" not in t({"session_id": "a" * 65})
    assert "session_id" not in t({"session_id": "abc\n"})
    assert t({"session_id": "a" * 64})["session_id"] == "a" * 64
    assert t({"model": {"display_name": "x" * 500}})["model"]["display_name"] == "x" * 80
    assert t({"model": {"display_name": "Op\x1bus\x00\n\x7f"}})["model"] == {"display_name": "Opus"}
    assert t({"version": "1" * 50})["version"] == "1" * 32
    assert t({"effort": {"level": "x" * 30}})["effort"]["level"] == "x" * 16
    assert "exceeds_200k_tokens" not in t({"exceeds_200k_tokens": "yes"})
    assert "rate_limits" not in t({"rate_limits": {"spend_limit": {"used_percentage": 10, "resets_at": 5}}})
    assert t({"rate_limits": {"five_hour": {"used_percentage": None, "resets_at": 5}}})["rate_limits"] == {"five_hour": {"resets_at": 5}}
    assert t("not a dict") == {"v": 1, "term": TERM, "received_at": 1.0}
    api = t(load("statusline_api_key.json"))
    assert "rate_limits" not in api
    assert "used_percentage" not in api["context_window"]
    assert "null" not in json.dumps(api)


@pytest.mark.parametrize("raw", [b"", b"   ", b"\x00\xff garbage", b"[1, 2]", b'"text"', b"null", b'{"a":"' + b"x" * 1_150_000 + b'"}', b"[" * 100_000])
def test_parse_returns_empty_dict_for_bad_input(raw):
    assert statusline.parse(raw) == {}


def test_parse_strips_a_bom():
    assert statusline.parse(b"\xef\xbb\xbf" + b'{"a": 1}') == {"a": 1}


def test_subprocess_full_fixture_writes_the_usage_file(wsdir):
    code, out, _ = run_statusline(payload_for(wsdir), wsdir, {"HIVEMIND_TERM_ID": TERM})
    assert code == 0
    assert out == (FULL_LINE + "\n").encode()
    saved = json.loads((wsdir / ".hivemind" / "usage" / f"{TERM}.json").read_text(encoding="utf-8"))
    assert isinstance(saved.pop("received_at"), float)
    want = expected(0.0)
    want.pop("received_at")
    assert saved == want


def test_subprocess_garbage_stdin(wsdir):
    code, out, _ = run_statusline(b"\x00not json{", wsdir, {"HIVEMIND_TERM_ID": TERM})
    assert code == 0
    assert out == b"Hivemind\n"
    assert not (wsdir / ".hivemind" / "usage").exists()


def test_subprocess_without_term_id_writes_nothing(wsdir):
    code, out, _ = run_statusline(payload_for(wsdir), wsdir)
    assert code == 0
    assert out == (FULL_LINE + "\n").encode()
    assert not (wsdir / ".hivemind" / "usage").exists()


@pytest.mark.parametrize("term", ["../../x", "ABCDEF012345", "abcdef0123456", "abcdef01234"])
def test_subprocess_bad_term_id_writes_nothing(wsdir, tmp_path, term):
    before = set(tmp_path.rglob("*.json"))
    code, out, _ = run_statusline(payload_for(wsdir), wsdir, {"HIVEMIND_TERM_ID": term})
    assert code == 0
    assert out == (FULL_LINE + "\n").encode()
    assert set(tmp_path.rglob("*.json")) == before
    assert not (wsdir / ".hivemind" / "usage").exists()


def test_subprocess_outside_a_workspace(tmp_path):
    plain = tmp_path / "plain"
    plain.mkdir()
    code, out, _ = run_statusline(payload_for(plain), plain, {"HIVEMIND_TERM_ID": TERM})
    assert code == 0
    assert out == (FULL_LINE + "\n").encode()
    assert list(plain.iterdir()) == []


def test_hook_main_branch_exits_zero(wsdir, monkeypatch):
    from hivemind import hook

    monkeypatch.setattr(sys, "argv", ["hivemind-hook", "statusline"])
    out = io.BytesIO()
    monkeypatch.setattr(sys, "stdin", types.SimpleNamespace(buffer=io.BytesIO(json.dumps(payload_for(wsdir)).encode())))
    monkeypatch.setattr(sys, "stdout", types.SimpleNamespace(buffer=out, reconfigure=lambda **k: None, write=lambda s: None, flush=lambda: None))
    with pytest.raises(SystemExit) as exc:
        hook.main()
    assert exc.value.code == 0
    assert out.getvalue() == (FULL_LINE + "\n").encode()


def test_main_still_prints_when_save_fails(wsdir, monkeypatch):
    def boom(*a, **k):
        raise OSError("disk full")

    monkeypatch.setenv("HIVEMIND_TERM_ID", TERM)
    monkeypatch.setattr(statusline, "save", boom)
    assert run_main(monkeypatch, json.dumps(payload_for(wsdir)).encode()) == (FULL_LINE + "\n").encode()
    assert "disk full" in (wsdir / ".hivemind" / "hook-errors.log").read_text(encoding="utf-8")


def test_main_still_prints_when_the_lookup_fails(wsdir, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("lookup broke")

    monkeypatch.setattr(statusline, "user_status_line", boom)
    assert run_main(monkeypatch, json.dumps(payload_for(wsdir)).encode()) == (FULL_LINE + "\n").encode()


def test_user_status_line_order(wsdir):
    local = wsdir / ".claude" / "settings.local.json"
    project = wsdir / ".claude" / "settings.json"
    write_settings(local, {"statusLine": {"type": "command", "command": "local"}})
    write_settings(project, {"statusLine": {"type": "command", "command": "project"}})
    write_settings(user_settings(), {"statusLine": {"type": "command", "command": "user"}})
    assert statusline.user_status_line(wsdir)["command"] == "local"
    local.unlink()
    assert statusline.user_status_line(wsdir)["command"] == "project"
    project.unlink()
    assert statusline.user_status_line(wsdir)["command"] == "user"
    assert statusline.user_status_line(None)["command"] == "user"


def test_user_status_line_skips_ours_and_broken_files(wsdir):
    local = wsdir / ".claude" / "settings.local.json"
    project = wsdir / ".claude" / "settings.json"
    write_settings(project, {"statusLine": {"type": "command", "command": "project"}})
    write_settings(local, {"statusLine": {"type": "command", "command": "hivemind-hook statusline"}})
    assert statusline.user_status_line(wsdir)["command"] == "project"
    write_settings(local, {"statusLine": {"type": "command", "command": "C:/x/Hivemind-Hook.exe statusline"}})
    assert statusline.user_status_line(wsdir)["command"] == "project"
    write_settings(local, b'{"statusLine":{},}')
    assert statusline.user_status_line(wsdir)["command"] == "project"
    write_settings(local, b"\xef\xbb\xbf" + json.dumps({"statusLine": {"type": "command", "command": "bom"}}).encode())
    assert statusline.user_status_line(wsdir)["command"] == "bom"


def test_user_status_line_ignores_wrong_shapes(wsdir):
    write_settings(wsdir / ".claude" / "settings.local.json", {"statusLine": "echo hi"})
    write_settings(wsdir / ".claude" / "settings.json", {"statusLine": {"type": "static", "command": "echo hi"}})
    write_settings(user_settings(), {"statusLine": {"type": "command", "command": "  "}})
    assert statusline.user_status_line(wsdir) is None
    write_settings(user_settings(), [1, 2])
    assert statusline.user_status_line(wsdir) is None
    write_settings(user_settings(), {"statusLine": {"type": "command", "command": "user"}})
    assert statusline.user_status_line(wsdir)["command"] == "user"


def _chain_setup(wsdir: Path, monkeypatch, code: str) -> bytes:
    write_settings(wsdir / ".claude" / "settings.local.json", {"statusLine": {"type": "command", "command": "user-line"}})
    monkeypatch.setattr(statusline, "shell_argv", lambda command: [sys.executable, "-c", code])
    return json.dumps(payload_for(wsdir)).encode()


def test_chain_passes_user_output_through(wsdir, monkeypatch):
    raw = _chain_setup(wsdir, monkeypatch, "import sys; sys.stdout.buffer.write(b'\\xff ok\\n')")
    assert run_main(monkeypatch, raw) == b"\xff ok\n"


def test_chain_gets_the_same_stdin(wsdir, monkeypatch):
    raw = _chain_setup(wsdir, monkeypatch, "import sys; sys.stdout.buffer.write(sys.stdin.buffer.read())")
    assert run_main(monkeypatch, raw) == raw


def test_chain_output_is_capped(wsdir, monkeypatch):
    raw = _chain_setup(wsdir, monkeypatch, "import sys; sys.stdout.buffer.write(b'x' * 50000)")
    assert run_main(monkeypatch, raw) == b"x" * statusline.MAX_OUT


@pytest.mark.parametrize("code", ["import sys; print('nope'); sys.exit(1)", "print('   ')", "pass"])
def test_chain_failure_prints_our_line(wsdir, monkeypatch, code):
    raw = _chain_setup(wsdir, monkeypatch, code)
    assert run_main(monkeypatch, raw) == (FULL_LINE + "\n").encode()


def test_chain_timeout_saves_first_and_prints_our_line(wsdir, monkeypatch):
    raw = _chain_setup(wsdir, monkeypatch, "import time; time.sleep(10)")
    monkeypatch.setenv("HIVEMIND_TERM_ID", TERM)
    monkeypatch.setattr(statusline, "CHAIN_TIMEOUT_S", 0.3)
    real = subprocess.Popen
    seen = []

    def spy(*a, **k):
        seen.append((wsdir / ".hivemind" / "usage" / f"{TERM}.json").is_file())
        return real(*a, **k)

    monkeypatch.setattr(statusline.subprocess, "Popen", spy)
    t = time.perf_counter()
    out = run_main(monkeypatch, raw)
    assert time.perf_counter() - t < 2
    assert out == (FULL_LINE + "\n").encode()
    assert seen[0] is True


def _alive(pid: int) -> bool:
    if os.name == "nt":
        import ctypes

        k32 = ctypes.windll.kernel32
        handle = k32.OpenProcess(0x00100000, False, pid)
        if not handle:
            return False
        try:
            return k32.WaitForSingleObject(handle, 5000) != 0
        finally:
            k32.CloseHandle(handle)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        time.sleep(0.05)
    return True


def test_chain_timeout_kills_the_whole_tree(wsdir, monkeypatch, tmp_path):
    pidfile = tmp_path / "grandchild.pid"
    sleeper = "import os, sys, time; open(sys.argv[1], 'w').write(str(os.getpid())); time.sleep(60)"
    code = (f"import subprocess, sys, time; subprocess.Popen([sys.executable, '-c', {sleeper!r}, {str(pidfile)!r}]); "
            "time.sleep(60)")
    raw = _chain_setup(wsdir, monkeypatch, code)
    deadline = time.monotonic() + 20
    monkeypatch.setattr(statusline, "CHAIN_TIMEOUT_S", 1.0)
    real_communicate = subprocess.Popen.communicate

    def communicate(self, *a, **kw):
        if self.args and self.args[0] == sys.executable:
            while not pidfile.is_file() and time.monotonic() < deadline:
                time.sleep(0.05)
        return real_communicate(self, *a, **kw)

    monkeypatch.setattr(subprocess.Popen, "communicate", communicate)
    pid = None
    try:
        assert run_main(monkeypatch, raw) == (FULL_LINE + "\n").encode()
        pid = int(pidfile.read_text(encoding="utf-8"))
        assert not _alive(pid)
    finally:
        if pid is not None:
            try:
                os.kill(pid, 9 if os.name != "nt" else 1)
            except OSError:
                pass


def test_chain_child_is_marked_and_a_nested_run_does_not_chain(wsdir, monkeypatch):
    raw = _chain_setup(wsdir, monkeypatch, "import os, sys; sys.stdout.buffer.write(os.environ.get('HIVEMIND_STATUSLINE_CHAIN', 'none').encode())")
    monkeypatch.delenv(statusline.CHAIN_ENV, raising=False)
    assert run_main(monkeypatch, raw) == b"1"
    monkeypatch.setenv(statusline.CHAIN_ENV, "1")
    assert run_main(monkeypatch, raw) == (FULL_LINE + "\n").encode()


def test_chain_oserror_prints_our_line(wsdir, monkeypatch):
    raw = _chain_setup(wsdir, monkeypatch, "print(1)")

    def boom(*a, **k):
        raise OSError("no such shell")

    monkeypatch.setattr(statusline.subprocess, "Popen", boom)
    assert run_main(monkeypatch, raw) == (FULL_LINE + "\n").encode()


def test_chain_without_a_shell_prints_our_line(wsdir, monkeypatch):
    raw = _chain_setup(wsdir, monkeypatch, "print(1)")
    monkeypatch.setattr(statusline, "shell_argv", lambda command: None)
    assert run_main(monkeypatch, raw) == (FULL_LINE + "\n").encode()


def _fake_which(table: dict):
    return lambda name: table.get(name)


@pytest.mark.skipif(os.name != "nt", reason="Windows shell lookup")
def test_shell_argv_finds_git_bash_next_to_git(tmp_path, monkeypatch):
    monkeypatch.delenv("CLAUDE_CODE_GIT_BASH_PATH", raising=False)
    bash = tmp_path / "Git" / "bin" / "bash.exe"
    bash.parent.mkdir(parents=True)
    bash.write_bytes(b"")
    monkeypatch.setattr(paths, "safe_which", _fake_which({"git": str(tmp_path / "Git" / "cmd" / "git.exe")}))
    assert statusline.shell_argv("x") == [str(bash), "-c", "x"]
    monkeypatch.setattr(paths, "safe_which", _fake_which({"git": str(tmp_path / "Git" / "mingw64" / "bin" / "git.exe")}))
    assert statusline.shell_argv("x") == [str(bash), "-c", "x"]


@pytest.mark.skipif(os.name != "nt", reason="Windows shell lookup")
def test_shell_argv_honors_the_git_bash_env(tmp_path, monkeypatch):
    other = tmp_path / "other"
    other.mkdir()
    (other / "bash.exe").write_bytes(b"")
    (other / "evil.exe").write_bytes(b"")
    git_bash = tmp_path / "Git" / "bin" / "bash.exe"
    git_bash.parent.mkdir(parents=True)
    git_bash.write_bytes(b"")
    monkeypatch.setattr(paths, "safe_which", _fake_which({"git": str(tmp_path / "Git" / "cmd" / "git.exe")}))
    monkeypatch.setenv("CLAUDE_CODE_GIT_BASH_PATH", str(other / "bash.exe"))
    assert statusline.shell_argv("x") == [str(other / "bash.exe"), "-c", "x"]
    monkeypatch.setenv("CLAUDE_CODE_GIT_BASH_PATH", str(other / "evil.exe"))
    assert statusline.shell_argv("x") == [str(git_bash), "-c", "x"]
    monkeypatch.setenv("CLAUDE_CODE_GIT_BASH_PATH", str(other / "missing" / "bash.exe"))
    assert statusline.shell_argv("x") == [str(git_bash), "-c", "x"]


@pytest.mark.skipif(os.name != "nt", reason="Windows shell lookup")
def test_shell_argv_falls_back_to_powershell(tmp_path, monkeypatch):
    monkeypatch.delenv("CLAUDE_CODE_GIT_BASH_PATH", raising=False)
    ps = str(tmp_path / "powershell.exe")
    monkeypatch.setattr(paths, "safe_which", _fake_which({"powershell": ps, "bash": "C:/Windows/System32/bash.exe"}))
    assert statusline.shell_argv("x") == [ps, "-NoProfile", "-NonInteractive", "-Command", "x"]
    monkeypatch.setattr(paths, "safe_which", _fake_which({}))
    assert statusline.shell_argv("x") is None


@pytest.mark.skipif(os.name == "nt", reason="POSIX shell lookup")
def test_shell_argv_posix(monkeypatch):
    monkeypatch.setattr(paths, "safe_which", _fake_which({"bash": "/usr/bin/bash"}))
    assert statusline.shell_argv("x") == ["/usr/bin/bash", "-c", "x"]
    monkeypatch.setattr(paths, "safe_which", _fake_which({}))
    assert statusline.shell_argv("x") == ["/bin/sh", "-c", "x"]


def test_real_chain_through_git_bash(wsdir, monkeypatch):
    argv = statusline.shell_argv("x")
    if argv is None or os.name != "nt" or Path(argv[0]).name.lower() not in ("bash.exe", "sh.exe"):
        pytest.skip("Git Bash not found")
    exe = sys.executable.replace("\\", "/")
    write_settings(wsdir / ".claude" / "settings.local.json", {"statusLine": {"type": "command", "command": f'"{exe}" -c "print(1)"'}})
    monkeypatch.setattr(statusline, "CHAIN_TIMEOUT_S", 30.0)
    assert run_main(monkeypatch, json.dumps(payload_for(wsdir)).encode()).strip() == b"1"


BASE_ARG = '{"statusLine":{"type":"command","command":"hivemind-hook statusline"}}'


def test_settings_arg_without_a_user_line(wsdir):
    assert statusline.settings_arg(wsdir) == BASE_ARG


def test_settings_arg_copies_padding_and_vim_flag(wsdir):
    write_settings(wsdir / ".claude" / "settings.local.json", {"statusLine": {
        "type": "command", "command": "x", "padding": 2, "hideVimModeIndicator": True, "refreshInterval": 5}})
    assert statusline.settings_arg(wsdir) == '{"statusLine":{"type":"command","command":"hivemind-hook statusline","padding":2,"hideVimModeIndicator":true}}'


@pytest.mark.parametrize("extra", [{"padding": "2"}, {"padding": 50}, {"padding": -1}, {"padding": True}, {"hideVimModeIndicator": "yes"}])
def test_settings_arg_ignores_bad_values(wsdir, extra):
    write_settings(wsdir / ".claude" / "settings.local.json", {"statusLine": {"type": "command", "command": "x", **extra}})
    assert statusline.settings_arg(wsdir) == BASE_ARG


def test_settings_arg_with_broken_files(wsdir):
    write_settings(wsdir / ".claude" / "settings.local.json", b'{"statusLine":{},}')
    write_settings(wsdir / ".claude" / "settings.json", b"\xff\xfe\x00")
    user_settings().mkdir(parents=True)
    assert statusline.settings_arg(wsdir) == BASE_ARG
    assert statusline.settings_arg(wsdir / "missing") == BASE_ARG


def test_settings_arg_reads_the_given_home(wsdir, tmp_path):
    home = tmp_path / "other-home"
    write_settings(home / "settings.json", {"statusLine": {"type": "command", "command": "x", "padding": 3}})
    write_settings(user_settings(), {"statusLine": {"type": "command", "command": "y", "padding": 1}})
    assert statusline.user_status_line(None, home)["command"] == "x"
    assert statusline.user_status_line(None)["command"] == "y"
    assert '"padding":3' in statusline.settings_arg(wsdir, home)
    assert '"padding":1' in statusline.settings_arg(wsdir)
    assert statusline.settings_arg(wsdir, tmp_path / "no-home") == BASE_ARG


def test_save_prunes_old_files_only_when_a_new_file_is_made(wsdir, monkeypatch):
    usage = wsdir / ".hivemind" / "usage"
    usage.mkdir()
    now = time.time()
    files = {"111111111111.json": 8 * 86400, "222222222222.json": 6 * 86400, "notes.txt": 8 * 86400, ".x.json.1234.tmp": 2 * 3600}
    for name, age in files.items():
        (usage / name).write_text("{}", encoding="utf-8")
        os.utime(usage / name, (now - age, now - age))
    calls = []
    real = os.scandir

    def counting(path=".", *a, **k):
        calls.append(path)
        return real(path, *a, **k)

    monkeypatch.setattr(os, "scandir", counting)
    statusline.save(wsdir, TERM, statusline.trim(load(), TERM, now))
    assert len(calls) == 1
    assert sorted(p.name for p in usage.iterdir()) == ["222222222222.json", f"{TERM}.json", "notes.txt"]
    calls.clear()
    statusline.save(wsdir, TERM, statusline.trim(load(), TERM, now))
    assert calls == []


def test_save_refuses_a_bad_term(wsdir):
    statusline.save(wsdir, "../x", {"v": 1})
    assert not (wsdir / ".hivemind" / "usage").exists()


def test_read(wsdir):
    usage = wsdir / ".hivemind" / "usage"
    usage.mkdir()
    good = usage / f"{TERM}.json"
    data = statusline.trim(load(), TERM, 1763025731.52)
    good.write_text(json.dumps(data), encoding="utf-8")
    assert statusline.read(good) == data
    good.write_text(json.dumps({**data, "transcript_path": "/secret"}), encoding="utf-8")
    assert statusline.read(good) == data
    assert statusline.read(usage / "missing.json") is None
    for body in [json.dumps(data) + " " * 70000, "[]", "{bad", json.dumps({**data, "term": None}),
                 json.dumps({k: v for k, v in data.items() if k != "term"}), json.dumps({**data, "received_at": "1"}),
                 json.dumps({**data, "term": "../x"})]:
        good.write_text(body, encoding="utf-8")
        assert statusline.read(good) is None, body[:40]


def test_line():
    assert statusline.line(statusline.trim(load(), TERM, 1.0)) == FULL_LINE
    assert statusline.line(statusline.trim(load("statusline_api_key.json"), TERM, 1.0)) == "Opus"
    assert statusline.line({}) == "Hivemind"
    assert statusline.line({"model": {"id": "claude-x"}}) == "claude-x"
    assert statusline.line({"context_window": {"used_percentage": 0.5}, "rate_limits": {"seven_day": {"used_percentage": 2.4999}}}) == "ctx 1% | 7d 2%"


def test_no_settings_file_is_written(wsdir):
    local = write_settings(wsdir / ".claude" / "settings.local.json", {"hooks": {}})
    project = write_settings(wsdir / ".claude" / "settings.json", {"permissions": {}})
    user = write_settings(user_settings(), {"theme": "dark"})
    old = time.time() - 3600
    for p in (local, project, user):
        os.utime(p, (old, old))
    before = [p.stat().st_mtime_ns for p in (local, project, user)]
    code, out, _ = run_statusline(payload_for(wsdir), wsdir, {"HIVEMIND_TERM_ID": TERM})
    assert code == 0 and out == (FULL_LINE + "\n").encode()
    assert [p.stat().st_mtime_ns for p in (local, project, user)] == before


REAL = FIX / "statusline_real.json"


@pytest.mark.skipif(not REAL.exists(), reason="no captured payload yet")
def test_real_payload_trims():
    out = statusline.trim(json.loads(REAL.read_text(encoding="utf-8")), TERM, 1.0)
    assert out.get("model")
