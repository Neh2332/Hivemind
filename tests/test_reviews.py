from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
from conftest import git

from hivemind import actions, gitops, reviews
from hivemind.actions import BUSY, ActionError
from hivemind.paths import WorkspacePaths
from hivemind.store.files import load_task

FIELDS = {"id", "author", "ts", "target", "path", "line", "side", "line_text", "body", "state", "in_reply_to", "review",
          "resolved_by"}


def hold_foreign(root: Path) -> Path:
    lock = reviews.lock_path(root)
    lock.parent.mkdir(parents=True, exist_ok=True)
    lock.write_bytes(b"someone else")
    return lock


def make_task(ws: Path, title: str = "Fix it", **fields):
    t = actions.create_task(ws, title, kind="quick")
    if fields:
        with actions._task_edit(ws, t.id) as task:
            for k, v in fields.items():
                setattr(task, k, v)
    return load_task(WorkspacePaths(ws), t.id)


def add(ws, task, body="Note", **kw):
    kw.setdefault("author", "user")
    return reviews.add(ws, task, body=body, **kw)


def line_kw(path="src/app.py", line=2, side="new", line_text="new"):
    return {"path": path, "line": line, "side": side, "line_text": line_text}


def stored(ws, task) -> dict:
    return json.loads(reviews.path_for(ws, task).read_text(encoding="utf-8"))


def test_round_trip_keeps_every_field(ws):
    task = make_task(ws)
    add(ws, task, "General point")
    add(ws, task, "Line point", **line_kw())
    add(ws, task, "Plan point", target="plan")
    data = reviews.load(ws, task)
    assert [c["id"] for c in data["comments"]] == ["c1", "c2", "c3"]
    general, line, plan = data["comments"]
    assert (general["path"], general["line"], general["side"], general["target"]) == ("", None, "", "code")
    assert (line["path"], line["line"], line["side"], line["line_text"]) == ("src/app.py", 2, "new", "new")
    assert plan["target"] == "plan"
    raw = stored(ws, task)
    assert raw["v"] == 1 and raw["task"] == task.id and raw["seq"] == 3 and raw["reviews"] == []
    for c in raw["comments"]:
        assert set(c) == FIELDS
        assert c["state"] == "posted" and c["author"] == "user"
    assert reviews.path_for(ws, task).name == f"{task.stem}.json"


def test_ids_are_never_reused(ws):
    task = make_task(ws)
    assert add(ws, task)["id"] == "c1"
    assert add(ws, task)["id"] == "c2"
    task = load_task(WorkspacePaths(ws), task.id)
    assert add(ws, task)["id"] == "c3"
    pend = add(ws, task, pending=True)
    reviews.delete(ws, task, pend["id"])
    assert add(ws, task)["id"] == "c5"


def test_stale_seq_is_raised_to_the_largest_id(ws):
    task = make_task(ws)
    path = reviews.path_for(ws, task)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"seq": 0, "comments": [{"id": "c9", "author": "user", "body": "old"}]}), encoding="utf-8")
    assert add(ws, task)["id"] == "c10"
    add(ws, task, pending=True)
    review, _ = reviews.submit(ws, task, "comment", "", "code")
    assert review["id"] == "r12"
    assert add(ws, task)["id"] == "c13"


def cases():
    long = "x" * 20_001
    return [
        ({"body": ""}, "The comment is empty."),
        ({"body": "  \n\t "}, "The comment is empty."),
        ({"body": long}, "The comment is longer than 20,000 characters."),
        ({"target": "plan", **line_kw()}, "Plan comments are general; they can't point at a line."),
        ({"path": "src/app.py", "line": 2}, "A line comment needs a path, a line and a side (old or new)."),
        ({"path": "src/app.py", "side": "new"}, "A line comment needs a path, a line and a side (old or new)."),
        ({**line_kw(), "line": 0}, "A line comment needs a path, a line and a side (old or new)."),
        ({**line_kw(), "side": "both"}, "A line comment needs a path, a line and a side (old or new)."),
        (line_kw(path="../x"), "Use a path inside the workspace."),
        (line_kw(path="a\\..\\..\\x"), "Use a path inside the workspace."),
        (line_kw(path="/etc/x"), "Use a path inside the workspace."),
        (line_kw(path="C:/x"), "Use a path inside the workspace."),
        (line_kw(path="a\0b"), "Use a path inside the workspace."),
        (line_kw(path="a" * 1_001), "Use a path inside the workspace."),
        ({"author": "claude", "pending": True}, "Only the user can leave pending review comments."),
        ({"author": "User!"}, "Unknown comment author."),
        ({"target": "both"}, "target must be code or plan."),
        ({"in_reply_to": "c99"}, "No comment c99 on task {id}."),
    ]


