from __future__ import annotations

import subprocess

import pytest
from conftest import commit_push
from fastapi.testclient import TestClient

from hivemind import gitclient
from hivemind.init import init_workspace
from hivemind.registry import find_entry
from hivemind.server.app import create_app

TOKEN = "t" * 40
FORBIDDEN = ("--force", "--force-with-lease", "-f")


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


@pytest.fixture
def recorded(monkeypatch):
    seen = []
    real = gitclient.git

    def spy(root, *args, **kw):
        seen.append(args)
        return real(root, *args, **kw)

    monkeypatch.setattr(gitclient, "git", spy)
    return seen


def git(root, *args):
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, check=True).stdout


def commit_file(root, name, text, msg):
    (root / name).write_text(text, encoding="utf-8")
    git(root, "add", name)
    git(root, "commit", "-q", "-m", msg)


def bare_ref(bare, ref):
    res = subprocess.run(["git", "--git-dir", str(bare), "rev-parse", "-q", "--verify", ref], capture_output=True, text=True)
    return res.stdout.strip()


def url(slug, path):
    return f"/api/ws/{slug}/{path}"


def pushes(seen):
    return [a for a in seen if a and a[0] == "push"]


def test_sync_shapes(client, ws, remote, slug):
    s = client.get(url(slug, "git/sync")).json()
    assert s["is_repo"] and s["branch"] == "main" and s["upstream"] == "origin/main" and s["upstream_branch"] == "main"
    assert (s["ahead"], s["behind"], s["outgoing"], s["incoming"]) == (0, 0, [], [])
    assert (s["push_remote"], s["push_ref"], s["push_blocked"], s["remotes"]) == ("origin", "main", "", ["origin"])
    commit_file(ws, "a.txt", "one\n", "add a")
    s = client.get(url(slug, "git/sync")).json()
    assert s["ahead"] == 1 and [c["subject"] for c in s["outgoing"]] == ["add a"]
    git(ws, "switch", "-q", "-c", "feature")
    s = client.get(url(slug, "git/sync")).json()
    assert s["upstream"] == "" and s["push_ref"] == "feature"
    main = client.get(url(slug, "git/sync"), params={"branch": "main"}).json()
    assert main["branch"] == "main" and main["ahead"] == 1


def test_sync_branch_validation(client, ws, slug):
    assert client.get(url(slug, "git/sync"), params={"branch": "bad name"}).status_code == 422
    r = client.get(url(slug, "git/sync"), params={"branch": "main~1"})
    assert r.status_code == 422 and r.json()["detail"] == "Not a branch name: 'main~1'"
    r = client.get(url(slug, "git/sync"), params={"branch": "ghost"})
    assert r.status_code == 404 and r.json()["detail"] == "No branch ghost."


def test_sync_on_a_folder_that_is_not_a_repo(client, tmp_path):
    plain = tmp_path / "plain"
    plain.mkdir()
    init_workspace(plain, template="software")
    s = client.get(url(find_entry(plain).slug, "git/sync")).json()
    assert s["is_repo"] is False and s["error"]


def test_sync_needs_a_token(client, slug):
    client.headers.pop("Authorization")
    assert client.get(url(slug, "git/sync")).status_code == 401


def test_push_messages(client, ws, remote, slug):
    commit_file(ws, "a.txt", "one\n", "add a")
    r = client.post(url(slug, "git/remote/push"), json={})
    assert r.status_code == 200 and r.json()["message"] == "Pushed 1 commit to origin/main."
    assert bare_ref(remote, "refs/heads/main") == git(ws, "rev-parse", "HEAD").strip()
    assert client.post(url(slug, "git/remote/push"), json={}).json()["message"] == "Everything was already pushed."
    git(ws, "switch", "-q", "-c", "feature")
    commit_file(ws, "f.txt", "f\n", "feature work")
    r = client.post(url(slug, "git/remote/push"), json={})
    assert r.json()["message"] == "Published feature to origin/feature."
    assert bare_ref(remote, "refs/heads/feature") == git(ws, "rev-parse", "HEAD").strip()
    commit_file(ws, "g.txt", "g\n", "more")
    commit_file(ws, "h.txt", "h\n", "even more")
    assert client.post(url(slug, "git/remote/push"), json={}).json()["message"] == "Pushed 2 commits to origin/feature."
    assert set(client.post(url(slug, "git/remote/push")).json()) == {"ok", "message", "output", "command"}


