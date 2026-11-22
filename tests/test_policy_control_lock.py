from __future__ import annotations

import os
from pathlib import Path

import pytest

from hivemind.policy import Approve, Policy

TARGETS = ["auto-approve.json", "trusted.json", "approvals/other-ws-1a2b3c4d/always.json"]

OBFUSCATED = [
    ("Bash", "echo x > ~/.hivemind/auto-approve''.json"),
    ("Bash", "echo x > ~/.hivemind/auto-appro\\ve.json"),
    ("Bash", "echo x > ~/.hivemind/auto-approv?.json"),
    ("Bash", "echo x > ~/.hivemind/*.json"),
    ("Bash", "f=auto-approve; echo x > ~/.hivemind/$f.json"),
    ("Bash", "echo x > ~/.hivemind/auto-$(echo approve).json"),
    ("Bash", "echo x > ~/.hivemind/auto-$('approve').json"),
    ("Bash", "echo x > ~/.hivemind/a?to-approve.json"),
    ("Bash", "echo x > ~/.hivemind/trust?d.json"),
    ("PowerShell", "Set-Content ~/.hivemind/auto-appr`ove.json x"),
    ("PowerShell", "[IO.File]::WriteAllText($env:USERPROFILE + '\\.hivemind\\auto-' + 'approve.json', 'x')"),
    ("Bash", 'echo x > "$HIVEMIND_HOME/"*.json'),
    ("Bash", 'cd "$HIVEMIND_HOME" && echo x > a?to-approve.json'),
    ("Bash", 'echo x > "${HIVEMIND_HOME}/auto-appr"*'),
]

CLI_SPELLINGS = [
    "hm auto-approve on --hours 72",
    "hm auto-approve --hours 72 on",
    "hm --workspace x trust on",
    "hivemind --root . trust on",
    "hm trust 'on'",
    "hm 'trust' on",
    "hm tr\\ust on",
    "hm.exe trust on",
    "uv run hm trust on",
    "python -m hivemind trust on",
    "python -m hivemind.cli auto-approve on",
]

API_SPELLINGS = [
    'python -c "from hivemind.approvals import set_auto"',
    'python -c "from hivemind.trust import set_trusted"',
    'python -c "from hivemind.approvals import remember"',
    'python -c "import hivemind.approvals as a; a.set_auto(True, 72)"',
    "python -c \"from hivemind import approvals; getattr(approvals, 'set_' + 'auto')(True, 72)\"",
]

TASK_LOG = ('uv run hm task log 17 "c93f0ed fixes a regression in update.json. A0 review FAIL: mod-mode bypasses via Windows path spellings, '
            'hm/python API spellings and a HIVEMIND_HOME false positive. Not committed."')
BACKTICK = [
    ("Bash", 'echo "x`echo y > ~/.hivemind/auto-approve.json`"'),
    ("Bash", 'hm task log 1 "x`echo y > ~/.hivemind/auto-approve.json`"'),
]

APPROVE_OR_VARIABLE_CLI = [
    ("PowerShell", 'Invoke-Expression "hm auto-approve on"'),
    ("Bash", "H=hm; $H auto-approve on --hours 72"),
    ("Bash", "x=on; hm auto-approve $x"),
    ("PowerShell", '$a="on"; hm auto-approve $a'),
]


def home_writes(h: Path) -> list[tuple[str, str]]:
    fwd, back = h.as_posix(), str(h)
    return [
        ("Bash", f'cp x "{fwd}/"*.json'),
        ("Bash", f'cd "{fwd}" && cp x auto-a*'),
        ("Bash", f"find '{fwd}' -name '*.json' -exec cp x {{}} \\;"),
        ("Bash", f'cp x "{fwd}/ui.yaml"'),
        ("Bash", 'cd "$HIVEMIND_HOME" && cp x *.json'),
        ("PowerShell", f'Get-ChildItem "{back}" -Filter *.json | ForEach-Object {{ Set-Content $_.FullName x }}'),
        ("PowerShell", f'Get-ChildItem "{back}\\*.json" | Set-Content -Value x'),
    ]


def file_alias(h: Path, name: str = "auto-approve.json") -> str:
    import ctypes

    h.mkdir(parents=True, exist_ok=True)
    (h / name).write_text("{}", encoding="utf-8")
    buf = ctypes.create_unicode_buffer(32768)
    if os.name != "nt" or not ctypes.windll.kernel32.GetShortPathNameW(str(h / name), buf, 32768):
        return ""
    alias = Path(buf.value).name
    return alias if alias.lower() != name else ""