@pytest.mark.parametrize("kw,message", cases())
def test_add_validation(ws, kw, message):
    task = make_task(ws)
    kw = {"body": "ok", "author": "user", **kw}
    with pytest.raises(reviews.ReviewError) as exc:
        reviews.add(ws, task, **kw)
    assert str(exc.value) == message.format(id=task.id)
    assert not reviews.path_for(ws, task).exists()


def test_thread_rules(ws):
    task = make_task(ws)
    root = add(ws, task, "Root", **line_kw())
    reply = add(ws, task, "Reply", author="claude", in_reply_to=root["id"])
    pend = add(ws, task, "Later", pending=True)
    with pytest.raises(reviews.ReviewError, match=re.escape(f"{reply['id']} is a reply. Reply to its thread {root['id']}.")):
        add(ws, task, in_reply_to=reply["id"])
    with pytest.raises(reviews.ReviewError, match=re.escape(f"{pend['id']} is still pending. Submit the review first.")):
        add(ws, task, in_reply_to=pend["id"])
    with pytest.raises(reviews.ReviewError, match=re.escape(f"{reply['id']} is a reply. Resolve its thread {root['id']}.")):
        reviews.set_resolved(ws, task, reply["id"], True, "user")
    with pytest.raises(reviews.ReviewError, match=re.escape(f"{pend['id']} is still pending. Submit the review first.")):
        reviews.set_resolved(ws, task, pend["id"], True, "user")
    with pytest.raises(reviews.ReviewError, match="Only your pending comments can be deleted."):
        reviews.delete(ws, task, root["id"])
    with pytest.raises(reviews.ReviewError, match=re.escape(f"No comment c99 on task {task.id}.")):
        reviews.set_resolved(ws, task, "c99", True, "user")


def test_delete_refuses_another_authors_comment(ws):
    task = make_task(ws)
    path = reviews.path_for(ws, task)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"comments": [{"id": "c1", "author": "claude", "body": "x", "state": "pending"}]}), encoding="utf-8")
    with pytest.raises(reviews.ReviewError, match="Only your pending comments can be deleted."):
        reviews.delete(ws, task, "c1")


def test_comment_limit(ws):
    task = make_task(ws)
    path = reviews.path_for(ws, task)
    path.parent.mkdir(parents=True, exist_ok=True)
    many = [{"id": f"c{i}", "author": "user", "body": "x"} for i in range(1, 2_001)]
    path.write_text(json.dumps({"comments": many}), encoding="utf-8")
    with pytest.raises(reviews.ReviewError, match=f"Task {task.id} has 2,000 comments, which is the limit."):
        add(ws, task)


def test_reply_copies_the_root_and_is_always_posted(ws):
    task = make_task(ws)
    root = add(ws, task, "Root", **line_kw(side="old", line=7, line_text="gone"))
    reply = add(ws, task, "Reply", pending=True, in_reply_to=root["id"])
    assert reply["state"] == "posted"
    for k in ("target", "path", "line", "side", "line_text"):
        assert reply[k] == root[k]
    reviews.set_resolved(ws, task, root["id"], True, "claude")
    add(ws, task, "Late reply", author="claude", in_reply_to=root["id"])
    assert reviews.load(ws, task)["comments"][0]["state"] == "resolved"


def test_resolve_and_unresolve(ws):
    task = make_task(ws)
    root = add(ws, task)
    assert reviews.set_resolved(ws, task, root["id"], True, "claude")["resolved_by"] == "claude"
    again = reviews.set_resolved(ws, task, root["id"], True, "claude")
    assert (again["state"], again["resolved_by"]) == ("resolved", "claude")
    back = reviews.set_resolved(ws, task, root["id"], False, "user")
    assert (back["state"], back["resolved_by"]) == ("posted", "")


