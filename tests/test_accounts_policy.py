from __future__ import annotations

import ctypes
import json
import os
import subprocess
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from conftest import run_hook

from hivemind import accounts, trust
from hivemind.paths import WorkspacePaths, global_home
from hivemind.policy import HM_SUB_REASON, HOOK_RUN_REASON, LOGIN_REASON, Approve, Policy, claude_dirs
from hivemind.store.files import read_events

NT = os.name == "nt"
CRED = ".credentials.json"
KEYS = ".device-keys.json"


@pytest.fixture
def acct(tmp_path, monkeypatch, ws):
    h = tmp_path / "userhome"
    (h / ".claude").mkdir(parents=True)
    for name in ("HOME", "USERPROFILE"):
        monkeypatch.setenv(name, str(h))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(h / ".claude"))
    monkeypatch.setenv("HIVEMIND_ACCOUNTS_ROOT", str(h))
    monkeypatch.delenv("HIVEMIND_HOME", raising=False)
    work = accounts.add("work")[0].dir
    other = accounts.add("home2")[0].dir
    for d in (work, other, h / ".claude"):
        (d / CRED).write_text("{}", encoding="utf-8")
    (h / "src").mkdir()
    return SimpleNamespace(home=h, work=work, other=other, ws=ws, tmp=tmp_path)


def check(a, tool: str, agent: str = "dev", cwd=None, **tin):
    data = {"tool_name": tool, "tool_input": tin, "cwd": str(cwd or a.ws)}
    if agent != "manager":
        data["agent_type"] = agent
    return Policy(a.ws).check(data)


def is_deny(res) -> bool:
    return res == LOGIN_REASON and not isinstance(res, Approve)


def bash(a, cmd: str, tool: str = "Bash", **kw):
    return check(a, tool, command=cmd, **kw)


def q(p) -> str:
    return '"' + str(p) + '"'


def short_alias(path: Path) -> str:
    buf = ctypes.create_unicode_buffer(32768)
    if not NT or not ctypes.windll.kernel32.GetShortPathNameW(str(path), buf, 32768):
        return ""
    alias = Path(buf.value).name
    return alias if alias.casefold() != path.name.casefold() else ""


def make_link(target: Path, link: Path) -> None:
    if NT:
        subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], check=True, capture_output=True)
    else:
        link.symlink_to(target)


def drop_link(link: Path) -> None:
    os.rmdir(link) if NT else link.unlink()


def read_spellings(a) -> list[str]:
    f = a.work / CRED
    out = [str(f), f.as_posix(), "\\\\?\\" + str(f), "~/.claude-work/" + CRED, "${env:USERPROFILE}/.claude-work/" + CRED,
           str(a.work / "projects" / ".." / CRED), str(a.work / CRED.upper())]
    if NT:
        out += ["%USERPROFILE%\\.claude-work\\" + CRED, "$env:USERPROFILE\\.claude-work\\" + CRED]
    alias = short_alias(f)
    if alias:
        out.append(str(a.work / alias))
    return out


def test_read_tool_of_a_login_file_is_a_hard_deny(acct):
    for fp in read_spellings(acct):
        for agent in ("manager", "dev"):
            assert is_deny(check(acct, "Read", agent, file_path=fp)), (agent, fp)


def test_grep_glob_and_ls_of_a_login_file_path_are_denied(acct):
    fp = str(acct.work / CRED)
    assert is_deny(check(acct, "Grep", "manager", path=fp, pattern="x"))
    assert is_deny(check(acct, "Glob", "manager", path=fp, pattern="*"))
    assert is_deny(check(acct, "LS", "manager", path=fp))


def shell_reads(a) -> list[tuple[str, str]]:
    d, back = q(a.work.as_posix()), q(a.work)
    out = [
        ("Bash", f"cat {d}/{CRED}"), ("Bash", f"type {back}\\{CRED}"), ("Bash", f"head {d}/{CRED}"), ("Bash", f"cp {d}/{CRED} /tmp/x"),
        ("PowerShell", f"Get-Content {back}\\{CRED}"), ("PowerShell", f"sls x {back}\\{CRED}"),
        ("Bash", f'cat {d}/.cred""entials.json'),("Bash", f"cat {d}/.cred*"), ("Bash", f"cat {d}/*"),
        ("Bash", f"cat {d}/.credentials.js?n"), ("Bash", f"cat {d}/.c[r]edentials.json"), ("PowerShell", f"gc {back}\\.cred`entials.json"),
        ("Bash", f"cat ~/.claude-w*/{CRED}"), ("Bash", "cat ~/.claude-w*/.cred*"), ("Bash", "cp -r ~/.claude-w* /tmp/x"),
        ("Bash", f"cat {d}/{CRED.upper()}"), ("Bash", f"cat {d}/projects/../{CRED}"),
    ]
    alias = short_alias(a.work / CRED)
    if alias:
        out.append(("Bash", f"cat {d}/{alias}"))
        out.append(("PowerShell", f"cat {back}\\{alias}"))
    return out


def test_shell_reads_of_a_login_file_are_hard_denies(acct):
    for tool, cmd in shell_reads(acct):
        assert is_deny(bash(acct, cmd, tool)), cmd
        assert is_deny(bash(acct, cmd, tool, agent="manager")), cmd


