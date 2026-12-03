from __future__ import annotations

import asyncio
import os
import re
import socket
import subprocess
import sys
from pathlib import Path

import pytest

SRC = Path(__file__).parent.parent / "src" / "hivemind"
AGENT = SRC / "agent"
BANNED = re.compile(r"claude_code_sdk|import anthropic|from anthropic|api\.anthropic\.com|ANTHROPIC_API_KEY")
SDK = re.compile(r"claude_agent_sdk")


def source_files():
    return [p for p in SRC.rglob("*.py")]


def sdk_offenders(files):
    return [p for p in files if SDK.search(p.read_text(encoding="utf-8")) and not p.is_relative_to(AGENT)]


def test_never_invokes_claude_non_interactively_or_sdk():
    for p in source_files():
        text = p.read_text(encoding="utf-8")
        assert not BANNED.search(text), p
        for m in re.finditer(r'\[\s*"claude"[^\]]*\]', text):
            assert '"-p"' not in m.group(0) and '"--print"' not in m.group(0), p


def test_agent_sdk_only_in_agent_package(tmp_path):
    assert sdk_offenders(source_files()) == []
    stray = tmp_path / "stray.py"
    stray.write_text("import claude_agent_sdk\n", encoding="utf-8")
    assert sdk_offenders([stray]) == [stray]


def test_agent_sdk_is_not_loaded_at_startup():
    code = ("import sys, hivemind.server.app, hivemind.server.run, hivemind.tui.app, hivemind.hook, hivemind.cli; "
            "hivemind.server.app.create_app('t'); print('claude_agent_sdk' in sys.modules)")
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60, env={**os.environ, "HIVEMIND_NO_AUTOSTART": "1"})
    assert out.stdout.strip() == "False", out.stderr


STDLIB_ONLY = ("hook.py", "policy.py", "scan.py", "workflow.py", "routing.py", "workers.py", "ambient.py", "statusline.py", "gelato_skills.py", "gelato_station.py")


def test_stdlib_modules_never_load_the_agent_package():
    mods = ", ".join(f"hivemind.{n[:-3]}" for n in STDLIB_ONLY)
    code = f"import sys, {mods}; print(any(m == 'hivemind.agent' or m.startswith('hivemind.agent.') for m in sys.modules))"
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60, env={**os.environ, "HIVEMIND_NO_AUTOSTART": "1"})
    assert out.stdout.strip() == "False", out.stderr


@pytest.mark.parametrize("name", STDLIB_ONLY)
def test_stdlib_modules_do_not_import_agent(name):
    text = (SRC / name).read_text(encoding="utf-8")
    assert "hivemind.agent" not in text and "from hivemind import agent" not in text, name


def test_only_localhost_network_code():
    for p in source_files():
        text = p.read_text(encoding="utf-8")
        if "urllib.request" in text or "http.client" in text or "socket" in text.replace("socket)", ""):
            assert p.name in {"memory.py", "policy.py", "scan.py"} or p.parent.name == "server", p
    from hivemind.memory import ClaudeMemClient

    with pytest.raises(ValueError):
        ClaudeMemClient(base="http://example.com")._get("/api/health")


async def _fake_chat_turn(ws, fake_sdk, monkeypatch) -> None:
    from fixtures.fake_sdk import load, prompts

    from hivemind.agent import session
    from hivemind.agent.session import ChatManager
    from hivemind.server import terms, terms_api

    monkeypatch.setattr(terms, "free_background_chat", lambda argv, root, config_dir="": None)
    monkeypatch.setattr(terms_api, "_provision", lambda root: None)
    monkeypatch.setattr(session, "EVENT_WAIT_S", 0)
    monkeypatch.setattr(session, "_job_assign", lambda pid: None)
    monkeypatch.setattr(session, "pid_alive", lambda pid: False)
    monkeypatch.setattr(session.shells, "kill", lambda procs: [])
    fake_sdk.use("basic")

    async def allow(tool, tin, ctx):
        from claude_agent_sdk import PermissionResultAllow

        if tool == "AskUserQuestion":
            return PermissionResultAllow(updated_input={**tin, "answers": {q["question"]: q["options"][0]["label"] for q in tin["questions"]}})
        return PermissionResultAllow()

    manager = ChatManager(client_factory=fake_sdk, can_use_tool=allow)
    chat = manager.get_or_create("guardrails", ws)
    await chat.send(prompts(load("basic"))[0])
    for _ in range(300):
        if any(i.startswith("turn:") for i in chat.order):
            break
        await asyncio.sleep(0.02)
    assert any(i.startswith("turn:") for i in chat.order)
    await manager.close_all()


def test_no_non_localhost_sockets_during_core_flows(ws, fake_sdk, monkeypatch):
    real = socket.socket.connect
    outside: list[str] = []

    def guarded(self, address):
        host = address[0] if isinstance(address, tuple) else address
        if host not in ("127.0.0.1", "localhost", "::1"):
            outside.append(str(host))
            raise AssertionError(f"non-localhost connection to {host}")
        return real(self, address)

    monkeypatch.setattr(socket.socket, "connect", guarded)
    from hivemind.memory import ClaudeMemClient, MemoryIndex
    from hivemind.paths import WorkspacePaths

    with MemoryIndex(WorkspacePaths(ws)) as idx:
        idx.reindex()
    ClaudeMemClient(timeout=0.2).health()
    asyncio.run(_fake_chat_turn(ws, fake_sdk, monkeypatch))
    assert outside == []