def test_submit_posts_every_pending_comment(ws):
    task = make_task(ws)
    with pytest.raises(reviews.ReviewError, match="Write a comment or a summary first."):
        reviews.submit(ws, task, "comment", "  ", "code")
    with pytest.raises(reviews.ReviewError, match="Say what should change."):
        reviews.submit(ws, task, "request_changes", "", "code")
    review, posted = reviews.submit(ws, task, "approve", "", "code")
    assert review["comments"] == [] and posted == []
    a = add(ws, task, "code", pending=True, **line_kw())
    b = add(ws, task, "general code", pending=True)
    review, posted = reviews.submit(ws, task, "comment", " Looks ok ", "code")
    assert review["comments"] == [a["id"], b["id"]] and review["body"] == "Looks ok"
    assert [c["id"] for c in posted] == [a["id"], b["id"]]
    for c in reviews.load(ws, task)["comments"]:
        assert (c["state"], c["review"]) == ("posted", review["id"])
    assert [r["event"] for r in stored(ws, task)["reviews"]] == ["approve", "comment"]


def test_submit_posts_only_the_target_pending_comments(ws):
    task = make_task(ws)
    code = add(ws, task, "code", pending=True, **line_kw())
    plan = add(ws, task, "plan", pending=True, target="plan")
    review, posted = reviews.submit(ws, task, "comment", "", "plan")
    assert review["comments"] == [plan["id"]] and [c["id"] for c in posted] == [plan["id"]]
    assert [c["id"] for c in reviews.pending(reviews.load(ws, task))] == [code["id"]]
    assert [c["id"] for c in reviews.pending(reviews.load(ws, task), "plan")] == []
    with pytest.raises(reviews.ReviewError, match="Write a comment or a summary first."):
        reviews.submit(ws, task, "comment", "", "plan")
    review, posted = reviews.submit(ws, task, "comment", "", "code")
    assert [c["id"] for c in posted] == [code["id"]]


def test_add_cleans_lone_surrogates(ws):
    task = make_task(ws)
    c = add(ws, task, "hi \udc00", **line_kw(line_text="\ud83d" + "x" * 2_100))
    assert c["body"] == "hi ?" and c["line_text"] == "?" + "x" * 1_999
    raw = stored(ws, task)["comments"][0]
    assert (raw["body"], raw["line_text"]) == ("hi ?", "?" + "x" * 1_999)


@pytest.mark.parametrize("content", ["[]", '"x"', '{"comments": 5}', "{not json"])
def test_bad_files_read_as_empty(ws, content):
    task = make_task(ws)
    path = reviews.path_for(ws, task)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    assert reviews.load(ws, task)["comments"] == []
    assert add(ws, task)["id"] == "c1"
    assert [c["id"] for c in stored(ws, task)["comments"]] == ["c1"]


def test_bom_invalid_entries_and_unknown_keys(ws):
    task = make_task(ws)
    path = reviews.path_for(ws, task)
    path.parent.mkdir(parents=True, exist_ok=True)
    data = {"extra": {"keep": 1}, "comments": [5, {"id": "bad"}, {"id": "c2", "body": "ok", "author": "user", "mine": "x"}],
            "reviews": ["r", {"id": "r3", "event": "comment"}]}
    path.write_bytes(b"\xef\xbb\xbf" + json.dumps(data).encode("utf-8"))
    loaded = reviews.load(ws, task)
    assert [c["id"] for c in loaded["comments"]] == ["c2"]
    assert loaded["comments"][0]["state"] == "posted"
    assert [r["id"] for r in loaded["reviews"]] == ["r3"]
    assert add(ws, task)["id"] == "c4"
    raw = stored(ws, task)
    assert raw["extra"] == {"keep": 1}
    assert raw["comments"][0]["mine"] == "x"
    assert [c["id"] for c in raw["comments"]] == ["c2", "c4"]


def test_threads_add_concurrently(ws):
    task = make_task(ws)
    errors: list[BaseException] = []

    def run(n: int) -> None:
        try:
            for i in range(20):
                add(ws, task, f"t{n}-{i}", author="claude")
        except BaseException as exc:
            errors.append(exc)

    ths = [threading.Thread(target=run, args=(n,)) for n in range(2)]
    for th in ths:
        th.start()
    for th in ths:
        th.join(timeout=60)
    assert not errors
    ids = [c["id"] for c in stored(ws, task)["comments"]]
    assert len(ids) == 40 and len(set(ids)) == 40


