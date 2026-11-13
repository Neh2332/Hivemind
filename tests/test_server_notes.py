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


def test_notes_create_edit_list_delete(client, ws):
    slug = find_entry(ws).slug
    base = f"/api/ws/{slug}/notes"
    assert client.get(base).json() == []
    made = client.post(base, json={"title": "Login ideas", "body": "Use magic links"}).json()
    assert made["id"] == "login-ideas" and made["title"] == "Login ideas"
    assert (ws / ".hivemind" / "notes" / "login-ideas.md").read_text(encoding="utf-8").startswith("# Login ideas\n\nUse magic links")
    again = client.post(base, json={"title": "Login ideas"}).json()
    assert again["id"] != "login-ideas" and again["id"].startswith("login-ideas-")
    saved = client.put(f"{base}/login-ideas", json={"title": "Login plan", "body": "1. magic links\n2. passkeys"}).json()
    assert saved["title"] == "Login plan"
    note = client.get(f"{base}/login-ideas").json()
    assert note["body"] == "1. magic links\n2. passkeys" and note["title"] == "Login plan"
    rows = client.get(base).json()
    assert {r["id"] for r in rows} == {"login-ideas", again["id"]}
    assert client.delete(f"{base}/login-ideas").json()["ok"]
    assert client.get(f"{base}/login-ideas").status_code == 404
    assert list((ws / ".hivemind" / "notes" / ".trash").glob("*login-ideas.md"))


def test_quick_capture_appends_to_inbox(client, ws):
    slug = find_entry(ws).slug
    base = f"/api/ws/{slug}/notes"
    assert client.post(f"{base}/capture", json={"text": "check the cache TTL"}).json()["id"] == "inbox"
    client.post(f"{base}/capture", json={"text": "second thought\nwith detail"})
    body = client.get(f"{base}/inbox").json()["body"]
    assert "check the cache TTL" in body and "second thought" in body and "  with detail" in body
    assert body.index("check the cache") < body.index("second thought")


@pytest.mark.parametrize("bad", ["..%2Fteam", "..", "Inbox", "a b", "x.md", "-x"])
def test_note_ids_are_validated(client, ws, bad):
    slug = find_entry(ws).slug
    assert client.get(f"/api/ws/{slug}/notes/{bad}").status_code in (404, 422)
    assert client.put(f"/api/ws/{slug}/notes/{bad}", json={"title": "x", "body": "y"}).status_code in (404, 422)
    assert not (ws / ".hivemind" / "team.md").exists()
