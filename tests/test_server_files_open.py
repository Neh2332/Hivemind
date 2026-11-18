from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from hivemind.registry import find_entry
from hivemind.server.app import create_app

TOKEN = "t" * 40


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def url(slug: str) -> str:
    return f"/api/ws/{slug}/files/open-editor"


def test_open_editor_calls_open_path_with_root(client, ws, slug, monkeypatch):
    (ws / "a.py").write_text("x = 1\n", encoding="utf-8")
    calls = []

    def fake(target, line=None, root=None, pref=None):
        calls.append((target, root))
        return "Zed"

    monkeypatch.setattr("hivemind.editor.open_path", fake)
    r = client.post(url(slug), params={"path": "a.py"})
    assert r.status_code == 200
    assert r.json() == {"ok": True, "message": "Opened in Zed."}
    assert calls == [((ws / "a.py").resolve(), ws)]


def test_open_editor_refuses_paths_outside_the_workspace(client, ws, slug, monkeypatch):
    calls = []
    monkeypatch.setattr("hivemind.editor.open_path", lambda *a, **k: calls.append(a) or "Zed")
    assert client.post(url(slug), params={"path": "../x.txt"}).status_code == 422
    assert client.post(url(slug), params={"path": "C:/Windows/win.ini"}).status_code == 422
    assert calls == []


def test_open_editor_missing_file_and_folder_are_404(client, ws, slug, monkeypatch):
    (ws / "sub").mkdir()
    calls = []
    monkeypatch.setattr("hivemind.editor.open_path", lambda *a, **k: calls.append(a) or "Zed")
    assert client.post(url(slug), params={"path": "nope.txt"}).status_code == 404
    assert client.post(url(slug), params={"path": "sub"}).status_code == 404
    assert calls == []


def test_open_editor_failure_is_409(client, ws, slug, monkeypatch):
    (ws / "a.py").write_text("x\n", encoding="utf-8")

    def boom(*a, **k):
        raise OSError("no editor")

    monkeypatch.setattr("hivemind.editor.open_path", boom)
    r = client.post(url(slug), params={"path": "a.py"})
    assert r.status_code == 409 and "no editor" in r.text