SCRIPT = """
import sys
from pathlib import Path
from hivemind import reviews
from hivemind.paths import WorkspacePaths
from hivemind.store.files import load_task
root = Path(sys.argv[1])
task = load_task(WorkspacePaths(root), int(sys.argv[2]))
for i in range(10):
    reviews.add(root, task, author="claude", body=f"sub {i}")
"""


def test_second_process_adds_concurrently(ws):
    task = make_task(ws)
    proc = subprocess.Popen([sys.executable, "-c", SCRIPT, str(ws), str(task.id)], cwd=str(ws), env={**os.environ})
    for i in range(10):
        add(ws, task, f"main {i}", author="claude")
    assert proc.wait(timeout=120) == 0
    ids = [c["id"] for c in stored(ws, task)["comments"]]
    assert len(ids) == 20 and len(set(ids)) == 20


def test_busy_lock_is_an_action_error(ws):
    task = make_task(ws)
    hold_foreign(ws)
    start = time.monotonic()
    with pytest.raises(ActionError) as exc:
        actions.add_comment(ws, task.id, "hello")
    assert str(exc.value) == BUSY
    assert time.monotonic() - start < 4.5
    assert not reviews.path_for(ws, task).exists()


MODIFIED = """diff --git a/a.py b/a.py
index 1111111..2222222 100644
--- a/a.py
+++ b/a.py
@@ -1,3 +1,3 @@
 one
-two
+TWO
 three
@@ -10,2 +10,3 @@ def f():
 ten
+new eleven
 eleven
"""


def test_diff_lines_modified_and_two_hunks():
    got = reviews.diff_lines(MODIFIED)
    assert got == {("new", 1): "one", ("old", 2): "two", ("new", 2): "TWO", ("new", 3): "three",
                   ("new", 10): "ten", ("new", 11): "new eleven", ("new", 12): "eleven"}


def test_diff_lines_deleted_file_and_meta_like_lines():
    deleted = "diff --git a/x b/x\ndeleted file mode 100644\n--- a/x\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n"
    assert reviews.diff_lines(deleted) == {("old", 1): "a", ("old", 2): "b"}
    dashes = "@@ -1,2 +1,1 @@\n--- x\n keep\n"
    assert reviews.diff_lines(dashes) == {("old", 1): "-- x", ("new", 1): "keep"}
    sql = "--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,2 @@\n--- old comment\n+++ new comment\n keep\n"
    assert reviews.diff_lines(sql) == {("old", 1): "-- old comment", ("new", 1): "++ new comment", ("new", 2): "keep"}
    after = "@@ -1 +1 @@\n-a\n+b\n--- a/y\n+++ b/y\n@@ -3 +3 @@\n-c\n+d\n"
    assert reviews.diff_lines(after) == {("old", 1): "a", ("new", 1): "b", ("old", 3): "c", ("new", 3): "d"}
    no_newline = "@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file"
    assert reviews.diff_lines(no_newline) == {("old", 1): "a", ("new", 1): "b"}