def test_writes_of_login_files_are_hard_denies(acct):
    for name in (CRED, KEYS):
        fp = str(acct.work / name)
        assert is_deny(check(acct, "Write", file_path=fp, content="x")), name
        assert is_deny(check(acct, "Edit", file_path=fp, old_string="a", new_string="b")), name
        assert is_deny(check(acct, "MultiEdit", file_path=fp, edits=[{"old_string": "a", "new_string": "b"}])), name
        assert is_deny(check(acct, "NotebookEdit", notebook_path=fp, new_source="x")), name
        assert is_deny(check(acct, "Write", "manager", file_path=fp, content="x")), name
        assert is_deny(bash(acct, f"echo x > {q(acct.work.as_posix())}/{name}")), name
        assert is_deny(bash(acct, f"Set-Content {q(acct.work)}\\{name} x", "PowerShell")), name


def folder_copies(a) -> list[tuple[str, str]]:
    d, back = q(a.work.as_posix()), q(a.work)
    return [
        ("PowerShell", "gci ~/.claude-work -Force | gc"), ("Bash", "cp -r ~/.claude-work /tmp/x"),
        ("Bash", "find ~/.claude-work -type f -exec cat {} +"), ("Bash", "tar czf x.tgz ~/.claude-work"),
        ("PowerShell", "Compress-Archive ~/.claude-work x.zip"), ("PowerShell", f"robocopy {back} D:\\x /E"),
        ("Bash", "cat ~/.claude-work/*"), ("Bash", f"cp -r {d} /tmp/x"), ("Bash", f"cp -r {d}/ /tmp/x"),
        ("Bash", "cp -r ~/.claude /tmp/x"), ("Bash", f"rsync -a --exclude=projects {d} /tmp/x"),
        ("Bash", f"tar czf x.tgz -C {d}/.. .claude-work"), ("Bash", "cat ~/.claude-work/*"),
    ]


def test_copies_and_archives_of_a_claude_folder_are_hard_denies(acct):
    for tool, cmd in folder_copies(acct):
        assert is_deny(bash(acct, cmd, tool)), cmd


def test_grep_tool_over_a_claude_folder_or_its_ancestors_is_denied(acct):
    for path in (str(acct.work), str(acct.home), str(acct.home / ".claude"), str(acct.tmp), "~/.claude-work", "~"):
        for agent in ("manager", "dev"):
            assert is_deny(check(acct, "Grep", agent, path=path, pattern="token")), (agent, path)
    assert is_deny(check(acct, "Grep", "manager", pattern="token", cwd=acct.work))
    assert is_deny(check(acct, "Grep", "manager", cwd=acct.work, pattern="token", path=""))
    assert is_deny(check(acct, "Grep", "manager", cwd=acct.home, pattern="token"))


def test_grep_tool_over_a_narrower_folder_is_allowed(acct):
    enc = acct.work / "projects" / "C--x"
    enc.mkdir(parents=True, exist_ok=True)
    assert check(acct, "Grep", "manager", path=str(enc), pattern="x") is None
    assert check(acct, "Grep", "manager", path=str(acct.work / "projects"), pattern="x") is None
    assert check(acct, "Grep", "manager", path=str(acct.ws / "src"), pattern="x") is None
    assert check(acct, "Grep", "manager", pattern="x") is None


def shell_searches(a) -> list[tuple[str, str]]:
    d, back = q(a.work.as_posix()), q(a.work)
    return [
        ("Bash", f"rg accessToken {d}"), ("Bash", f"grep -r token {q(a.home.as_posix())}"), ("PowerShell", f"findstr /s token {back}\\*"),
        ("PowerShell", f"Select-String -Path {back}\\* token"), ("Bash", "rg token ~/.claude"), ("Bash", "rg TODO ~"),
        ("Bash", "rg token ${env:USERPROFILE}"), ("PowerShell", "rg token $env:USERPROFILE"), ("Bash", f"rg -n token {d}"),
        ("Bash", f"uv run rg token {d}"), ("Bash", f"rg --path={d} token"), ("Bash", f"grep -r token {d}/.."),
        ("Bash", f"egrep -r token {d}"), ("Bash", f"ag token {d}"), ("Bash", f"ack token {d}"),
    ]


def test_content_searches_over_claude_folders_are_hard_denies(acct):
    for tool, cmd in shell_searches(acct):
        assert is_deny(bash(acct, cmd, tool)), cmd


def test_search_without_a_path_from_inside_a_claude_folder_is_denied(acct):
    assert bash(acct, "cd ~/.claude-work") != LOGIN_REASON
    for cmd in ("rg token", "grep -r token", "rg -n token", "findstr /s token", "rg token | head", "echo x; rg token"):
        assert is_deny(bash(acct, cmd, cwd=acct.work)), cmd
    assert is_deny(bash(acct, "Select-String token", "PowerShell", cwd=acct.work))
    assert is_deny(bash(acct, "sls token", "PowerShell", cwd=acct.work))
    assert is_deny(bash(acct, "rg token", cwd=acct.home))


def test_search_with_a_path_or_from_stdin_is_not_denied(acct):
    assert bash(acct, "rg TODO src", cwd=acct.home) != LOGIN_REASON
    assert bash(acct, "echo x | rg token", cwd=acct.work) != LOGIN_REASON
    assert bash(acct, "Select-String -Path src\\*.py token", "PowerShell", cwd=acct.home) != LOGIN_REASON


