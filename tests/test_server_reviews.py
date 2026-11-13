from __future__ import annotations

import json
import time

import pytest
from conftest import git
from fastapi.testclient import TestClient

from hivemind import actions, reviews
from hivemind.actions import BUSY
from hivemind.filelock import workspace_lock_path
from hivemind.paths import WorkspacePaths
from hivemind.registry import find_entry
from hivemind.server.app import create_app
from hivemind.store.files import load_task

TOKEN = "t" * 40
LINE = {"path": "src/app.py", "line": 2, "side": "new", "line_text": "new"}


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def make_task(ws, title="Fix it", **fields):
    t = actions.create_task(ws, title, kind="quick")
    if fields:
        with actions._task_edit(ws, t.id) as task:
            for k, v in fields.items():
                setattr(task, k, v)
    return load_task(WorkspacePaths(ws), t.id)


def base(slug, tid) -> str:
    return f"/api/ws/{slug}/tasks/{tid}"


def status(ws, tid) -> str:
    return load_task(WorkspacePaths(ws), tid).status


def test_get_with_no_file(client, ws, slug):
    t = make_task(ws)
    got = client.get(f"{base(slug, t.id)}/comments").json()
    assert got == {"task": t.id, "comments": [], "reviews": [], "pending": 0, "open": 0, "resolved": 0}


def test_post_general_line_and_plan_comments(client, ws, slug):
    t = make_task(ws)
    url = f"{base(slug, t.id)}/comments"
    general = client.post(url, json={"body": "Add a test"}).json()
    assert general["ok"] and general["comment"]["id"] == "c1" and general["comment"]["author"] == "user"
    assert general["notify"] == (f"New review comment on Hivemind task #{t.id} (Fix it): [c1] general: Add a test. "
                                 f"Address it, then reply with hm task reply {t.id} c1 \"<what you did>\" and resolve it with "
                                 f"hm task resolve {t.id} c1.")
    line = client.post(url, json={"body": "Crash", **LINE}).json()
    assert line["comment"]["path"] == "src/app.py" and line["comment"]["side"] == "new" and line["comment"]["line"] == 2
    assert "[c2] src/app.py:2: Crash" in line["notify"]
    old = client.post(url, json={"body": "Why gone?", **LINE, "side": "old"}).json()
    assert "src/app.py:2 (removed line)" in old["notify"]
    plan = client.post(url, json={"body": "Split step 2", "target": "plan"}).json()
    assert plan["comment"]["target"] == "plan" and "[c4] plan: Split step 2" in plan["notify"]
    pending = client.post(url, json={"body": "Later", "pending": True}).json()
    assert pending["comment"]["state"] == "pending" and pending["notify"] == ""
    reply = client.post(url, json={"body": "Still?", "in_reply_to": "c2"}).json()
    assert reply["comment"]["in_reply_to"] == "c2" and reply["comment"]["path"] == "src/app.py"
    assert reply["notify"].startswith(f"New reply on Hivemind task #{t.id} (Fix it) in thread [c2] src/app.py:2: Still?.")
    got = client.get(url).json()
    assert [c["id"] for c in got["comments"]] == ["c1", "c2", "c3", "c4", "c5", "c6"]
    assert (got["pending"], got["open"], got["resolved"]) == (1, 4, 0)
    assert all("outdated" in c for c in got["comments"])


def test_shape_errors_are_422(client, ws, slug):
    t = make_task(ws)
    url = f"{base(slug, t.id)}/comments"
    for body in ({"body": ""}, {"body": "x" * 20_001}, {"body": "x", **LINE, "side": "middle"},
                 {"body": "x", "in_reply_to": "r1"}, {"body": "x", "in_reply_to": "c0"}, {"body": "x", **LINE, "path": "../x"},
                 {"body": "x", **LINE, "line": 0}, {"body": "x", "target": "docs"}):
        assert client.post(url, json=body).status_code == 422, body
    assert client.post(f"{base(slug, t.id)}/comments/x1/resolve", json={"resolved": True}).status_code == 422
    assert client.delete(f"{base(slug, t.id)}/comments/c01").status_code == 422
    assert client.post(f"{base(slug, t.id)}/review", json={"event": "merge"}).status_code == 422
    assert not reviews.path_for(ws, t).exists()