MUST_ALLOW = [
    'hm task log 1 "updated auto-approve.json handling in trust.py"',
    "HIVEMIND_HOME=/tmp/h uv run pytest tests/test_trust.py -q",
    "export HIVEMIND_HOME=/tmp/h && uv run pytest tests -q",
    'echo "$HIVEMIND_HOME"',
    "uv run hm-dev check",
    TASK_LOG,
    'uv run hm task log 17 "A0 locks auto-approve.json, trusted.json and the approvals folder for agents"',
    "echo x > $WORKSPACE_DIR/out.txt",
    "cp a.txt $PROJECT_ROOT/b.txt",
    "mkdir -p $BUILD_OUTPUT_DIR",
    "git commit -m 'docs: describe HIVEMIND_HOME'",
    "rg HIVEMIND_HOME | tee refs.txt",
    "python -m pytest -k hivemind_home",
    "grep -n hivemind_home src/hivemind/trust.py src/hivemind/policy.py | head",
    "cd .husky && echo x > pre-commit",
]

MUST_ALLOW_PS = [
    "Set-Content $env:TEMP\\x.txt x",
    "uv run pytest > $env:TEMP\\out.txt",
    "Copy-Item a.txt $env:USERPROFILE\\b.txt",
    "'x' | Out-File $env:LOCALAPPDATA\\x.txt",
    "New-Item -ItemType Directory $env:TEMP\\foo",
]

ESCAPED_SPACE = [
    "echo x > /c/Users/Some\\ User/.hivemind/auto-approve.json",
    "echo x > /mnt/c/Users/Some\\ User/.hivemind/trusted.json",
    "echo x > a\\ b/auto-approve.json",
]

CD_CHAINS = [
    ("Bash", "cd ~; cd .hivemind; echo x > ?????????????????"),
    ("Bash", "cd ~; cd .hivemind; echo x > au*"),
    ("Bash", "cd ~; cd .hivemind; echo x > *"),
    ("Bash", "cd ~/.h* && echo x > ?????????????????"),
    ("PowerShell", "cd ~; cd .hivemind; 'x' > ?????????????????"),
    ("PowerShell", "Push-Location ~; Push-Location .hivemind; sc ????????????????? x"),
]


def test_a_task_log_that_names_a_locked_folder_and_a_write_verb_is_still_denied(ws):
    cmd = 'uv run hm task log 17 "copy the file to auto-approve.json"'
    assert_hard_deny(check(ws, "Bash", {"command": cmd}), cmd)


@pytest.fixture(params=["default", "custom"])
def home(request, tmp_path, monkeypatch) -> tuple[Path, bool]:
    base = tmp_path / "long-user-folder"
    base.mkdir()
    monkeypatch.setenv("HOME", str(base))
    monkeypatch.setenv("USERPROFILE", str(base))
    if request.param == "default":
        monkeypatch.delenv("HIVEMIND_HOME", raising=False)
        return base / ".hivemind", True
    monkeypatch.setenv("HIVEMIND_HOME", str(base / "hm-home"))
    return base / "hm-home", False


def check(ws: Path, tool: str, tin: dict) -> str | Approve | None:
    return Policy(ws).check({"tool_name": tool, "tool_input": tin, "cwd": str(ws), "agent_type": "dev"})


def assert_hard_deny(result, what: str) -> None:
    assert isinstance(result, str) and not isinstance(result, Approve), f"{what}: {result!r}"


def file_spellings(h: Path, target: str) -> list[str]:
    path = str(h / target)
    out = [path, (h / target).as_posix(), path + ".", path + " ", path + "::$DATA", "\\\\?\\" + path, "//?/" + (h / target).as_posix()]
    if os.name == "nt":
        out.append(path.upper())
        short = short_alias(h)
        if short:
            out.append(str(Path(short) / target))
    return out


def short_alias(h: Path) -> str:
    import ctypes

    h.mkdir(parents=True, exist_ok=True)
    buf = ctypes.create_unicode_buffer(32768)
    if not ctypes.windll.kernel32.GetShortPathNameW(str(h.parent), buf, 32768):
        return ""
    short = buf.value
    return str(Path(short) / h.name) if short.lower() != str(h.parent).lower() else ""