DIFF_CASES = json.loads((Path(__file__).parent / "fixtures" / "diff_parse_cases.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", DIFF_CASES, ids=[c["name"] for c in DIFF_CASES])
def test_diff_lines_shared_cases(case):
    assert reviews.diff_lines(case["diff"]) == {(side, line): text for side, line, text in case["lines"]}


def test_diff_lines_untracked_file(ws):
    (ws / "fresh.py").write_text("x = 1\ny = 2\n", encoding="utf-8")
    assert reviews.diff_lines(gitops.working_diff_file(ws, "fresh.py")) == {("new", 1): "x = 1", ("new", 2): "y = 2"}


def outdated(ws, task, cid) -> bool:
    return next(c for c in reviews.view(ws, task)["comments"] if c["id"] == cid)["outdated"]


def test_outdated_in_working_mode(ws):
    (ws / "a.py").write_text("l1\nl2\nl3\n", encoding="utf-8")
    git(ws, "add", "a.py")
    git(ws, "commit", "-q", "-m", "a")
    task = make_task(ws, branch="")
    (ws / "a.py").write_text("l1\nX\nl3\n", encoding="utf-8")
    c = add(ws, task, "why", **line_kw(path="a.py", line=2, line_text="X"))
    gone = add(ws, task, "removed?", **line_kw(path="a.py", line=2, side="old", line_text="l2"))
    general = add(ws, task, "general")
    assert outdated(ws, task, c["id"]) is False
    assert outdated(ws, task, gone["id"]) is False
    (ws / "a.py").write_text("l1\nY\nl3\n", encoding="utf-8")
    assert outdated(ws, task, c["id"]) is True
    assert outdated(ws, task, gone["id"]) is False
    (ws / "a.py").write_text("l1\nl2\nl3\n", encoding="utf-8")
    view = reviews.view(ws, task)
    assert [c["outdated"] for c in view["comments"]] == [True, True, False]
    assert (view["open"], view["pending"], view["resolved"]) == (3, 0, 0)
    assert general["id"] == "c3"


def test_outdated_in_branch_mode(ws):
    branch = "hivemind/0001-review"
    git(ws, "checkout", "-q", "-b", branch)
    (ws / "b.py").write_text("v1\n", encoding="utf-8")
    git(ws, "add", "b.py")
    git(ws, "commit", "-q", "-m", "b1")
    git(ws, "checkout", "-q", "main")
    task = make_task(ws, branch=branch)
    c = add(ws, task, "check", **line_kw(path="b.py", line=1, line_text="v1"))
    assert outdated(ws, task, c["id"]) is False
    git(ws, "checkout", "-q", branch)
    (ws / "b.py").write_text("v2\n", encoding="utf-8")
    git(ws, "commit", "-q", "-am", "b2")
    git(ws, "checkout", "-q", "main")
    assert outdated(ws, task, c["id"]) is True
    with actions._task_edit(ws, task.id) as t:
        t.status = "done"
    task = load_task(WorkspacePaths(ws), task.id)
    assert outdated(ws, task, c["id"]) is False


def test_claude_single_and_reply_texts(ws):
    task = make_task(ws)
    tid = task.id
    c = add(ws, task, "Crash\n  here", **line_kw())
    r = add(ws, task, "Why?", in_reply_to=c["id"])
    data = reviews.load(ws, task)
    assert reviews.claude_single(task, c, data) == (
        f"New review comment on Hivemind task #{tid} (Fix it): [c1] src/app.py:2: Crash here. Address it, then reply with "
        f"hm task reply {tid} c1 \"<what you did>\" and resolve it with hm task resolve {tid} c1.")
    assert reviews.claude_reply(task, r, data) == (
        f"New reply on Hivemind task #{tid} (Fix it) in thread [c1] src/app.py:2: Why?. Answer or address it, then reply with "
        f"hm task reply {tid} c1 \"<what you did>\", and resolve it with hm task resolve {tid} c1 when it is done.")
    old = add(ws, task, "x", **line_kw(side="old", line=5))
    plan = add(ws, task, "y", target="plan")
    general = add(ws, task, "z")
    assert [reviews.location(x, data) for x in (old, plan, general)] == ["src/app.py:5 (removed line)", "plan", "general"]


def test_claude_review_texts(ws):
    task = make_task(ws)
    tid = task.id
    c = add(ws, task, "Bad", pending=True, **line_kw())
    data = reviews.load(ws, task)
    tail = (f" Address each comment, then reply with hm task reply {tid} <id> \"<what you did>\" and resolve it with "
            f"hm task resolve {tid} <id>. hm task comments {tid} lists the open threads.")
    head = f"Review on Hivemind task #{tid} (Fix it): "
    assert reviews.claude_review(task, "comment", "code", "Sum", [c], data) == (
        head + "comments only, the status is unchanged. Summary: Sum. Comments: (1) [c1] src/app.py:2: Bad" + tail)
    assert reviews.claude_review(task, "request_changes", "code", "", [c], data) == (
        head + "changes requested, the task is now changes_requested. Comments: (1) [c1] src/app.py:2: Bad" + tail)
    assert reviews.claude_review(task, "request_changes", "plan", "Redo it", [], data) == (
        head + "changes requested on the plan, the task is back in planning. Summary: Redo it.")
    long = reviews.claude_review(task, "comment", "code", "", [{**c, "body": "y" * 600}], data)
    assert "y" * 500 + "..." in long and "y" * 501 not in long


def test_claude_review_and_changes_text_caps(ws):
    task = make_task(ws)
    many = [{"id": f"c{i}", "target": "code", "path": "", "line": None, "side": "", "in_reply_to": "", "body": "w" * 600}
            for i in range(1, 41)]
    data = {"comments": []}
    text = reviews.claude_review(task, "comment", "code", "", many, data)
    assert len(text) <= reviews.NOTE_TOTAL
    k = re.search(r" \(and (\d+) more: hm task comments \d+\)", text)
    assert k and int(k[1]) > 0
    assert text.count("] general:") + int(k[1]) == 40
    changes = reviews.changes_text(task, "Fix these", many, data)
    assert len(changes) == reviews.CHANGES_TOTAL
    assert changes.startswith("Fix these Review comments: [c1] general: " + "w" * 300 + "...; [c2]")
    assert changes.endswith(f" ... (hm task comments {task.id} has the rest)")
    assert reviews.changes_text(task, "Only this", [], data) == "Only this"


def test_open_threads_text(ws):
    task = make_task(ws)
    tid = task.id
    assert reviews.open_threads_text(ws, task) == f"No open review comments on task {tid}."
    first = add(ws, task, "Please add a test.\nFor the empty case.")
    resolved = add(ws, task, "Old point")
    reviews.set_resolved(ws, task, resolved["id"], True, "claude")
    add(ws, task, "Secret pending", pending=True)
    add(ws, task, "Added test_empty.", author="claude", in_reply_to=first["id"])
    line = add(ws, task, "Why?", **line_kw(path="nothere.py", side="old", line=3, line_text="gone"))
    text = reviews.open_threads_text(ws, task)
    assert text.startswith(f"Open review comments on task {tid} (2 threads). Reply: hm task reply {tid} <id> \"<text>\". "
                           f"Resolve: hm task resolve {tid} <id>.\n\n")
    assert f"[{line['id']}] nothere.py:3 (removed line) (outdated: the line changed) by user, " in text
    assert f"[{first['id']}] general by user, {first['ts']}\n  Please add a test.\n  For the empty case.\n" in text
    assert "  [c4] reply by claude: Added test_empty." in text
    assert "Old point" not in text and "Secret pending" not in text
    assert text.index(line["id"]) < text.index(f"[{first['id']}]")


def review_task(ws, **fields):
    return make_task(ws, **{"status": "in_review", "review": "PASS", "branch": "", **fields})


def test_submit_review_request_changes_on_code(ws):
    task = review_task(ws)
    add(ws, task, "Crash", pending=True, **line_kw())
    res, notify = actions.submit_review(ws, task.id, "request_changes", "Two problems.", "code")
    assert res.ok
    task = load_task(WorkspacePaths(ws), task.id)
    assert task.status == "changes_requested" and task.review == ""
    assert "[c1] src/app.py:2: Crash" in task.sections["User notes"]
    assert "Two problems." in task.sections["User notes"]
    assert "changes requested, the task is now changes_requested" in notify
    assert reviews.pending(reviews.load(ws, task)) == []


def test_submit_review_request_changes_on_plan(ws):
    task = make_task(ws, status="plan_review")
    add(ws, task, "Split step 2", pending=True, target="plan")
    res, notify = actions.submit_review(ws, task.id, "request_changes", "", "plan")
    assert load_task(WorkspacePaths(ws), task.id).status == "planning"
    assert "back in planning" in notify


def test_submit_review_comment_keeps_the_status(ws):
    task = make_task(ws, status="in_progress")
    add(ws, task, "Nit", pending=True)
    res, notify = actions.submit_review(ws, task.id, "comment")
    assert res.message == "Review posted with 1 comment."
    task = load_task(WorkspacePaths(ws), task.id)
    assert task.status == "in_progress"
    assert "user: review comments (1)" in task.sections["Log"]
    assert notify.startswith(f"Review on Hivemind task #{task.id} (Fix it): comments only")
    with pytest.raises(ActionError, match="Write a comment or a summary first."):
        actions.submit_review(ws, task.id, "comment")


def test_submit_review_approve_posts_pending(ws):
    task = review_task(ws, status="needs_approval")
    add(ws, task, "Ship it", pending=True)
    res, notify = actions.submit_review(ws, task.id, "approve", "Nice")
    assert res.ok and notify == ""
    assert load_task(WorkspacePaths(ws), task.id).status == "done"
    data = reviews.load(ws, task)
    assert data["comments"][0]["state"] == "posted"
    assert data["reviews"][0]["event"] == "approve"


def test_submit_review_approve_without_pass_keeps_pending(ws):
    task = review_task(ws, review="FAIL")
    add(ws, task, "Hmm", pending=True)
    with pytest.raises(ActionError):
        actions.submit_review(ws, task.id, "approve")
    assert load_task(WorkspacePaths(ws), task.id).status == "in_review"
    assert reviews.load(ws, task)["comments"][0]["state"] == "pending"


def disk_full(*a, **kw):
    raise reviews.ReviewError("disk full")


def test_submit_review_failure_after_status_change(ws, monkeypatch):
    task = review_task(ws)
    add(ws, task, "Crash", pending=True)
    monkeypatch.setattr(reviews, "submit", disk_full)
    res, notify = actions.submit_review(ws, task.id, "request_changes", "Fix")
    assert res.ok
    assert res.detail == ("The task is now changes_requested, but the comments are still pending: disk full "
                          "Finish review again to post them.")
    assert "changes requested, the task is now changes_requested" in notify and "[c1] general: Crash" in notify
    assert load_task(WorkspacePaths(ws), task.id).status == "changes_requested"
    assert reviews.pending(reviews.load(ws, task)) != []


def test_submit_review_failure_after_approve(ws, monkeypatch):
    task = review_task(ws, status="needs_approval")
    add(ws, task, "Ship it", pending=True)
    monkeypatch.setattr(reviews, "submit", disk_full)
    res, notify = actions.submit_review(ws, task.id, "approve")
    assert res.ok and notify == ""
    assert res.detail.startswith("The task is now done, but the comments are still pending: disk full")


def test_submit_review_failure_on_comment_is_an_error(ws, monkeypatch):
    task = make_task(ws, status="in_progress")
    add(ws, task, "Nit", pending=True)
    monkeypatch.setattr(reviews, "submit", disk_full)
    with pytest.raises(ActionError, match="disk full"):
        actions.submit_review(ws, task.id, "comment")


def test_submit_review_posts_only_its_target(ws):
    task = make_task(ws, status="plan_review")
    add(ws, task, "Code nit", pending=True)
    plan = add(ws, task, "Split step 2", pending=True, target="plan")
    res, notify = actions.submit_review(ws, task.id, "comment", "", "plan")
    assert res.message == "Review posted with 1 comment."
    assert f"[{plan['id']}] plan: Split step 2" in notify and "Code nit" not in notify
    with pytest.raises(ActionError, match="Write a comment or a summary first."):
        actions.submit_review(ws, task.id, "comment", "", "plan")
    with pytest.raises(ActionError, match="Say what should change."):
        actions.submit_review(ws, task.id, "request_changes", "", "plan")
    assert load_task(WorkspacePaths(ws), task.id).status == "plan_review"
    assert [c["body"] for c in reviews.pending(reviews.load(ws, task))] == ["Code nit"]


def test_add_comment_notify(ws):
    task = make_task(ws)
    c, notify = actions.add_comment(ws, task.id, "Look", **line_kw())
    assert notify.startswith(f"New review comment on Hivemind task #{task.id}")
    _, notify = actions.add_comment(ws, task.id, "Later", pending=True)
    assert notify == ""
    _, notify = actions.add_comment(ws, task.id, "Done", author="claude", in_reply_to=c["id"])
    assert notify == ""
    _, notify = actions.add_comment(ws, task.id, "And?", in_reply_to=c["id"])
    assert notify.startswith(f"New reply on Hivemind task #{task.id} (Fix it) in thread [{c['id']}]")
    assert actions.resolve_comment(ws, task.id, c["id"], by="claude").message == f"Resolved {c['id']}."
    assert actions.resolve_comment(ws, task.id, c["id"], False).message == f"Reopened {c['id']}."
    with pytest.raises(ActionError, match="No task 999."):
        actions.add_comment(ws, 999, "x")
    with pytest.raises(ActionError, match="The comment is empty."):
        actions.add_comment(ws, task.id, " ")
    assert actions.delete_comment(ws, task.id, "c2").message == "Deleted c2."