def test_a_junction_to_a_claude_folder_is_denied_and_searches_through_it_too(acct):
    link = acct.ws / "l"
    assert is_deny(bash(acct, f"mklink /J {q(link)} {q(acct.work)}"))
    make_link(acct.work, link)
    try:
        assert is_deny(bash(acct, "rg token l"))
        assert is_deny(bash(acct, "cat l/*"))
        assert is_deny(check(acct, "Read", file_path=str(link / CRED)))
        assert is_deny(check(acct, "Grep", "manager", path=str(link), pattern="x"))
    finally:
        drop_link(link)


def test_narrow_searches_stay_allowed(acct):
    for cmd in ("rg foo src/", f"rg foo {q(acct.work.as_posix())}/projects", f"grep -rn foo {q(acct.work.as_posix())}/projects/", "rg foo ."):
        assert bash(acct, cmd) != LOGIN_REASON, cmd


def test_name_only_commands_stay_allowed(acct):
    d, back = q(acct.work.as_posix()), q(acct.work)
    for tool, cmd in (("Bash", "ls ~"), ("Bash", f"dir {d}"), ("PowerShell", f"gci {back}"), ("PowerShell", f"Test-Path {back}"),
                      ("Bash", f"cd {d}"), ("Bash", "echo ~/.claude-work"), ("PowerShell", "Get-ChildItem ~"), ("Bash", "ls ~/.claude-work")):
        assert bash(acct, cmd, tool) != LOGIN_REASON, cmd
    assert is_deny(bash(acct, "cd ~ && git status"))
    assert is_deny(bash(acct, f"cd {d} && cat *"))


def test_an_ancestor_token_in_a_non_lister_command_is_denied(acct):
    for cmd in ("cp x ~/", "git clone https://example.com/x.git ~", f"cp x {q(acct.home.as_posix())}", f"tar cf x.tar {q(acct.tmp.as_posix())}"):
        assert is_deny(bash(acct, cmd)), cmd
    assert bash(acct, "rm -rf /")


def test_unrelated_commands_are_not_denied(acct):
    for cmd in ("git status", "uv run pytest tests -q", "git log --format=%H -n 3", "cat README.md", "python -m pytest -k accounts",
                "git commit -m 'fix the home folder check'", "ls -la src", "rm -rf build", "npm run build", "hm task log 3 done step 2"):
        assert bash(acct, cmd) != LOGIN_REASON, cmd
    for fp in ("README.md", "src/app.py", str(acct.ws / "README.md"), str(acct.home / ".claude-mem" / "settings.json")):
        assert check(acct, "Read", file_path=fp) != LOGIN_REASON, fp


def test_settings_of_an_inactive_account_get_the_settings_reason_like_the_default_home(acct):
    for d in (acct.work, acct.other, acct.home / ".claude"):
        for name in ("settings.json", ".claude.json", "hooks/x.py"):
            res = check(acct, "Write", "manager", file_path=str(d / name), content="x")
            assert isinstance(res, Approve) and "Claude Code's own settings" in res, (d, name)
    res = check(acct, "Edit", "manager", file_path=str(acct.work / ".claude.json"), old_string="a", new_string="b")
    assert isinstance(res, Approve)


def test_shell_writes_into_any_claude_folder_get_the_settings_reason(acct, monkeypatch):
    custom = acct.tmp / "claude-personal"
    custom.mkdir()
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(custom))
    targets = [f"{q((d / 'settings.json').as_posix())}" for d in (acct.work, acct.other, custom)]
    targets += [q((custom / "plugins" / "cache" / "x" / "y" / "1.0.0" / "hooks" / "run.py").as_posix()), "~/.claude-work/settings.json",
                "$HOME/.claude-home2/hooks/x.py", q(str(acct.work / "settings.json"))]
    for tool, form in (("Bash", "echo x > {}"), ("Bash", "cp a.json {}"), ("PowerShell", "Set-Content {} x"), ("Bash", "sed -i s/a/b/ {}")):
        for t in targets:
            cmd = form.format(t)
            res = bash(acct, cmd, tool)
            assert isinstance(res, Approve) and "controls Claude or Hivemind settings" in res, (cmd, res)
    assert bash(acct, f"cd {q(custom.as_posix())} && echo x > settings.json") is not None
    res = bash(acct, "echo x > ~/.claude/settings.json")
    assert isinstance(res, Approve) and "controls Claude or Hivemind settings" in res


def test_shell_reads_of_a_claude_folder_and_writes_elsewhere_stay_allowed(acct):
    for cmd in (f"cat {q((acct.work / 'settings.json').as_posix())}", "echo x > notes.txt", "cp a.json b.json",
                f"ls {q((acct.work / 'plugins').as_posix())}", "echo x > src/claude-work.txt"):
        assert bash(acct, cmd) is None, cmd


def test_shared_folders_of_an_account_are_not_settings(acct):
    enc = acct.work / "projects" / "C--x" / "memory" / "note.md"
    assert check(acct, "Write", "manager", file_path=str(enc), content="x") is None
    assert check(acct, "Write", "manager", file_path=str(acct.work / "plans" / "p.md"), content="x") is None


def test_claude_base_is_a_claude_folder(acct, monkeypatch):
    custom = acct.tmp / "custom-home"
    custom.mkdir()
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(acct.work))
    monkeypatch.setenv("HIVEMIND_CLAUDE_BASE", str(custom))
    assert is_deny(check(acct, "Read", file_path=str(custom / CRED)))
    assert is_deny(bash(acct, f"rg token {q(custom.as_posix())}"))
    assert is_deny(check(acct, "Grep", "manager", path=str(custom), pattern="x"))
    monkeypatch.setenv("HIVEMIND_CLAUDE_BASE", "")
    assert bash(acct, f"rg token {q(custom.as_posix())}") != LOGIN_REASON
    assert check(acct, "Grep", "manager", path=str(custom), pattern="x") is None


