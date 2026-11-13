from __future__ import annotations

import os
import time

import pytest
from fastapi.testclient import TestClient

from hivemind import approvals
from hivemind.registry import find_entry
from hivemind.server.app import create_app

TOKEN = "t" * 40


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


def test_old_pending_entries_are_dropped(ws):
    hm = ws / ".hivemind"
    old = approvals.request(hm, {"tool": "Bash", "detail": "git push"})
    fresh = approvals.request(hm, {"tool": "Bash", "detail": "git fetch"})
    path = approvals.queue_dir(hm) / "pending" / f"{old}.json"
    stamp = time.time() - approvals.WAIT_SECONDS - 120
    os.utime(path, (stamp, stamp))
    assert [p["id"] for p in approvals.pending(hm)] == [fresh]
    assert not path.exists()


def test_decided_entries_are_not_listed(client, ws):
    hm = ws / ".hivemind"
    rid = approvals.request(hm, {"tool": "Bash", "detail": "git push"})
    slug = find_entry(ws).slug
    assert client.post(f"/api/ws/{slug}/approvals/{rid}", json={"decision": "approve"}).status_code == 200
    assert (approvals.queue_dir(hm) / "pending" / f"{rid}.json").exists()
    assert approvals.pending(hm) == []
    assert client.post(f"/api/ws/{slug}/approvals/{rid}", json={"decision": "reject"}).status_code == 404