def test_rejected_push_is_a_409_and_leaves_the_remote_alone(client, ws, remote, other_clone, slug):
    commit_push(other_clone, "o.txt", "x\n", "from other")
    theirs = bare_ref(remote, "refs/heads/main")
    commit_file(ws, "mine.txt", "m\n", "mine")
    r = client.post(url(slug, "git/remote/push"), json={})
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert detail.startswith("Push rejected: origin/main has commits you don't have. Pull them first, then push again.\n\n")
    assert bare_ref(remote, "refs/heads/main") == theirs


def test_detached_no_remote_and_blocked_pushes_are_refused(client, ws, slug):
    r = client.post(url(slug, "git/remote/push"), json={})
    assert r.status_code == 409 and r.json()["detail"] == gitclient.NO_REMOTE_TEXT
    git(ws, "switch", "-q", "--detach")
    r = client.post(url(slug, "git/remote/push"), json={})
    assert r.status_code == 409 and r.json()["detail"] == "You're not on a branch. Create a branch first, then push."
    assert client.post(url(slug, "git/publish")).status_code == 409


def test_blocked_push_does_not_touch_the_remote(client, ws, remote, slug, recorded):
    before = bare_ref(remote, "refs/heads/main")
    git(ws, "switch", "-q", "-c", "fix", "origin/main")
    commit_file(ws, "f.txt", "f\n", "fix work")
    for path in ("git/remote/push", "git/publish", "git/remote/sync"):
        r = client.post(url(slug, path), json={})
        assert r.status_code == 409 and r.json()["detail"] == "fix tracks origin/main, which has a different name. Push it from a terminal."
    assert bare_ref(remote, "refs/heads/main") == before
    assert pushes(recorded) == []


@pytest.mark.parametrize("op", ["push", "pull", "sync"])
def test_a_branch_that_is_no_longer_checked_out_is_refused_before_anything_runs(client, ws, remote, slug, recorded, op):
    git(ws, "switch", "-q", "-c", "feature")
    commit_file(ws, "f.txt", "f\n", "feature work")
    del recorded[:]
    r = client.post(url(slug, f"git/remote/{op}"), json={"branch": "main"})
    assert r.status_code == 409 and r.json()["detail"] == "You switched to feature. Refresh and try again."
    assert not [a for a in recorded if a and a[0] in ("push", "pull", "fetch")]
    assert bare_ref(remote, "refs/heads/feature") == ""


def test_the_shown_branch_is_optional_and_a_match_goes_through(client, ws, remote, slug):
    commit_file(ws, "a.txt", "one\n", "add a")
    assert client.post(url(slug, "git/remote/push"), json={"branch": "main"}).status_code == 200
    commit_file(ws, "b.txt", "two\n", "add b")
    assert client.post(url(slug, "git/remote/push"), json={}).status_code == 200
    assert client.post(url(slug, "git/remote/fetch"), json={"branch": "elsewhere"}).status_code == 200


@pytest.mark.parametrize("op", ["push", "sync"])
@pytest.mark.parametrize("value", [True, False, "yes", 0])
def test_force_in_the_body_is_refused_before_anything_runs(client, ws, remote, slug, recorded, op, value):
    commit_file(ws, "a.txt", "one\n", "add a")
    recorded.clear()
    r = client.post(url(slug, f"git/remote/{op}"), json={"force": value})
    assert r.status_code == 422 and r.json()["detail"] == "Force push isn't available here."
    assert recorded == []
    assert bare_ref(remote, "refs/heads/main") != git(ws, "rev-parse", "HEAD").strip()