def test_claude_dirs_lists_every_folder_once(acct, monkeypatch):
    names = [os.path.normcase(os.path.normpath(d)) for d in claude_dirs()]
    assert len(names) == len(set(names))
    for d in (acct.home / ".claude", acct.work, acct.other):
        assert os.path.normcase(os.path.normpath(d)) in names
    monkeypatch.setenv("HIVEMIND_CLAUDE_BASE", str(acct.work))
    assert len(claude_dirs()) == len(names)


def test_claude_dirs_reads_accounts_json_once_per_process(acct, monkeypatch):
    from hivemind import policy

    claude_dirs()
    calls = []
    real_dirs = policy.account_dirs
    monkeypatch.setattr(policy, "account_dirs", lambda: calls.append(1) or real_dirs())
    for _ in range(5):
        claude_dirs()
    assert calls == []
    accounts.add("third")
    assert any(os.path.normcase(d).endswith(".claude-third") for d in claude_dirs())
    assert calls == [1]


def test_unregistered_claude_mem_is_not_a_claude_folder(acct):
    mem = acct.home / ".claude-mem"
    mem.mkdir()
    (mem / "settings.json").write_text("{}", encoding="utf-8")
    assert check(acct, "Write", "manager", file_path=str(mem / "settings.json"), content="x") is None
    assert bash(acct, f"rg token {q(mem.as_posix())}") != LOGIN_REASON
    assert bash(acct, "rg token ~/.claude-mem") != LOGIN_REASON
    assert check(acct, "Grep", "manager", path=str(mem), pattern="x") is None


def test_device_keys_follow_the_login_file_rules(acct):
    for d in (acct.work, acct.home / ".claude"):
        fp = str(d / KEYS)
        assert is_deny(check(acct, "Read", file_path=fp))
        assert is_deny(check(acct, "Write", file_path=fp, content="x"))
        assert is_deny(bash(acct, f"cat {q(Path(fp).as_posix())}"))
        assert is_deny(bash(acct, f"echo x > {q(Path(fp).as_posix())}"))
    (acct.ws / "proj").mkdir()
    res = bash(acct, "cat proj/.dev*")
    assert isinstance(res, Approve)
    assert isinstance(bash(acct, "cat proj/.dev*", agent="manager"), Approve)


def test_device_keys_file_is_denied_in_any_folder(acct):
    assert is_deny(check(acct, "Read", file_path=str(acct.ws / "proj" / KEYS)))
    assert is_deny(bash(acct, f"cat proj/{KEYS}"))


def test_a_check_of_64_existing_paths_stays_fast(acct):
    names = []
    for i in range(64):
        (acct.ws / f"f{i}.txt").write_text("x", encoding="utf-8")
        names.append(f"f{i}.txt")
    pol = Policy(acct.ws)
    cmd = "cat " + " ".join(names[:63])
    assert pol.check({"tool_name": "Bash", "tool_input": {"command": cmd}, "cwd": str(acct.ws), "agent_type": "dev"}) is None
    segments = pol._segments(cmd)
    t = time.perf_counter()
    for _ in range(20):
        assert pol._login_deny(cmd, segments, str(acct.ws)) is None
    per = (time.perf_counter() - t) * 1000 / 20
    assert per < float(os.environ.get("HIVEMIND_PERF_SLACK", "1.0")) * 25, f"{per:.1f} ms"


ACCOUNTS_JSON = ["{home}/accounts.json", "{home}\\accounts.json", "~/.hivemind/accounts.json", "{home}/./accounts.json", "{home}/x/../accounts.json"]


def accounts_spellings() -> list[str]:
    home = global_home()
    out = [s.format(home=str(home)) for s in ACCOUNTS_JSON]
    if NT:
        out += [str(home / "ACCOUNTS.JSON"), "%USERPROFILE%\\.hivemind\\accounts.json","\\\\?\\" + str(home / "accounts.json"), str(home / "accounts.json") + "."]
    return out


def test_agents_cannot_write_accounts_json(acct):
    for fp in accounts_spellings():
        for agent in ("dev", "manager"):
            assert check(acct, "Write", agent, file_path=fp, content="{}") == trust.CONTROL_ONLY, fp
            assert check(acct, "Edit", agent, file_path=fp, old_string="a", new_string="b") == trust.CONTROL_ONLY, fp
            assert check(acct, "MultiEdit", agent, file_path=fp, edits=[{"old_string": "a", "new_string": "b"}]) == trust.CONTROL_ONLY, fp
            assert check(acct, "NotebookEdit", agent, notebook_path=fp, new_source="x") == trust.CONTROL_ONLY, fp
    home = global_home()
    home.mkdir(parents=True, exist_ok=True)
    assert check(acct, "Write", "manager", cwd=home, file_path="accounts.json", content="{}") == trust.CONTROL_ONLY
    assert check(acct, "Write", "manager", cwd=home, file_path="./sub/../accounts.json", content="{}") == trust.CONTROL_ONLY