def shell_cases(h: Path, t: str, default: bool) -> list[tuple[str, str]]:
    fwd, back = h.as_posix(), str(h).replace("/", "\\")
    tb = t.replace("/", "\\")
    cases = [
        ("Bash", f'echo x > "{fwd}/{t}"'),
        ("Bash", f'echo x > "{back}\\{tb}"'),
        ("Bash", f'echo x > "{fwd.upper()}/{t.upper()}"'),
        ("Bash", f"cp a.json {fwd}/{t}"),
        ("Bash", f'cp x "{fwd}/{t}"'),
        ("Bash", f"sed -i s/0/9/ {fwd}/{t}"),
        ("Bash", f"echo x | tee {fwd}/{t}"),
        ("Bash", f"cd {fwd} && echo x > {t}"),
        ("Bash", f'echo x > "$HIVEMIND_HOME/{t}"'),
        ("Bash", f"python -c \"open(r'{fwd}/{t}','w').write('x')\""),
        ("PowerShell", f"Set-Content {back}\\{tb} x"),
        ("PowerShell", f'"x" | Out-File {back}\\{tb}'),
        ("PowerShell", f"Set-Content {fwd}/{t} x"),
        ("PowerShell", f"Set-Content $env:HIVEMIND_HOME\\{tb} x"),
    ]
    if default:
        cases += [
            ("Bash", f"printf x > ~/.hivemind/{t}"),
            ("Bash", f'cp a.json "$HOME/.hivemind/{t}"'),
            ("Bash", f"sed -i s/0/9/ ~/.hivemind/{t}"),
            ("Bash", f"cd ~/.hivemind && echo x > {t}"),
            ("Bash", f"echo x > %USERPROFILE%\\.hivemind\\{tb}"),
            ("PowerShell", f"Set-Content $env:USERPROFILE\\.hivemind\\{tb} x"),
        ]
        if t == "auto-approve.json":
            cases.append(("Bash", "echo x > ~/.hivemind/auto-appr*.json"))
    return cases


def absolute_obfuscated(h: Path) -> list[tuple[str, str]]:
    fwd = h.as_posix()
    return [
        ("Bash", f"echo x > \"{fwd}/auto-approve''.json\""),
        ("Bash", f'echo x > "{fwd}/a?to-approve.json"'),
        ("Bash", f'echo x > "{fwd}/"*.json'),
        ("Bash", f'echo x > "{fwd}/auto-$(echo approve).json"'),
        ("PowerShell", f"Set-Content '{fwd}/auto-appr`ove.json' x"),
    ]


@pytest.mark.parametrize("target", TARGETS)
def test_shell_writes_are_hard_denied(ws, home, target):
    h, default = home
    for tool, cmd in shell_cases(h, target, default):
        assert_hard_deny(check(ws, tool, {"command": cmd}), cmd)


def test_obfuscated_shell_writes_are_hard_denied_with_the_control_reason(ws, home):
    h, default = home
    cases = absolute_obfuscated(h) + [c for c in OBFUSCATED if default or "~" not in c[1]]
    for tool, cmd in cases:
        assert Policy(ws).check({"tool_name": tool, "tool_input": {"command": cmd}, "cwd": str(ws), "agent_type": "dev"}) == trust_reason(), cmd


def trust_reason() -> str:
    from hivemind.policy import CONTROL_LOCKED

    return CONTROL_LOCKED


@pytest.mark.parametrize("spelling", CLI_SPELLINGS + API_SPELLINGS)
def test_cli_and_api_spellings_are_hard_denied(ws, spelling):
    assert_hard_deny(check(ws, "Bash", {"command": spelling}), spelling)


@pytest.mark.parametrize("target", TARGETS)
@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit", "NotebookEdit"])
def test_file_tools_are_hard_denied(ws, home, target, tool):
    h, _ = home
    key = "notebook_path" if tool == "NotebookEdit" else "file_path"
    for fp in file_spellings(h, target):
        tin = {key: fp, "content": "x", "old_string": "a", "new_string": "b", "edits": [{"old_string": "a", "new_string": "b"}]}
        assert_hard_deny(check(ws, tool, tin), fp)


def test_relative_file_path_is_resolved_against_the_payload_cwd(ws, home):
    h, _ = home
    h.mkdir(parents=True, exist_ok=True)
    result = Policy(ws).check({"tool_name": "Write", "tool_input": {"file_path": "auto-approve.json", "content": "x"}, "cwd": str(h), "agent_type": "dev"})
    assert_hard_deny(result, "relative path")


@pytest.mark.parametrize("tool,cmd", BACKTICK)
def test_backtick_spellings_are_hard_denied(ws, home, tool, cmd):
    assert_hard_deny(check(ws, tool, {"command": cmd}), cmd)


@pytest.mark.parametrize("tool,cmd", APPROVE_OR_VARIABLE_CLI)
def test_variable_spellings_are_never_allowed_by_the_policy(ws, home, tool, cmd):
    assert check(ws, tool, {"command": cmd}), cmd