def test_pushes_use_an_explicit_refspec_and_never_force(client, ws, remote, slug, recorded):
    commit_file(ws, "a.txt", "one\n", "add a")
    assert client.post(url(slug, "git/remote/push"), json={}).status_code == 200
    git(ws, "switch", "-q", "-c", "feature")
    commit_file(ws, "f.txt", "f\n", "feature work")
    assert client.post(url(slug, "git/publish")).status_code == 200
    assert client.get(url(slug, "git/sync")).json()["upstream"] == "origin/feature"
    commit_file(ws, "g.txt", "g\n", "more")
    assert client.post(url(slug, "git/remote/sync"), json={}).status_code == 200
    found = pushes(recorded)
    assert found == [
        ("push", "origin", "refs/heads/main:refs/heads/main"),
        ("push", "-u", "origin", "refs/heads/feature:refs/heads/feature"),
        ("push", "origin", "refs/heads/feature:refs/heads/feature"),
    ]
    for argv in found:
        assert not any(a in FORBIDDEN or a.startswith("+") for a in argv)


def test_matching_push_default_still_pushes_one_branch(client, ws, remote, slug):
    git(ws, "switch", "-q", "-c", "other")
    git(ws, "push", "-q", "-u", "origin", "other")
    commit_file(ws, "o.txt", "o\n", "other work")
    other_local = git(ws, "rev-parse", "other").strip()
    git(ws, "switch", "-q", "main")
    commit_file(ws, "m.txt", "m\n", "main work")
    git(ws, "config", "push.default", "matching")
    assert client.post(url(slug, "git/remote/push"), json={}).status_code == 200
    assert bare_ref(remote, "refs/heads/main") == git(ws, "rev-parse", "main").strip()
    assert bare_ref(remote, "refs/heads/other") != other_local


@pytest.mark.parametrize(
    "method,path,body",
    [
        ("post", "git/remote/fetch", {}),
        ("post", "git/remote/pull", {}),
        ("post", "git/remote/push", {}),
        ("post", "git/remote/sync", {}),
        ("post", "git/publish", None),
        ("post", "git/push-tags", None),
        ("post", "git/branch/delete", {"name": "origin/gone"}),
    ],
)
def test_a_held_lock_answers_409_busy_everywhere(client, ws, remote, slug, method, path, body):
    git(ws, "push", "-q", "origin", "main:gone")
    with gitclient.network_lock(ws):
        r = getattr(client, method)(url(slug, path), **({} if body is None else {"json": body}))
    assert r.status_code == 409 and r.json()["detail"] == gitclient.BUSY_TEXT
    assert bare_ref(remote, "refs/heads/gone") != ""


def test_a_local_branch_delete_does_not_take_the_lock(client, ws, remote, slug):
    git(ws, "branch", "spare")
    with gitclient.network_lock(ws):
        r = client.post(url(slug, "git/branch/delete"), json={"name": "spare"})
    assert r.status_code == 200 and r.json()["ok"]


def test_the_lock_is_free_after_a_request(client, ws, remote, slug):
    assert client.post(url(slug, "git/remote/fetch"), json={}).status_code == 200
    assert client.post(url(slug, "git/remote/fetch"), json={}).status_code == 200


def test_publish_pushes_the_current_branch_and_sets_the_upstream(client, ws, remote, slug):
    git(ws, "switch", "-q", "-c", "feature")
    commit_file(ws, "f.txt", "f\n", "feature work")
    r = client.post(url(slug, "git/publish"))
    assert r.status_code == 200 and r.json()["ok"]
    assert bare_ref(remote, "refs/heads/feature") == git(ws, "rev-parse", "HEAD").strip()
    assert git(ws, "rev-parse", "--abbrev-ref", "feature@{upstream}").strip() == "origin/feature"