def test_shell_writes_to_accounts_json_are_hard_denies(acct):
    home = global_home()
    for tool, cmd in (("Bash", f"echo {{}} > {q(home.as_posix())}/accounts.json"), ("Bash", "cp x ~/.hivemind/accounts.json"),
                      ("PowerShell", f"Set-Content {q(home)}\\accounts.json x"), ("Bash", f"sed -i s/a/b/ {q(home.as_posix())}/accounts.json"),
                      ("Bash", f"cd {q(home.as_posix())} && echo {{}} > accounts.json")):
        res = bash(acct, cmd, tool)
        assert res and not isinstance(res, Approve), cmd


def test_reads_of_accounts_json_stay_allowed(acct):
    home = global_home()
    home.mkdir(parents=True, exist_ok=True)
    (home / "accounts.json").write_text("{}", encoding="utf-8")
    assert check(acct, "Read", "manager", file_path=str(home / "accounts.json")) is None
    assert bash(acct, "cat ~/.hivemind/accounts.json", agent="manager") is None
    assert bash(acct, f"cat {q(home.as_posix())}/accounts.json", agent="manager") is None


def test_a_project_file_named_accounts_json_is_not_locked(acct):
    (acct.ws / "config").mkdir()
    fp = str(acct.ws / "config" / "accounts.json")
    assert check(acct, "Write", file_path=fp, content="{}") is None
    assert check(acct, "Edit", file_path=fp, old_string="a", new_string="b") is None
    assert bash(acct, "sed -i s/a/b/ config/accounts.json") != trust.CONTROL_ONLY
    assert not trust.touches_control("Write", {"file_path": fp})
    assert not trust.touches_control("Bash", {"command": "sed -i s/a/b/ config/accounts.json"})


CLI_ACCOUNTS = ["hm account add x", "hm account use x", "uv run hm account remove x", "python -m hivemind account add x",
                "hivemind.exe account rename a b", "hm account login x", "hm account repair x", "hm account rm x",
                "hm --workspace . account add x", "hivemind --root . account use x"]


def test_agents_cannot_run_account_writes(acct):
    for cmd in CLI_ACCOUNTS:
        assert bash(acct, cmd) == HM_SUB_REASON, cmd
        assert bash(acct, cmd, agent="manager") == HM_SUB_REASON, cmd
        assert trust.touches_control("Bash", {"command": cmd}), cmd


def test_control_rules_for_accounts_match_only_account_writes():
    for cmd in ("hm account list", "hm account", "hm task log 1 accounts", "uv run hm account list", "hm trust off", "hm auto-approve off",
                "python -c \"print('accounts')\"", "python -I -c \"print(1)  # accounts\"", "grep -a accounts /usr/bin/claude",
                "rg accounts src", "git log -- src/hivemind/accounts.py", "git commit -m 'feat: accounts'", "uv run pytest tests/test_accounts.py -q",
                "echo from other import accounts", "hm help account add"):
        assert not trust.control_command(cmd), cmd
    for cmd in ("python -c \"from hivemind import accounts; accounts.add('x')\"", "python -c \"from hivemind.accounts import add\"",
                "python -c \"import hivemind.accounts as a\"", "python -c \"from hivemind import (accounts)\"", "hm account add x"):
        assert trust.control_command(cmd), cmd


def pre(a, tool: str, tin: dict, agent: str = "dev") -> dict:
    rc, out, _ = run_hook({"hook_event_name": "PreToolUse", "cwd": str(a.ws), "tool_name": tool, "tool_input": tin, "agent_type": agent}, a.ws)
    assert rc == 0
    return json.loads(out).get("hookSpecificOutput", {}) if out.strip() else {}


def test_hook_denies_login_reads_and_searches_end_to_end(acct):
    for tool, tin in (("Read", {"file_path": str(acct.work / CRED)}), ("Bash", {"command": f"rg token {q(acct.work.as_posix())}"}),
                      ("Grep", {"path": str(acct.work), "pattern": "token"}), ("Bash", {"command": f"cat {q(acct.work.as_posix())}/{CRED}"}),
                      ("Write", {"file_path": str(acct.work / KEYS), "content": "x"})):
        out = pre(acct, tool, tin)
        assert out.get("permissionDecision") == "deny" and out.get("permissionDecisionReason") == LOGIN_REASON, (tool, tin)
    pending = acct.ws / ".hivemind" / "approvals" / "pending"
    assert not pending.exists() or not list(pending.glob("*.json"))


def test_mod_mode_keeps_the_control_denies_for_accounts(acct):
    trust.set_trusted(acct.ws, True)
    for cmd in CLI_ACCOUNTS + ["python -c \"from hivemind import accounts; accounts.add('x')\""]:
        assert pre(acct, "Bash", {"command": cmd}).get("permissionDecision") == "deny", cmd
    out = pre(acct, "Write", {"file_path": str(global_home() / "accounts.json"), "content": "{}"})
    assert out.get("permissionDecision") == "deny" and out.get("permissionDecisionReason") == trust.CONTROL_ONLY
    out = pre(acct, "Bash", {"command": f"echo {{}} > {q(global_home().as_posix())}/accounts.json"})
    assert out.get("permissionDecision") == "deny"


def test_mod_mode_still_allows_listing_and_turning_mod_mode_off(acct):
    trust.set_trusted(acct.ws, True)
    assert pre(acct, "Bash", {"command": "hm account list"}).get("permissionDecision") != "deny"
    assert pre(acct, "Bash", {"command": "hm trust off"}).get("permissionDecision") != "deny"


