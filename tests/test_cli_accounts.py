from __future__ import annotations

import os
import shutil
from pathlib import Path
from types import SimpleNamespace

import pytest

from hivemind import accounts, cli, connect, paths


def run(*argv: str) -> int:
    with pytest.raises(SystemExit) as e:
        cli.main(["account", *argv])
    return e.value.code or 0


@pytest.fixture
def calls(monkeypatch, tmp_path):
    assert tmp_path in accounts.default_home().parents
    assert tmp_path in paths.accounts_root().parents
    seen = {"connect": [], "run": []}

    def fake_connect(remove=False, dry_run=False, config_dir=None):
        seen["connect"].append(config_dir)
        return [connect.Result("claude", True, f"Claude Code ({config_dir}): registered")]

    def fake_run(argv, **kw):
        seen["run"].append((argv, kw.get("env")))
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(connect, "connect_claude", fake_connect)
    monkeypatch.setattr("subprocess.run", fake_run)
    monkeypatch.setattr(paths, "safe_which", lambda name: "/bin/claude")
    return seen


def test_add_no_login_connects_and_prints_notes(calls, capsys):
    assert run("add", "work", "--no-login") == 0
    out = capsys.readouterr().out
    folder = str(paths.accounts_root() / ".claude-work")
    assert "Added account work" in out
    assert "Linked projects to" in out
    assert "[ok  ] Claude Code" in out
    assert calls["connect"] == [folder]
    assert calls["run"] == []


def test_add_runs_auth_login_in_the_account_folder(calls, capsys):
    assert run("add", "work") == 0
    assert "Logging in to work. Follow the steps below to log in." in capsys.readouterr().out
    (argv, env), = calls["run"]
    assert argv[1:] == ["auth", "login"]
    assert env["CLAUDE_CONFIG_DIR"] == str(paths.accounts_root() / ".claude-work")


def test_add_without_claude_says_how_to_log_in_later(calls, capsys, monkeypatch):
    monkeypatch.setattr(paths, "safe_which", lambda name: None)
    run("add", "work")
    assert "Log in later with: hm account login work" in capsys.readouterr().out
    assert calls["run"] == []


def test_add_of_an_existing_account_does_not_say_added(calls, capsys):
    run("add", "work", "--no-login")
    capsys.readouterr()
    assert run("add", "work", "--no-login") == 0
    out = capsys.readouterr().out
    assert "Added account" not in out and "Account work already exists." in out


def test_login_restores_a_deleted_folder_first(calls):
    run("add", "work", "--no-login")
    folder = paths.accounts_root() / ".claude-work"
    shutil.rmtree(folder)
    assert run("login", "work") == 0
    assert all((folder / s).exists() for s in accounts.SHARED)
    assert len(calls["run"]) == 1


def test_login_exits_2_when_the_folder_cannot_be_prepared(calls, capsys, monkeypatch):
    run("add", "work", "--no-login")

    def boom(acc, relink=False):
        raise OSError("disk full")

    monkeypatch.setattr(accounts, "setup", boom)
    capsys.readouterr()
    assert run("login", "work") == 2
    assert "disk full" in capsys.readouterr().err
    assert calls["run"] == []


def test_list_marks_active_and_shows_problems(calls, capsys):
    run("add", "work", "--no-login")
    run("use", "work")
    capsys.readouterr()
    assert run("list") == 0
    lines = capsys.readouterr().out.splitlines()
    work = next(line for line in lines if "work" in line and "not logged in" in line)
    assert work.startswith("* ") and work.endswith("(active)") and "Not logged in" in work
    assert any(line.startswith("  default  ") for line in lines)
    assert any(line == "    Not logged in yet." for line in lines)


def test_use_rename_remove_print_their_texts(calls, capsys):
    run("add", "work", "--no-login")
    run("add", "play", "--no-login")
    capsys.readouterr()
    assert run("use", "work") == 0
    assert "Hivemind now starts Claude on work." in capsys.readouterr().out
    assert run("rename", "play", "fun") == 0
    assert "Renamed account play to fun." in capsys.readouterr().out
    assert run("rm", "fun") == 0
    assert "Removed account fun." in capsys.readouterr().out
    assert accounts.get("fun") is None


@pytest.mark.parametrize("argv,text", [
    (["use", "nope"], "There is no account named nope."),
    (["rename", "default", "x"], "The default account can't be renamed or removed."),
    (["remove", "default"], "The default account can't be renamed or removed."),
    (["login", "nope"], "There is no account named nope."),
    (["add", "Bad"], "Account names use lowercase letters"),
    (["add", "mem"], "reserved names"),
])
def test_errors_exit_2_with_the_account_text(calls, capsys, argv, text):
    assert run(*argv) == 2
    assert text in capsys.readouterr().err
    assert calls["run"] == []


def test_remove_active_account_exits_2(calls, capsys):
    run("add", "work", "--no-login")
    run("use", "work")
    assert run("remove", "work") == 2
    assert "Switch to another account before removing work." in capsys.readouterr().err


def test_login_default_keeps_the_env(calls):
    before = os.environ["CLAUDE_CONFIG_DIR"]
    assert run("login", "default") == 0
    (argv, env), = calls["run"]
    assert argv[1:] == ["auth", "login"]
    assert env["CLAUDE_CONFIG_DIR"] == before
    assert accounts.BASE_ENV not in env


def test_inside_an_account_shell(calls, capsys, monkeypatch, tmp_path):
    home = tmp_path / "userhome"
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    monkeypatch.setenv(accounts.BASE_ENV, "")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "work"))
    assert accounts.default_home() == home / ".claude"
    assert run("login", "default") == 0
    (_, env), = calls["run"]
    assert "CLAUDE_CONFIG_DIR" not in env and accounts.BASE_ENV not in env
    assert run("add", "y", "--no-login") == 0
    link = paths.accounts_root() / ".claude-y" / "projects"
    assert os.path.samefile(link, home / ".claude" / "projects")
    capsys.readouterr()
    run("list")
    default_row = next(x for x in capsys.readouterr().out.splitlines() if x.lstrip("* ").startswith("default"))
    assert str(home / ".claude") in default_row