def test_rule_errors_are_409(client, ws, slug):
    t = make_task(ws)
    url = f"{base(slug, t.id)}/comments"
    r = client.post(url, json={"body": "x", "target": "plan", **LINE})
    assert r.status_code == 409 and r.json()["detail"] == "Plan comments are general; they can't point at a line."
    r = client.post(url, json={"body": "x", "path": "src/app.py"})
    assert r.status_code == 409 and r.json()["detail"] == "A line comment needs a path, a line and a side (old or new)."
    r = client.post(url, json={"body": "   "})
    assert r.status_code == 409 and r.json()["detail"] == "The comment is empty."
    client.post(url, json={"body": "Later", "pending": True})
    r = client.post(url, json={"body": "x", "in_reply_to": "c1"})
    assert r.status_code == 409 and r.json()["detail"] == "c1 is still pending. Submit the review first."
    r = client.post(url, json={"body": "x", "in_reply_to": "c9"})
    assert r.status_code == 409 and r.json()["detail"] == f"No comment c9 on task {t.id}."


def test_resolve_unresolve_and_delete(client, ws, slug):
    t = make_task(ws)
    url = f"{base(slug, t.id)}/comments"
    client.post(url, json={"body": "Posted"})
    client.post(url, json={"body": "Pending", "pending": True})
    r = client.post(f"{url}/c1/resolve", json={"resolved": True}).json()
    assert r == {"ok": True, "message": "Resolved c1."}
    c1 = client.get(url).json()["comments"][0]
    assert c1["state"] == "resolved" and c1["resolved_by"] == "user"
    assert client.post(f"{url}/c1/resolve", json={"resolved": False}).json()["message"] == "Reopened c1."
    c1 = client.get(url).json()["comments"][0]
    assert c1["state"] == "posted" and c1["resolved_by"] == ""
    assert client.post(f"{url}/c1/resolve", json={}).status_code == 422
    assert client.post(f"{url}/c2/resolve", json={"resolved": True}).status_code == 409
    r = client.delete(f"{url}/c1")
    assert r.status_code == 409 and r.json()["detail"] == "Only your pending comments can be deleted."
    assert client.delete(f"{url}/c2").json() == {"ok": True, "message": "Deleted c2."}
    assert [c["id"] for c in client.get(url).json()["comments"]] == ["c1"]


def test_review_comment_keeps_the_status(client, ws, slug):
    t = make_task(ws, status="in_progress")
    url = base(slug, t.id)
    r = client.post(f"{url}/review", json={"event": "comment"})
    assert r.status_code == 409 and r.json()["detail"] == "Write a comment or a summary first."
    client.post(f"{url}/comments", json={"body": "Nit", "pending": True})
    r = client.post(f"{url}/review", json={"event": "comment", "body": "Small things."}).json()
    assert r["ok"] and r["message"] == "Review posted with 1 comment."
    assert r["notify"].startswith(f"Review on Hivemind task #{t.id} (Fix it): comments only, the status is unchanged.")
    assert "Summary: Small things." in r["notify"] and "[c1] general: Nit" in r["notify"]
    assert status(ws, t.id) == "in_progress"
    got = client.get(f"{url}/comments").json()
    assert got["pending"] == 0 and got["reviews"][0]["event"] == "comment" and got["reviews"][0]["comments"] == ["c1"]


def test_review_request_changes_on_code_and_plan(client, ws, slug):
    t = make_task(ws, status="in_review", review="PASS", branch="")
    client.post(f"{base(slug, t.id)}/comments", json={"body": "Crash", "pending": True, **LINE})
    r = client.post(f"{base(slug, t.id)}/review", json={"event": "request_changes", "body": "Fix it."}).json()
    assert "changes requested, the task is now changes_requested" in r["notify"]
    assert status(ws, t.id) == "changes_requested"
    p = make_task(ws, "Plan it", status="plan_review")
    r = client.post(f"{base(slug, p.id)}/review", json={"event": "request_changes", "body": "Split it.", "target": "plan"}).json()
    assert "changes requested on the plan, the task is back in planning" in r["notify"]
    assert status(ws, p.id) == "planning"


def test_review_approve(client, ws, slug):
    t = make_task(ws, status="needs_approval", review="PASS", branch="")
    client.post(f"{base(slug, t.id)}/comments", json={"body": "Ship it", "pending": True})
    r = client.post(f"{base(slug, t.id)}/review", json={"event": "approve", "body": "Nice"}).json()
    assert r["ok"] and r["notify"] == ""
    assert status(ws, t.id) == "done"
    got = client.get(f"{base(slug, t.id)}/comments").json()
    assert got["comments"][0]["state"] == "posted" and got["reviews"][0]["event"] == "approve"


def test_review_approve_without_pass_is_409_and_keeps_pending(client, ws, slug):
    t = make_task(ws, status="in_review", review="FAIL", branch="")
    client.post(f"{base(slug, t.id)}/comments", json={"body": "Hmm", "pending": True})
    r = client.post(f"{base(slug, t.id)}/review", json={"event": "approve", "override": False})
    assert r.status_code == 409
    assert status(ws, t.id) == "in_review"
    assert client.get(f"{base(slug, t.id)}/comments").json()["pending"] == 1


