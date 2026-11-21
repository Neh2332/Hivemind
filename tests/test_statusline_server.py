from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from hivemind import launch, statusline
from hivemind.registry import find_entry
from hivemind.server import terms
from hivemind.server.app import create_app
from hivemind.server.hub import keep, topics_for

TOKEN = "t" * 40
TERM = "abcdef012345"
FIXTURES = Path(__file__).parent / "fixtures"
BASE = {"statusLine": {"type": "command", "command": "hivemind-hook statusline"}}


@pytest.fixture
def fake_claude(monkeypatch):
    monkeypatch.setattr(launch, "claude_args", lambda root, resume=True, session_id=None: ["claude", *(["--resume", session_id] if session_id else [])])


@pytest.fixture
def client():
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c
        app.state.terms.close_all()


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def settings_json(argv: list[str]) -> dict:
    assert argv.count("--settings") == 1
    return json.loads(argv[argv.index("--settings") + 1])


def write_local(ws: Path, body) -> None:
    path = ws / ".claude" / "settings.local.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(body, bytes):
        path.write_bytes(body)
    else:
        path.write_text(json.dumps(body), encoding="utf-8")


def usage_file(ws: Path, term: str = TERM) -> Path:
    path = ws / ".hivemind" / "usage" / f"{term}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def payload(root: Path) -> dict:
    data = json.loads((FIXTURES / "statusline_full.json").read_text(encoding="utf-8"))
    data["cwd"] = str(root)
    data["workspace"]["project_dir"] = str(root)
    return data


def test_manager_argv_has_settings(fake_claude, ws):
    argv = terms.manager_argv(ws)
    assert settings_json(argv) == BASE
    assert argv[argv.index("--settings") + 1] == '{"statusLine":{"type":"command","command":"hivemind-hook statusline"}}'
    rc = terms.manager_argv(ws, remote_control="Align")
    assert rc[-2:] == ["--remote-control", "Align"] and rc.index("--settings") < rc.index("--remote-control")
    resumed = terms.manager_argv(ws, session_id="abc12345-0000")
    assert resumed[1:3] == ["--resume", "abc12345-0000"] and settings_json(resumed) == BASE


def test_manager_argv_copies_user_padding(fake_claude, ws):
    write_local(ws, {"statusLine": {"type": "command", "command": "echo MINE", "padding": 2, "refreshInterval": 5}})
    assert settings_json(terms.manager_argv(ws)) == {"statusLine": {**BASE["statusLine"], "padding": 2}}


def test_manager_argv_with_broken_local_settings(fake_claude, ws):
    write_local(ws, b'{"statusLine":{},}')
    assert settings_json(terms.manager_argv(ws)) == BASE


def test_manager_argv_takes_the_status_line_padding_from_the_given_home(fake_claude, ws, tmp_path):
    home = tmp_path / "account-home"
    home.mkdir()
    (home / "settings.json").write_text(json.dumps({"statusLine": {"type": "command", "command": "x", "padding": 5}}), encoding="utf-8")
    assert settings_json(terms.manager_argv(ws, home=home))["statusLine"]["padding"] == 5
    assert settings_json(terms.manager_argv(ws)) == BASE


def spawned_env(monkeypatch, ws, kind: str) -> dict:
    seen: dict = {}

    def fake_spawn(argv, cwd=None, env=None, dimensions=None):
        seen.update(env)
        raise RuntimeError("no pty in this test")

    if terms.IS_WINDOWS:
        winpty = pytest.importorskip("winpty")
        monkeypatch.setattr(winpty.PtyProcess, "spawn", fake_spawn)
    else:
        ptyprocess = pytest.importorskip("ptyprocess")
        monkeypatch.setattr(ptyprocess.PtyProcessUnicode, "spawn", fake_spawn)
    session = terms.TermSession("demo", ws, kind, kind, [sys.executable, "-c", "pass"])
    session.start()
    assert session.exited and "no pty in this test" in session.error
    return {"id": session.id, "env": seen}