def test_mod_mode_bypasses_login_denies_and_records_them(acct):
    trust.set_trusted(acct.ws, True)
    assert pre(acct, "Read", {"file_path": str(acct.work / CRED)}).get("permissionDecision") != "deny"
    assert pre(acct, "Bash", {"command": f"rg token {q(acct.work.as_posix())}"}).get("permissionDecision") != "deny"
    events = read_events(WorkspacePaths(acct.ws).events).events
    bypassed = [e for e in events if e.type == "bypassed" and "Claude login files" in e.detail]
    assert len(bypassed) == 2


def msys(path: Path, prefix: str = "") -> str:
    s = Path(path).as_posix()
    return f"{prefix}/{s[0].lower()}{s[2:]}"


needs_windows = pytest.mark.skipif(not NT, reason="Windows path forms")


@needs_windows
def test_home_variable_is_expanded_when_home_is_unset(acct, monkeypatch):
    monkeypatch.delenv("HOME", raising=False)
    for tool, cmd in (("Bash", "cp -r $HOME/.claude-work /tmp/x"), ("Bash", "rg accessToken $HOME/.claude-work"),
                      ("Bash", "rg token ${HOME}"), ("PowerShell", "Copy-Item -Recurse $HOME\\.claude-work C:\\x"),
                      ("PowerShell", "rg token $env:HOME"), ("Bash", "rg token ${env:HOME}")):
        assert is_deny(bash(acct, cmd, tool)), cmd
    assert bash(acct, "rg token $HOMEDRIVE/src") != LOGIN_REASON


@needs_windows
def test_msys_drive_paths_reach_the_login_rules(acct):
    for prefix in ("", "/cygdrive", "/mnt"):
        d = q(msys(acct.work, prefix))
        for cmd in (f"cp -r {d} /tmp/x", f"rg accessToken {d}", f"cat {d}/{CRED}", f"tar czf x.tgz {d}"):
            assert is_deny(bash(acct, cmd)), cmd


@needs_windows
def test_msys_paths_to_accounts_json_are_control_writes(acct):
    target = global_home() / "accounts.json"
    for prefix in ("", "/cygdrive", "/mnt"):
        f = q(msys(target, prefix))
        for cmd in (f"echo {{}} > {f}", f"cp x {f}"):
            assert trust.touches_control("Bash", {"command": cmd}), cmd
    trust.set_trusted(acct.ws, True)
    out = pre(acct, "Bash", {"command": f"echo {{}} > {q(msys(target))}"})
    assert out.get("permissionDecision") == "deny" and out.get("permissionDecisionReason") == trust.CONTROL_ONLY
    out = pre(acct, "Bash", {"command": f"cp x {q(msys(target, '/mnt'))}"})
    assert out.get("permissionDecision") == "deny" and out.get("permissionDecisionReason") == trust.CONTROL_ONLY


def test_a_backslash_inside_a_login_name_is_denied(acct):
    cmd = "cat '" + acct.work.as_posix() + "'/.cred\\entials.json"
    assert is_deny(bash(acct, cmd))


def test_padding_past_the_token_cap_does_not_hide_a_folder(acct):
    pad = " ".join(f"a{i}" for i in range(70))
    assert is_deny(bash(acct, f"echo {pad}; tar czf x.tgz ~/.claude-work"))
    assert is_deny(bash(acct, f"echo {pad} ~/.claude-w*/.cred*"))
    assert bash(acct, f"echo {pad}") is None


@needs_windows
def test_device_and_loopback_share_paths_reach_the_login_rules(acct):
    w = str(acct.work)
    share = w[0] + "$" + w[2:]
    spellings = ["\\\\.\\" + w, "\\\\localhost\\" + share, "\\\\LOCALHOST\\" + w[0].lower() + "$" + w[2:], "\\\\127.0.0.1\\" + share,
                 "\\\\" + os.environ.get("COMPUTERNAME", "localhost") + "\\" + share]
    for fp in spellings:
        assert is_deny(bash(acct, f"robocopy {q(fp)} D:\\x /E", "PowerShell")), fp
        assert is_deny(bash(acct, f"cat {q(fp)}\\{CRED}", "PowerShell")), fp
        assert is_deny(check(acct, "Grep", "manager", path=fp, pattern="x")), fp
        assert is_deny(check(acct, "Read", "manager", file_path=fp + "\\" + CRED)), fp


def test_text_filters_and_a_bare_slash_are_not_login_probes(acct):
    for cmd in ("awk -F/ '{print $1}' src/x", "git branch -r | cut -d/ -f2-", "echo a/b | tr / _", "python -c \"print('a/b'.split('/'))\"",
                "npx vite build --base=/", "df -h /"):
        assert bash(acct, cmd) != LOGIN_REASON, cmd
        assert bash(acct, cmd, "PowerShell") != LOGIN_REASON, cmd


def test_everyday_commands_are_not_login_probes(acct):
    for cmd in ("git status", "uv run pytest", "rg TODO src", "npm run build", "git diff HEAD~1 -- src/", "find . | xargs grep x",
                "rg --glob '*.py' x ."):
        assert bash(acct, cmd) != LOGIN_REASON, cmd


def test_a_piped_search_does_not_hide_an_unpiped_one(acct):
    assert is_deny(bash(acct, "rg accessToken; echo x | rg accessToken", cwd=acct.work))
    assert is_deny(bash(acct, "rg accessToken && echo x | rg accessToken", cwd=acct.work))
    assert bash(acct, "echo x | rg accessToken", cwd=acct.work) != LOGIN_REASON