def test_review_failure_after_the_status_change_is_ok_with_detail(client, ws, slug, monkeypatch):
    t = make_task(ws, status="in_review", review="PASS", branch="")
    client.post(f"{base(slug, t.id)}/comments", json={"body": "Crash", "pending": True})

    def boom(*a, **kw):
        raise reviews.ReviewError("disk full")

    monkeypatch.setattr(reviews, "submit", boom)
    r = client.post(f"{base(slug, t.id)}/review", json={"event": "request_changes", "body": "Fix it."})
    assert r.status_code == 200
    got = r.json()
    assert got["ok"] and got["detail"] == ("The task is now changes_requested, but the comments are still pending: disk full "
                                           "Finish review again to post them.")
    assert "changes requested, the task is now changes_requested" in got["notify"]
    assert status(ws, t.id) == "changes_requested"


def test_review_posts_only_the_target_comments(client, ws, slug):
    t = make_task(ws, status="plan_review")
    url = base(slug, t.id)
    client.post(f"{url}/comments", json={"body": "Code nit", "pending": True})
    client.post(f"{url}/comments", json={"body": "Split step 2", "pending": True, "target": "plan"})
    r = client.post(f"{url}/review", json={"event": "comment", "target": "plan"}).json()
    assert "detail" not in r and "Split step 2" in r["notify"] and "Code nit" not in r["notify"]
    got = client.get(f"{url}/comments").json()
    assert got["pending"] == 1 and got["reviews"][0]["comments"] == ["c2"]
    r = client.post(f"{url}/review", json={"event": "comment", "target": "plan"})
    assert r.status_code == 409 and r.json()["detail"] == "Write a comment or a summary first."


def test_lone_surrogates_are_saved_not_500(client, ws, slug):
    t = make_task(ws)
    raw = json.dumps({"body": "hi \udc00", **LINE, "line_text": "\ud83d" + "x" * 1_999})
    r = client.post(f"{base(slug, t.id)}/comments", content=raw, headers={"Content-Type": "application/json"})
    assert r.status_code == 200
    c = r.json()["comment"]
    assert c["body"] == "hi ?" and c["line_text"] == "?" + "x" * 1_999


def test_get_marks_a_comment_outdated(client, ws, slug):
    (ws / "a.py").write_text("l1\nl2\n", encoding="utf-8")
    git(ws, "add", "a.py")
    git(ws, "commit", "-q", "-m", "a")
    t = make_task(ws, branch="")
    (ws / "a.py").write_text("l1\nX\n", encoding="utf-8")
    url = f"{base(slug, t.id)}/comments"
    client.post(url, json={"body": "why", "path": "a.py", "line": 2, "side": "new", "line_text": "X"})
    assert client.get(url).json()["comments"][0]["outdated"] is False
    (ws / "a.py").write_text("l1\nY\n", encoding="utf-8")
    assert client.get(url).json()["comments"][0]["outdated"] is True
    diff = client.get(f"/api/ws/{slug}/tasks/{t.id}/diff/file", params={"path": "a.py"}).json()["diff"]
    assert "+Y" in diff


def test_unknown_task(client, slug):
    assert client.get(f"{base(slug, 99)}/comments").status_code == 404
    r = client.post(f"{base(slug, 99)}/comments", json={"body": "x"})
    assert r.status_code == 409 and r.json()["detail"] == "No task 99."
    assert client.post(f"{base(slug, 99)}/review", json={"event": "comment", "body": "x"}).status_code == 409


def test_busy_reviews_lock_is_409(client, ws, slug):
    t = make_task(ws)
    lock = workspace_lock_path(ws, "reviews")
    lock.parent.mkdir(parents=True, exist_ok=True)
    lock.write_bytes(b"someone else")
    start = time.monotonic()
    r = client.post(f"{base(slug, t.id)}/comments", json={"body": "x"})
    assert r.status_code == 409 and r.json()["detail"] == BUSY
    assert time.monotonic() - start < 4.5
    assert not reviews.path_for(ws, t).exists()


def test_routes_need_the_token(ws, slug):
    t = make_task(ws)
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        assert c.get(f"{base(slug, t.id)}/comments").status_code == 401
        assert c.post(f"{base(slug, t.id)}/comments", json={"body": "x"}).status_code == 401
        assert c.post(f"{base(slug, t.id)}/review", json={"event": "comment", "body": "x"}).status_code == 401
        assert c.delete(f"{base(slug, t.id)}/comments/c1").status_code == 401
    assert not reviews.path_for(ws, t).exists()