def test_git_write_commands_limited():
    text = (SRC / "gitops.py").read_text(encoding="utf-8")
    writes = re.findall(r'run\(root, "(merge|push|reset|rebase|checkout|commit|branch)"', text)
    assert set(writes) <= {"merge"}
    assert '"push"' not in text


def test_ghclient_only_used_by_the_ui():
    for p in source_files():
        if p.name == "ghclient.py":
            continue
        text = p.read_text(encoding="utf-8")
        if "ghclient" in text:
            assert "tui" in p.parts or "server" in p.parts, p


def test_gitclient_only_used_by_the_ui():
    for p in source_files():
        if p.name == "gitclient.py":
            continue
        text = p.read_text(encoding="utf-8")
        if "gitclient" in text:
            assert "tui" in p.parts or "server" in p.parts, p


def test_hook_exits_zero_on_every_path():
    text = (SRC / "hook.py").read_text(encoding="utf-8")
    assert "sys.exit(0)" in text and "finally:" in text


def _imports(path: Path) -> set[str]:
    import ast

    tree = ast.parse(path.read_text(encoding="utf-8"))
    out: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            out.update(a.name for a in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            out.add(node.module)
            if node.module == "hivemind":
                out.update(f"hivemind.{a.name}" for a in node.names)
    return out


def _module_file(name: str) -> Path | None:
    rel = Path(*name.split(".")[1:])
    for cand in (SRC / rel.with_suffix(".py"), SRC / rel / "__init__.py"):
        if cand.is_file():
            return cand
    return None


def test_hook_modules_import_only_stdlib():
    import sys

    start = ["hivemind.hook", "hivemind.policy", "hivemind.watch", "hivemind.ambient", "hivemind.statusline", "hivemind.resume"]
    seen: set[str] = set()
    todo = [m for m in start if _module_file(m)]
    bad = []
    while todo:
        mod = todo.pop()
        if mod in seen:
            continue
        seen.add(mod)
        path = _module_file(mod)
        if path is None:
            continue
        for name in _imports(path):
            top = name.split(".")[0]
            if top == "hivemind":
                if name != "hivemind" and _module_file(name):
                    todo.append(name)
                continue
            if top != "__future__" and top not in sys.stdlib_module_names:
                bad.append(f"{mod} imports {name}")
    assert "hivemind.watch" in seen
    assert "hivemind.ambient" in seen
    assert "hivemind.statusline" in seen
    assert not bad, bad


def test_plans_module_imports_only_stdlib_paths_and_transcripts():
    import sys

    allowed = {"hivemind.plans", "hivemind.paths", "hivemind.transcripts"}
    seen: set[str] = set()
    todo = ["hivemind.plans"]
    bad = []
    while todo:
        mod = todo.pop()
        if mod in seen:
            continue
        seen.add(mod)
        path = _module_file(mod)
        assert path is not None, mod
        for name in _imports(path):
            top = name.split(".")[0]
            if top == "hivemind":
                if name == "hivemind":
                    continue
                if name not in allowed:
                    bad.append(f"{mod} imports {name}")
                else:
                    todo.append(name)
                continue
            if top in {"socket", "urllib", "http"} or (top != "__future__" and top not in sys.stdlib_module_names):
                bad.append(f"{mod} imports {name}")
    assert "hivemind.transcripts" in seen
    assert not bad, bad


@pytest.mark.parametrize("name", ["watch.py", "filelock.py", "atomicio.py", "securitylog.py", "ambient.py", "statusline.py", "plans.py"])
def test_new_watch_modules_never_say_socket(name):
    p = SRC / name
    assert "socket" not in p.read_text(encoding="utf-8").lower()


def test_ambient_never_runs_programs():
    text = (SRC / "ambient.py").read_text(encoding="utf-8")
    assert "subprocess" not in text and "os.system" not in text and "Popen" not in text


GELATO_MODULES = ("gelato_station.py", "gelato_skills.py", "server/gelato_api.py")


@pytest.mark.parametrize("rel", GELATO_MODULES)
def test_gelato_modules_never_run_programs_or_open_sockets(rel):
    path = SRC / rel
    banned = {"subprocess", "socket", "urllib", "http", "requests", "httpx"}
    assert not {name.split(".")[0] for name in _imports(path)} & banned, rel
    text = path.read_text(encoding="utf-8")
    for word in ("os.system", "Popen", "create_subprocess", "asyncio.subprocess"):
        assert word not in text, (rel, word)


def test_gelato_hosts_and_cli_names_stay_out_of_the_code():
    root = SRC.parent.parent
    desktop = root / "desktop" / "src"
    files = list(source_files())
    if desktop.is_dir():
        files += [p for p in desktop.rglob("*") if p.is_file() and p.suffix in {".ts", ".tsx", ".js", ".css", ".html"}
                  and "test" not in p.relative_to(desktop).parts]
    for p in files:
        text = p.read_text(encoding="utf-8")
        for word in ("gelatoconnect.gelato.com", "auth.gelato.com"):
            assert word not in text, (p, word)
        if "gelato.py" in text:
            assert p == SRC / "policy.py", p
        if "gelato_connect_api" in text:
            assert p in (SRC / "gelato_skills.py", SRC / "policy.py"), p


def test_old_chat_modules_stay_gone():
    for rel in ("chatlog.py", "hunks.py"):
        assert not (SRC / rel).exists(), rel
    banned = ("chatlog", "hivemind import hunks", "wait_decision")
    for p in source_files():
        text = p.read_text(encoding="utf-8")
        for word in banned:
            assert word not in text, (p, word)