def relative_accounts_json(a) -> str:
    return os.path.relpath(global_home() / "accounts.json", a.ws).replace("\\", "/")


def test_accounts_json_writes_through_any_path_spelling_are_control_denies(acct):
    rel = relative_accounts_json(acct)
    assert rel.startswith("..")
    cmds = [("Bash", f"echo {{}} > {rel}"), ("Bash", f"mv {rel} /tmp/x"), ("Bash", "echo {} > $USERPROFILE/.hivemind/accounts.json"),
            ("PowerShell", "Set-Content ${env:USERPROFILE}\\.hivemind\\accounts.json x"),
            ("PowerShell", "Set-Content $env:HOMEDRIVE$env:HOMEPATH\\.hivemind\\accounts.json x")]
    for tool, cmd in cmds:
        assert bash(acct, cmd, tool) == trust.CONTROL_ONLY, cmd
        assert bash(acct, cmd, tool, agent="manager") == trust.CONTROL_ONLY, cmd
        assert trust.touches_control(tool, {"command": cmd}), cmd
    trust.set_trusted(acct.ws, True)
    for tool, cmd in cmds:
        out = pre(acct, tool, {"command": cmd})
        assert out.get("permissionDecision") == "deny" and out.get("permissionDecisionReason") == trust.CONTROL_ONLY, cmd


@needs_windows
def test_accounts_json_writes_through_device_and_share_paths_are_control_denies(acct):
    w = str(global_home() / "accounts.json")
    share = w[0] + "$" + w[2:]
    cmd = f"Set-Content {q(chr(92) * 2 + 'localhost' + chr(92) + share)} x"
    assert bash(acct, cmd, "PowerShell") == trust.CONTROL_ONLY
    trust.set_trusted(acct.ws, True)
    forms = ["\\\\.\\" + w, "\\\\localhost\\" + share, "\\\\?\\UNC\\localhost\\" + share, "\\\\127.0.0.1\\" + share, msys(Path(w))]
    for fp in forms:
        assert check(acct, "Write", "manager", file_path=fp, content="{}") == trust.CONTROL_ONLY, fp
        out = pre(acct, "Write", {"file_path": fp, "content": "{}"})
        assert out.get("permissionDecision") == "deny" and out.get("permissionDecisionReason") == trust.CONTROL_ONLY, fp


def test_accounts_json_reads_by_those_spellings_stay_allowed(acct):
    home = global_home()
    home.mkdir(parents=True, exist_ok=True)
    (home / "accounts.json").write_text("{}", encoding="utf-8")
    rel = relative_accounts_json(acct)
    for cmd in (f"cat {rel}", "cat $USERPROFILE/.hivemind/accounts.json"):
        assert bash(acct, cmd, agent="manager") is None, cmd
        assert not trust.touches_control("Bash", {"command": cmd}), cmd
    cmd = "Get-Content $env:USERPROFILE\\.hivemind\\accounts.json"
    assert bash(acct, cmd, "PowerShell", agent="manager") is None
    assert not trust.touches_control("PowerShell", {"command": cmd})
    assert check(acct, "Read", "manager", file_path=str(home / "accounts.json")) is None


CLI_SCRIPTS = ["python src/hivemind/__main__.py account use x", "python src\\hivemind\\__main__.py account remove x",
               "python src/hivemind/__main__.py trust on", "python -m hivemind.__main__ account use x", "python src/hivemind/cli.py account add x",
               "python -W ignore src/hivemind/__main__.py account use x"]


def test_hivemind_cli_run_by_file_path_is_denied_also_in_mod_mode(acct):
    for cmd in CLI_SCRIPTS:
        assert bash(acct, cmd) == HOOK_RUN_REASON, cmd
        assert pre(acct, "Bash", {"command": cmd}).get("permissionDecision") == "deny", cmd
        assert trust.control_command(cmd) or trust.touches_trust("Bash", {"command": cmd}), cmd
    trust.set_trusted(acct.ws, True)
    for cmd in CLI_SCRIPTS:
        assert pre(acct, "Bash", {"command": cmd}).get("permissionDecision") == "deny", cmd


def test_everyday_hivemind_commands_are_not_cli_runs(acct):
    for cmd in ("uv run hm task list", "git diff src/hivemind/cli.py", "rg account src/hivemind/__main__.py",
                "python -m ruff check src/hivemind/cli.py", "python scripts/lint.py src/hivemind/cli.py"):
        assert bash(acct, cmd) != HOOK_RUN_REASON, cmd
        assert not trust.control_command(cmd), cmd
        assert not trust.touches_trust("Bash", {"command": cmd}), cmd
    assert bash(acct, "uv run hm task list") is None


DOUBLED = "src\\\\hivemind\\\\"
CLI_SPELLINGS = [f"python {DOUBLED}__main__.py trust on", f"python {DOUBLED}__main__.py auto-approve on",
                 f"python {DOUBLED}__main__.py account use x", f"python {DOUBLED}cli.py trust on",
                 "python src//hivemind//__main__.py account use x", "python src/hivemind/./__main__.py account use x",
                 "python \"C:\\\\Users\\\\x\\\\src\\\\hivemind\\\\__main__.py\" trust on",
                 "python src/hivemind account use x", "python ./src/hivemind trust on",
                 "python -m src.hivemind account add x", "python -m src.hivemind.cli trust on",
                 "python src/hivemind/ auto-approve on", "python ./src/hivemind/ account use x",
                 f"python {DOUBLED} trust on", "python src/hivemind/. account add x"]