def test_pull_counts_the_commits_that_arrived(client, ws, remote, other_clone, slug):
    commit_push(other_clone, "o1.txt", "1\n", "other one")
    commit_push(other_clone, "o2.txt", "2\n", "other two")
    assert client.get(url(slug, "git/sync")).json()["behind"] == 0
    r = client.post(url(slug, "git/remote/pull"), json={})
    assert r.status_code == 200 and r.json()["message"] == "Pulled 2 commits from origin/main."
    again = client.post(url(slug, "git/remote/pull"), json={})
    assert again.status_code == 200 and "up to date" in again.json()["message"].lower()


@pytest.mark.parametrize("rebase_config", [False, True])
def test_a_diverged_pull_merges(client, ws, remote, other_clone, slug, rebase_config):
    if rebase_config:
        git(ws, "config", "pull.rebase", "true")
    commit_push(other_clone, "o.txt", "o\n", "from other")
    commit_file(ws, "mine.txt", "m\n", "mine")
    r = client.post(url(slug, "git/remote/pull"), json={})
    assert r.status_code == 200, r.text
    assert r.json()["message"] == "Pulled 1 commit from origin/main."
    assert git(ws, "rev-parse", "HEAD^2").strip()


def test_pull_with_rebase_true_rebases(client, ws, remote, other_clone, slug):
    commit_push(other_clone, "o.txt", "o\n", "from other")
    commit_file(ws, "mine.txt", "m\n", "mine")
    r = client.post(url(slug, "git/remote/pull"), json={"rebase": True})
    assert r.status_code == 200, r.text
    assert subprocess.run(["git", "-C", str(ws), "rev-parse", "-q", "--verify", "HEAD^2"], capture_output=True).returncode != 0
    assert git(ws, "log", "-1", "--format=%s").strip() == "mine"


def test_pull_conflict_is_a_409_with_git_output(client, ws, remote, other_clone, slug):
    commit_push(other_clone, "README.md", "theirs\n", "theirs")
    commit_file(ws, "README.md", "mine\n", "mine")
    r = client.post(url(slug, "git/remote/pull"), json={})
    assert r.status_code == 409 and "conflict" in r.json()["detail"].lower()


def test_sync_pulls_then_pushes(client, ws, remote, other_clone, slug):
    commit_push(other_clone, "o.txt", "o\n", "from other")
    commit_file(ws, "mine.txt", "m\n", "mine")
    r = client.post(url(slug, "git/remote/sync"), json={})
    assert r.status_code == 200, r.text
    assert r.json()["message"] == "Pulled 1 commit from origin/main. Pushed 2 commits to origin/main."
    assert bare_ref(remote, "refs/heads/main") == git(ws, "rev-parse", "HEAD").strip()


def test_a_failed_pull_stops_sync_before_the_push(client, ws, remote, other_clone, slug, recorded):
    commit_push(other_clone, "README.md", "theirs\n", "theirs")
    commit_file(ws, "README.md", "mine\n", "mine")
    before = bare_ref(remote, "refs/heads/main")
    r = client.post(url(slug, "git/remote/sync"), json={})
    assert r.status_code == 409
    assert pushes(recorded) == [] and bare_ref(remote, "refs/heads/main") == before


def test_sync_on_a_new_branch_just_publishes(client, ws, remote, slug):
    git(ws, "switch", "-q", "-c", "feature")
    commit_file(ws, "f.txt", "f\n", "feature work")
    r = client.post(url(slug, "git/remote/sync"), json={})
    assert r.status_code == 200 and r.json()["message"] == "Published feature to origin/feature."


def test_fetch_message(client, ws, remote, slug):
    r = client.post(url(slug, "git/remote/fetch"), json={})
    assert r.status_code == 200 and r.json()["message"] == "Fetched from all remotes."


def test_remote_routes_need_a_token(client, slug):
    client.headers.pop("Authorization")
    assert client.post(url(slug, "git/remote/push"), json={}).status_code == 401
    assert client.post(url(slug, "git/publish")).status_code == 401
