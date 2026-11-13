from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from hivemind.init import SettingsUnreadable, init_workspace, set_manager_model
from hivemind.paths import WorkspacePaths
from hivemind.registry import find_entry
from hivemind.server.app import create_app
from hivemind.store.files import load_team

TOKEN = "t" * 40
BAD = b'{"hooks": {},}'


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


def bad_settings(folder):
    path = folder / ".claude" / "settings.local.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(BAD)
    return path


def test_init_refuses_settings_with_a_trailing_comma(tmp_path):
    folder = tmp_path / "proj"
    path = bad_settings(folder)
    with pytest.raises(SettingsUnreadable, match="not valid JSON"):
        init_workspace(folder)
    assert path.read_bytes() == BAD
    assert not (folder / ".hivemind").exists()


def test_settings_must_be_an_object(tmp_path):
    folder = tmp_path / "proj"
    path = folder / ".claude" / "settings.local.json"
    path.parent.mkdir(parents=True)
    path.write_text("[1, 2]", encoding="utf-8")
    with pytest.raises(SettingsUnreadable, match="JSON object"):
        init_workspace(folder)
    assert path.read_text(encoding="utf-8") == "[1, 2]"


def test_set_manager_model_refuses_bad_settings(ws):
    before = load_team(WorkspacePaths(ws)).manager.model
    path = bad_settings(ws)
    with pytest.raises(SettingsUnreadable):
        set_manager_model(ws, "sonnet" if before != "sonnet" else "opus")
    assert load_team(WorkspacePaths(ws)).manager.model == before
    assert path.read_bytes() == BAD


def test_server_maps_bad_settings_to_409(client, tmp_path, ws):
    folder = tmp_path / "newproj"
    bad_settings(folder)
    r = client.post("/api/workspaces", json={"name": "newproj", "folder": str(folder)})
    assert r.status_code == 409
    assert "not valid JSON" in r.json()["detail"]
    bad_settings(ws)
    slug = find_entry(ws).slug
    r = client.post(f"/api/ws/{slug}/manager/model", json={"model": "sonnet"})
    assert r.status_code == 409
    assert (ws / ".claude" / "settings.local.json").read_bytes() == BAD


def test_cli_init_reports_and_exits_2(tmp_path, monkeypatch, capsys):
    from hivemind.cli import main

    folder = tmp_path / "proj"
    path = bad_settings(folder)
    monkeypatch.chdir(folder)
    with pytest.raises(SystemExit) as exc:
        main(["init"])
    assert exc.value.code == 2
    assert "not valid JSON" in capsys.readouterr().err
    assert path.read_bytes() == BAD


def test_bom_and_empty_files_are_accepted(tmp_path):
    bom = tmp_path / "bom"
    path = bom / ".claude" / "settings.local.json"
    path.parent.mkdir(parents=True)
    path.write_bytes(b"\xef\xbb\xbf" + json.dumps({"env": {"X": "1"}}).encode("utf-8"))
    init_workspace(bom)
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    assert data["env"]["X"] == "1" and "hooks" in data
    empty = tmp_path / "empty"
    path = empty / ".claude" / "settings.local.json"
    path.parent.mkdir(parents=True)
    path.write_text("  \n", encoding="utf-8")
    init_workspace(empty)
    assert "hooks" in json.loads(path.read_text(encoding="utf-8"))


def test_restore_with_bad_settings_finishes_and_explains(ws):
    from hivemind import wsops

    report = wsops.delete_workspace(ws, whole_folder=False)
    assert not (ws / ".hivemind").exists()
    path = bad_settings(ws)
    with pytest.raises(wsops.WorkspaceError, match="doesn't parse"):
        wsops.restore(report.trash)
    assert (ws / ".hivemind" / "team.yaml").exists()
    assert not report.trash.exists()
    assert path.read_bytes() == BAD