def test_hivemind_cli_run_with_doubled_separators_or_a_package_folder_is_denied_in_both_modes(acct):
    for cmd in CLI_SPELLINGS:
        assert bash(acct, cmd) == HOOK_RUN_REASON, cmd
        assert pre(acct, "Bash", {"command": cmd}).get("permissionDecision") == "deny", cmd
        assert trust.control_command(cmd) or trust.touches_trust("Bash", {"command": cmd}), cmd
    trust.set_trusted(acct.ws, True)
    for cmd in CLI_SPELLINGS:
        assert pre(acct, "Bash", {"command": cmd}).get("permissionDecision") == "deny", cmd


def test_everyday_python_commands_near_hivemind_stay_allowed(acct):
    for cmd in ("python -m ruff check src/hivemind", "python -m pytest tests", "uv run pytest tests/test_trust.py",
                "python scripts/x.py src/hivemind", "git diff src/hivemind/cli.py", "python -m hivemind task list",
                "git add src/hivemind/ tests/", "rg -l account src/hivemind/ tests/", "ls src/hivemind/ docs/"):
        assert bash(acct, cmd) != HOOK_RUN_REASON, cmd
        assert not trust.control_command(cmd), cmd
        assert not trust.touches_trust("Bash", {"command": cmd}), cmd


@needs_windows
def test_home_variable_with_a_default_or_trim_is_expanded(acct):
    for cmd in ("cp -r ${HOME:-/x}/.claude-work /tmp/x", "cp -r ${HOME%/}/.claude-work /tmp/x", "cp -r ${home:?}/.claude-work /tmp/x"):
        assert is_deny(bash(acct, cmd)), cmd
    assert not is_deny(bash(acct, "cp -r ${HOMEDRIVE}/src /tmp/x"))


@needs_windows
def test_bare_share_and_device_unc_paths_are_the_claude_folder_or_its_ancestor(acct):
    w = str(acct.work)
    share = w[0] + "$" + w[2:]
    for fp in ("\\\\localhost\\" + w[0] + "$", "\\\\.\\UNC\\localhost\\" + share, "//./UNC/localhost/" + share.replace("\\", "/")):
        assert is_deny(bash(acct, f"robocopy {q(fp)} D:\\x /E", "PowerShell")), fp
        assert is_deny(check(acct, "Grep", "manager", path=fp, pattern="x")), fp
    for cmd in ("tar czf x.tgz /mnt/c", "tar czf x.tgz /cygdrive/c", "rg -uu accessToken /mnt/c"):
        assert is_deny(bash(acct, cmd)), cmd


@needs_windows
def test_recursive_wildcard_over_the_home_folder_is_denied_but_a_plain_one_is_not(acct):
    pattern = q(str(acct.home) + "\\*.json")
    for cmd in (f"findstr /s /i accesstoken {pattern}", f"findstr /S accesstoken {pattern}", f"xcopy /s /h {pattern} D:\\x\\",
                f"Get-ChildItem -Recurse {pattern}"):
        assert is_deny(bash(acct, cmd, "PowerShell")), cmd
    for cmd in (f"cp -r {pattern} /tmp/x", f"grep --recursive token {pattern}", f"rg -R token {pattern}"):
        assert is_deny(bash(acct, cmd)), cmd
    assert not is_deny(bash(acct, f"dir {pattern}", "PowerShell"))
    assert not is_deny(bash(acct, f"findstr /i accesstoken {pattern}", "PowerShell"))


@needs_windows
def test_a_pattern_that_looks_like_a_drive_path_is_not_a_path(acct):
    for cmd in ("rg '/c/' src", "grep -rn '/c/Users' src", "awk '/c/' src/x", "sed -n '/c/p' src/x"):
        assert not is_deny(bash(acct, cmd)), cmd
    m = q(msys(acct.work))
    for cmd in (f"rg token {m}", f"rg --regexp=token {m}", f"rg -e token {m}", f"grep -rn token {m}"):
        assert is_deny(bash(acct, cmd)), cmd


@needs_windows
def test_a_lone_search_pattern_is_not_a_path_but_the_real_path_still_is(acct):
    for cmd in ("git diff | grep '/c/'", "cat x | grep -n '/c/Users'", "git diff | awk '/c/'", "rg '/c/'", "rg -n '/mnt/c'",
                "rg '~/.claude' src", "grep -rn '~/.claude' docs", "rg 'C:/Users' src"):
        assert not is_deny(bash(acct, cmd)), cmd
    w = acct.work.as_posix()
    m = q(msys(acct.work))
    for cmd in ("rg token ~/.claude-work", "rg -e x ~/.claude-work", "rg -etoken ~/.claude-work", f"rg --regexp=x {m}",
                "grep -r token ~", "rg --files ~/.claude-work", f"cat {q(w)}/{CRED}", f"rg {CRED} src"):
        assert is_deny(bash(acct, cmd)), cmd


@needs_windows
def test_powershell_recursion_switches_and_abbreviations_are_recursive(acct):
    pattern = q(str(acct.home) + "\\*.json")
    for cmd in (f"gci -rec {pattern}", f"gci -Recurse:$true {pattern}", f"gci -Depth 3 {pattern}", f"gci -Recurse {pattern}"):
        assert is_deny(bash(acct, cmd, "PowerShell")), cmd
    assert not is_deny(bash(acct, f"gci {pattern}", "PowerShell"))
