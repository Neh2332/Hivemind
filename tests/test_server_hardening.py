from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from hivemind.policy import Approve, Policy
from hivemind.registry import find_entry
from hivemind.server import run
from hivemind.server.app import create_app

TOKEN = "t" * 40


def verdict(ws, command: str, agent: str = "dev") -> str:
    data = {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": str(ws), "agent_type": agent}
    res = Policy(ws).check(data)
    return "allow" if res is None else "approve" if isinstance(res, Approve) else "deny"


@pytest.mark.parametrize("cmd", [
    "uv run hm serve --token-stdin",
    "cmd /c hm serve --dev",
    "echo x; hm init",
    "python -m hivemind serve --dev",
    "uvx --from . hm desktop",
    "\"C:/Users/me/.local/bin/hm.exe\" serve",
    "python -c \"from hivemind.server.run import serve; serve(dev=True)\"",
])
def test_agents_cannot_start_the_server_or_other_hm_commands(ws, cmd):
    assert verdict(ws, cmd) == "deny"
    assert verdict(ws, cmd, agent="manager") == "deny"


@pytest.mark.parametrize("cmd", ["uv run hm task list", "hm mem search login", "cat hm notes.txt", "ls hm"])
def test_allowed_hm_uses_still_work(ws, cmd):
    assert verdict(ws, cmd) == "allow"


@pytest.mark.parametrize("marker", ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "HIVEMIND_DESKTOP"])
def test_serve_refuses_inside_agent_terminals(monkeypatch, marker):
    monkeypatch.setenv(marker, "1")
    assert run.serve(dev=True) == 3


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


def test_branch_names_cannot_be_options(client, ws):
    slug = find_entry(ws).slug
    assert client.post(f"/api/ws/{slug}/git/branch", json={"name": "-D", "start": "main", "switch": False}).status_code == 422
    assert client.post(f"/api/ws/{slug}/git/branch", json={"name": "x", "start": "--discard-changes"}).status_code == 422
    assert client.post(f"/api/ws/{slug}/git/branch", json={"name": "ok-branch", "start": "main", "switch": False}).json()["ok"]


@pytest.mark.parametrize("name", ["CON", "nul.txt", "src/AUX", "CONIN$", "README.md:stream", "com1"])
def test_device_and_stream_names_are_refused(client, ws, name):
    slug = find_entry(ws).slug
    assert client.get(f"/api/ws/{slug}/files/read", params={"path": name}).status_code == 422


def test_reading_a_folder_is_refused(client, ws):
    slug = find_entry(ws).slug
    (ws / "folder").mkdir()
    assert client.get(f"/api/ws/{slug}/files/read", params={"path": "folder"}).status_code == 404
