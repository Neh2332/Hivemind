from __future__ import annotations

import re
import socket
from pathlib import Path

import pytest

SRC = Path(__file__).parent.parent / "src" / "hivemind"


def source_files():
    return [p for p in SRC.rglob("*.py")]


def test_never_invokes_claude_non_interactively_or_sdk():
    pattern = re.compile(r"claude_agent_sdk|claude_code_sdk|import anthropic|from anthropic|api\.anthropic\.com|ANTHROPIC_API_KEY")
    for p in source_files():
        text = p.read_text(encoding="utf-8")
        assert not pattern.search(text), p
        for m in re.finditer(r'\[\s*"claude"[^\]]*\]', text):
            assert '"-p"' not in m.group(0) and '"--print"' not in m.group(0), p


def test_only_localhost_network_code():
    for p in source_files():
        text = p.read_text(encoding="utf-8")
        if "urllib.request" in text or "http.client" in text or "socket" in text.replace("socket)", ""):
            assert p.name in {"memory.py", "policy.py", "scan.py"} or p.parent.name == "server", p
    from hivemind.memory import ClaudeMemClient

    with pytest.raises(ValueError):
        ClaudeMemClient(base="http://example.com")._get("/api/health")


def test_no_non_localhost_sockets_during_core_flows(ws, monkeypatch):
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


def test_chat_removed_modules_are_gone():
    for rel in ("chatlog.py", "slash.py", "hunks.py", "server/chat_api.py"):
        assert not (SRC / rel).exists(), rel
    banned = ("chatlog", "chat_api", "hivemind import slash", "hivemind import hunks", "find_files", "wait_decision")
    for p in source_files():
        text = p.read_text(encoding="utf-8")
        for word in banned:
            assert word not in text, (p, word)