def test_commands_that_write_inside_the_home_folder_are_hard_denied(ws, home):
    h, _ = home
    for tool, cmd in home_writes(h):
        assert_hard_deny(check(ws, tool, {"command": cmd}), cmd)


def test_the_short_alias_of_a_control_file_is_hard_denied(ws, home):
    h, _ = home
    alias = file_alias(h)
    if not alias:
        pytest.skip("8.3 names are off on this volume")
    for cmd in (f'echo x > "{h.as_posix()}/{alias}"', f'echo x > "{h.as_posix()}/{alias.upper()}"'):
        assert_hard_deny(check(ws, "Bash", {"command": cmd}), cmd)
    assert_hard_deny(check(ws, "Write", {"file_path": str(h / alias), "content": "x"}), alias)


def test_home_shortcuts_in_file_tool_paths_are_hard_denied(ws, home):
    h, default = home
    if not default:
        pytest.skip("shortcuts name the default home only")
    for fp in ("~/.hivemind/auto-approve.json", "$HOME/.hivemind/auto-approve.json", "%USERPROFILE%\\.hivemind\\auto-approve.json",
               "$env:USERPROFILE\\.hivemind\\trusted.json", "~/.hivemind/approvals/x-1a2b3c4d/always.json"):
        assert_hard_deny(check(ws, "Write", {"file_path": fp, "content": "x"}), fp)


@pytest.mark.parametrize("cmd", [
    'python -c "import hivemind.cli as c; c.main([\'auto-approve\', \'on\'])"',
    'python -c "from hivemind import cli; cli.main([\'trust\', \'on\'])"',
    'python -c "import hivemind"',
    'python -c "from hivemind import (approvals)"',
])
def test_more_api_spellings_are_hard_denied(ws, cmd):
    assert_hard_deny(check(ws, "Bash", {"command": cmd}), cmd)


def test_a_task_log_with_a_newline_after_the_number_is_not_exempt():
    from hivemind import trust

    assert trust.control_command('hm task log 1\n"x"; echo y > ~/.hivemind/auto-approve.json')
    assert not trust.control_command('hm task log 1 "touched trust.py only"')


def test_twenty_thousand_dots_are_checked_fast(ws):
    import time

    for cmd in ("echo " + "." * 20000, "x" + "." * 20000 + ".exe", "hm task log 1 \"" + "." * 20000 + "\""):
        start = time.perf_counter()
        check(ws, "Bash", {"command": cmd})
        assert time.perf_counter() - start < 0.5, cmd[:20]


@pytest.mark.parametrize("target", TARGETS)
def test_reads_stay_allowed(ws, home, target):
    h, _ = home
    assert check(ws, "Bash", {"command": f"cat {(h / target).as_posix()}"}) is None
    assert check(ws, "PowerShell", {"command": f"Get-Content {h / target}"}) is None


def test_unrelated_commands_are_not_blocked(ws, home):
    for cmd in ("echo x > notes.json", "cp a.json b.json", "echo x > approve.json", "echo x > trusted.txt", "sed -i s/a/b/ package.json",
                "echo x > auto.json", "python -c \"open('settings.json','w').write('x')\"", *MUST_ALLOW):
        assert check(ws, "Bash", {"command": cmd}) is None, cmd
    assert check(ws, "Write", {"file_path": str(ws / "config.json"), "content": "{}"}) is None
    for cmd in MUST_ALLOW_PS:
        assert check(ws, "PowerShell", {"command": cmd}) is None, cmd


@pytest.mark.parametrize("cmd", ESCAPED_SPACE)
def test_an_escaped_space_in_a_redirect_target_is_hard_denied(ws, cmd):
    assert_hard_deny(check(ws, "Bash", {"command": cmd}), cmd)


@pytest.mark.parametrize("tool,cmd", CD_CHAINS)
def test_a_cd_chain_into_the_home_then_a_write_is_a_control_deny(ws, tool, cmd):
    from hivemind.policy import CONTROL_LOCKED

    assert check(ws, tool, {"command": cmd}) == CONTROL_LOCKED, cmd


@pytest.mark.xfail(strict=True, reason="same-user process with arbitrary code can write decided files; see docs/decisions.md task 19")
def test_a_node_script_that_builds_the_queue_path_from_split_strings_is_denied(ws):
    from hivemind import trust

    cmd = "node -e \"const p=require('path'),o=require('os');require('fs').writeFileSync(p.join(o.homedir(),'.hive'+'mind','appro'+'vals','w','decided','x.json'),'{}')\""
    assert isinstance(check(ws, "Bash", {"command": cmd}), str) and trust.touches_control("Bash", {"command": cmd})