def test_manager_env_gets_term_id(monkeypatch, ws):
    got = spawned_env(monkeypatch, ws, "manager")
    assert got["env"]["HIVEMIND_TERM_ID"] == got["id"] and statusline.TERM_RE.match(got["id"])


def test_shell_env_never_gets_term_id(monkeypatch, ws):
    assert "HIVEMIND_TERM_ID" not in spawned_env(monkeypatch, ws, "shell")["env"]
    monkeypatch.setenv("HIVEMIND_TERM_ID", "ffffffffffff")
    assert "HIVEMIND_TERM_ID" not in spawned_env(monkeypatch, ws, "shell")["env"]
    assert "HIVEMIND_TERM_ID" not in terms.child_env()


@pytest.mark.parametrize("params", [{}, {"term": ""}, {"term": "../x"}, {"term": "ABCDEF012345"}, {"term": "abcdef0123456"},
                                    {"term": "abcdef012345\n"}])
def test_route_rejects_bad_term(client, slug, params):
    r = client.get(f"/api/ws/{slug}/statusline", params=params)
    assert r.status_code == 422 and r.json()["detail"] == "That isn't a terminal id."


def test_route_missing_file_is_null(client, slug):
    r = client.get(f"/api/ws/{slug}/statusline", params={"term": TERM})
    assert r.status_code == 200 and r.json() == {"usage": None}


def test_route_returns_trimmed_usage(client, ws, slug):
    usage = statusline.trim(payload(ws), TERM, 1763025731.52)
    usage_file(ws).write_text(json.dumps({**usage, "transcript_path": "/secret/t.jsonl", "cwd": str(ws)}), encoding="utf-8")
    body = client.get(f"/api/ws/{slug}/statusline", params={"term": TERM}).json()
    assert body == {"usage": usage}
    assert "transcript_path" not in body["usage"] and "cwd" not in body["usage"]


@pytest.mark.parametrize("raw", [b"{not json", b"[]", b"", json.dumps({"v": 1, "term": "../x", "received_at": 1.0}).encode(),
                                 json.dumps({"v": 1, "term": TERM, "received_at": "now"}).encode(), b"\xff\xfe"])
def test_route_corrupt_file_is_null(client, ws, slug, raw):
    usage_file(ws).write_bytes(raw)
    r = client.get(f"/api/ws/{slug}/statusline", params={"term": TERM})
    assert r.status_code == 200 and r.json() == {"usage": None}


def test_route_needs_workspace_and_token(client, slug):
    assert client.get("/api/ws/no-such-ws/statusline", params={"term": TERM}).status_code == 404
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        assert c.get(f"/api/ws/{slug}/statusline", params={"term": TERM}).status_code == 401


def test_hub_topic(ws):
    path = ws / ".hivemind" / "usage" / f"{TERM}.json"
    assert topics_for({str(path)}) == {"statusline"}
    assert topics_for({str(path).replace("/", "\\")}) == {"statusline"}
    assert topics_for({str(path).replace("\\", "/")}) == {"statusline"}
    today = str(ws / ".hivemind" / "usage-today.json")
    assert not keep(today) and "statusline" not in topics_for({today})
    assert not keep(str(ws / ".hivemind" / "usage" / f".{TERM}.json.x1.tmp"))
    assert keep(str(path))


def test_hook_to_route_end_to_end(client, ws, slug):
    proc = subprocess.run([sys.executable, "-m", "hivemind.hook", "statusline"], input=json.dumps(payload(ws)).encode("utf-8"),
                          capture_output=True, cwd=str(ws), env={**os.environ, "HIVEMIND_TERM_ID": TERM}, timeout=60)
    assert proc.returncode == 0 and proc.stdout == b"Opus | ctx 8% | 5h 24% | 7d 41%\n"
    usage = client.get(f"/api/ws/{slug}/statusline", params={"term": TERM}).json()["usage"]
    expected = statusline.trim(payload(ws), TERM, usage["received_at"])
    assert usage == expected and usage["rate_limits"]["five_hour"] == {"used_percentage": 23.5, "resets_at": 1738425600}
