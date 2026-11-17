from __future__ import annotations

import json
import subprocess

import pytest
from fastapi.testclient import TestClient

from hivemind import ghclient, gitclient
from hivemind.registry import find_entry
from hivemind.server.app import create_app

TOKEN = "t" * 40
FEATURE_SHA = "c" * 40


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
def log(tmp_path, monkeypatch):
    path = tmp_path / "gh.log"
    monkeypatch.setenv("FAKE_GH_LOG", str(path))
    return path


def calls(log) -> list[list[str]]:
    return [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()] if log.exists() else []


def gh_calls(log, *prefix: str) -> list[list[str]]:
    return [c for c in calls(log) if c[: len(prefix)] == list(prefix)]


def git(root, *args):
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, check=True).stdout


def commit_file(root, name, text, msg):
    (root / name).write_text(text, encoding="utf-8")
    git(root, "add", name)
    git(root, "commit", "-q", "-m", msg)


def remote_ref(remote, ref) -> str:
    out = subprocess.run(["git", "--git-dir", str(remote), "rev-parse", "-q", "--verify", ref], capture_output=True, text=True)
    return out.stdout.strip()


def url(slug, tail=""):
    return f"/api/ws/{slug}/github/pulls{tail}"


def feature(ws, name="feature/x"):
    git(ws, "switch", "-q", "-c", name)
    commit_file(ws, "f.txt", "one\n", "feature work")


def create(client, slug, **over):
    body = {"title": "T", "body": "B", "base": "main", "head": "feature/x", "push": True}
    body.update(over)
    return client.post(url(slug), json=body)


def test_create_sends_reviewers_labels_and_the_body_on_stdin(client, slug, log):
    r = create(client, slug, push=False, reviewers=["bob", "org/team", "bob"], labels=["ui", "bug"])
    assert r.status_code == 201, r.text
    assert r.json() == {"ok": True, "message": "Opened pull request #8.", "url": "https://github.com/me/app/pull/8", "number": 8, "pushed": 0}
    rows = calls(log)
    i = rows.index(["pr", "create", "--title", "T", "--body-file", "-", "--base", "main", "--head", "feature/x",
                    "--reviewer", "bob", "--reviewer", "org/team", "--label", "ui", "--label", "bug"])
    assert rows[i + 1] == ["<stdin>", "B"]


def test_a_long_body_goes_through_stdin(client, slug, log):
    body = ("x" * 99 + "\n") * 400
    assert len(body) == 40000
    assert create(client, slug, push=False, body=body).status_code == 201
    rows = calls(log)
    i = next(i for i, c in enumerate(rows) if c[:2] == ["pr", "create"])
    assert len(json.dumps(rows[i])) < 1000
    assert rows[i + 1] == ["<stdin>", body]


@pytest.mark.parametrize("over", [{"reviewers": ["bad user!"]}, {"labels": ["a,b"]}, {"labels": ["x\ny"]}, {"reviewers": ["-bob"]}])
def test_create_refuses_bad_reviewers_and_labels(client, slug, log, over):
    assert create(client, slug, push=False, **over).status_code == 422
    assert gh_calls(log, "pr", "create") == []


def test_push_finishes_before_gh_create_and_publishes_the_branch(client, ws, remote, slug, log, monkeypatch):
    feature(ws)
    local = git(ws, "rev-parse", "feature/x").strip()
    seen = {}
    real = ghclient.pr_create

    def spy(root, *a, **k):
        seen["ref"] = remote_ref(remote, "refs/heads/feature/x")
        return real(root, *a, **k)

    monkeypatch.setattr(ghclient, "pr_create", spy)
    r = create(client, slug)
    assert r.status_code == 201, r.text
    assert seen["ref"] == local
    assert remote_ref(remote, "refs/heads/feature/x") == local
    body = r.json()
    assert body["pushed"] == 1 and body["message"] == "Opened pull request #8. Pushed 1 commit first."
    assert git(ws, "rev-parse", "--abbrev-ref", "feature/x@{u}").strip() == "origin/feature/x"


def test_without_push_nothing_is_pushed(client, ws, remote, slug, log, monkeypatch):
    feature(ws)
    seen = {}
    real = ghclient.pr_create

    def spy(root, *a, **k):
        seen["ref"] = remote_ref(remote, "refs/heads/feature/x")
        return real(root, *a, **k)

    monkeypatch.setattr(ghclient, "pr_create", spy)
    r = create(client, slug, push=False)
    assert r.status_code == 201 and r.json()["pushed"] == 0
    assert seen["ref"] == ""
    assert remote_ref(remote, "refs/heads/feature/x") == ""


def test_an_ahead_branch_with_an_upstream_pushes_only_the_new_commits(client, ws, remote, slug, log):
    feature(ws)
    git(ws, "push", "-q", "-u", "origin", "feature/x")
    commit_file(ws, "g.txt", "two\n", "more")
    commit_file(ws, "h.txt", "three\n", "even more")
    r = create(client, slug)
    assert r.status_code == 201 and r.json()["pushed"] == 2
    assert remote_ref(remote, "refs/heads/feature/x") == git(ws, "rev-parse", "feature/x").strip()


def test_a_published_branch_with_nothing_new_pushes_nothing(client, ws, remote, slug, log):
    feature(ws)
    git(ws, "push", "-q", "-u", "origin", "feature/x")
    r = create(client, slug)
    assert r.status_code == 201 and r.json()["pushed"] == 0 and r.json()["message"] == "Opened pull request #8."


def test_create_on_a_diverged_head_is_refused(client, ws, other_clone, remote, slug, log):
    feature(ws)
    git(ws, "push", "-q", "-u", "origin", "feature/x")
    git(other_clone, "fetch", "-q", "origin")
    git(other_clone, "switch", "-q", "-c", "feature/x", "origin/feature/x")
    (other_clone / "o.txt").write_text("o\n", encoding="utf-8")
    git(other_clone, "add", "o.txt")
    git(other_clone, "commit", "-q", "-m", "other side")
    git(other_clone, "push", "-q", "origin", "feature/x")
    commit_file(ws, "g.txt", "two\n", "local side")
    git(ws, "fetch", "-q")
    before = remote_ref(remote, "refs/heads/feature/x")
    r = create(client, slug)
    assert r.status_code == 409
    assert r.json()["detail"] == "feature/x and origin/feature/x have both changed. Pull first, then open the pull request."
    assert remote_ref(remote, "refs/heads/feature/x") == before
    assert gh_calls(log, "pr", "create") == []


@pytest.mark.parametrize("base, set_origin_head", [("main", False), ("", True), ("", False)])
def test_head_equal_to_base_is_refused_before_anything_is_pushed(client, ws, remote, slug, log, base, set_origin_head):
    commit_file(ws, "n.txt", "n\n", "unpushed on main")
    if set_origin_head:
        git(ws, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
    before = remote_ref(remote, "refs/heads/main")
    r = create(client, slug, head="main", base=base)
    assert r.status_code == 409
    assert r.json()["detail"] == "Create a branch for these commits first, then open the pull request from it."
    assert remote_ref(remote, "refs/heads/main") == before
    assert gh_calls(log, "pr", "create") == []


def test_head_defaults_to_the_checked_out_branch_and_is_checked_against_base(client, ws, remote, slug, log):
    commit_file(ws, "n.txt", "n\n", "unpushed on main")
    before = remote_ref(remote, "refs/heads/main")
    r = create(client, slug, head="", base="main")
    assert r.status_code == 409 and r.json()["detail"].startswith("Create a branch for these commits first")
    assert remote_ref(remote, "refs/heads/main") == before


@pytest.mark.parametrize("mode, text", [("rate-limit", "GitHub's rate limit was reached"), ("no-remote", "no GitHub remote")])
def test_an_unresolved_base_stops_before_any_push(client, ws, remote, slug, log, monkeypatch, mode, text):
    commit_file(ws, "n.txt", "n\n", "unpushed on main")
    monkeypatch.setenv("FAKE_GH_MODE", mode)
    before = remote_ref(remote, "refs/heads/main")
    r = create(client, slug, head="main", base="")
    assert r.status_code == 409 and text in r.json()["detail"]
    assert remote_ref(remote, "refs/heads/main") == before
    assert gh_calls(log, "pr", "create") == []


def test_an_unresolved_base_without_a_push_still_reaches_gh(client, ws, remote, slug, log, monkeypatch):
    commit_file(ws, "n.txt", "n\n", "unpushed on main")
    monkeypatch.setenv("FAKE_GH_MODE", "no-remote")
    before = remote_ref(remote, "refs/heads/main")
    r = create(client, slug, head="main", base="", push=False)
    assert r.status_code == 201, r.text
    assert remote_ref(remote, "refs/heads/main") == before
    assert len(gh_calls(log, "pr", "create")) == 1


def test_create_on_a_blocked_head_pushes_nothing(client, ws, remote, slug, log):
    git(ws, "switch", "-q", "-c", "fix", "origin/main")
    commit_file(ws, "fx.txt", "fix\n", "fix work")
    before = remote_ref(remote, "refs/heads/main")
    r = create(client, slug, head="fix")
    assert r.status_code == 409
    assert r.json()["detail"] == "fix tracks origin/main, which has a different name. Push it from a terminal."
    assert remote_ref(remote, "refs/heads/main") == before
    assert gh_calls(log, "pr", "create") == []


def test_create_with_no_head_on_a_detached_head_is_refused(client, ws, slug, log):
    git(ws, "checkout", "-q", "--detach")
    r = create(client, slug, head="")
    assert r.status_code == 409
    assert r.json()["detail"] == "You're not on a branch. Create a branch first, then open the pull request."
    assert gh_calls(log, "pr", "create") == []


def test_a_branch_name_git_allows_but_hivemind_does_not_is_422(client, ws, remote, slug, log):
    git(ws, "switch", "-q", "-c", "fix#12")
    commit_file(ws, "fx.txt", "fix\n", "fix work")
    r = create(client, slug, head="fix#12")
    assert r.status_code == 422 and r.json()["detail"] == "Not a branch name: 'fix#12'"
    assert gh_calls(log, "pr", "create") == []


def test_a_head_that_is_not_a_local_branch_goes_to_gh_unpushed(client, ws, remote, slug, log):
    r = create(client, slug, head="other/topic")
    assert r.status_code == 201 and r.json()["pushed"] == 0
    argv = gh_calls(log, "pr", "create")[0]
    assert argv[argv.index("--head") + 1] == "other/topic"
    assert remote_ref(remote, "refs/heads/other/topic") == ""


def test_a_bad_base_stays_409(client, ws, slug, log):
    r = create(client, slug, base="--evil", head="a", push=False)
    assert r.status_code == 409 and "Not a branch name" in r.json()["detail"]


def test_create_while_another_push_runs_is_409_not_500(client, ws, remote, slug, log):
    feature(ws)
    before = remote_ref(remote, "refs/heads/feature/x")
    with gitclient.network_lock(ws):
        r = create(client, slug)
    assert r.status_code == 409 and r.json()["detail"] == gitclient.BUSY_TEXT
    assert remote_ref(remote, "refs/heads/feature/x") == before
    assert gh_calls(log, "pr", "create") == []


def test_create_failure_is_explained(client, ws, slug, log, monkeypatch):
    monkeypatch.setenv("FAKE_GH_MODE", "rate-limit")
    r = create(client, slug, push=False)
    assert r.status_code == 409 and r.json()["detail"].startswith("GitHub's rate limit was reached.")


def test_pulls_can_be_filtered_by_head(client, slug, log):
    r = client.get(url(slug), params={"head": "feature/dark"})
    assert [p["number"] for p in r.json()["pulls"]] == [7]
    assert any(c[:2] == ["pr", "list"] and c[-2:] == ["--head", "feature/dark"] for c in calls(log))
    assert client.get(url(slug), params={"head": "other"}).json()["pulls"] == []
    assert client.get(url(slug), params={"head": "-x"}).status_code == 422


def test_edit_sends_only_the_fields_given(client, slug, log):
    assert client.patch(url(slug, "/7"), json={"title": "New title"}).json()["ok"]
    assert calls(log) == [["pr", "edit", "7", "--title", "New title"]]


def test_edit_sends_add_and_remove_lists_and_the_body_on_stdin(client, slug, log):
    r = client.patch(url(slug, "/7"), json={"title": "T", "body": "new body\n", "base": "dev", "add_reviewers": ["bob", "bob"],
                                            "remove_reviewers": ["amy"], "add_labels": ["ui"], "remove_labels": ["bug"]})
    assert r.json()["message"] == "Updated #7."
    assert calls(log) == [["pr", "edit", "7", "--title", "T", "--body-file", "-", "--base", "dev", "--add-reviewer", "bob",
                           "--remove-reviewer", "amy", "--add-label", "ui", "--remove-label", "bug"], ["<stdin>", "new body\n"]]


def test_an_empty_edit_is_422(client, slug, log):
    assert client.patch(url(slug, "/7"), json={}).status_code == 422
    r = client.patch(url(slug, "/7"), json={"add_labels": [], "remove_reviewers": [], "base": ""})
    assert r.status_code == 422 and r.json()["detail"] == "Nothing to change."
    assert calls(log) == []


def test_edit_refuses_bad_names(client, slug, log):
    assert client.patch(url(slug, "/7"), json={"add_reviewers": ["bad user!"]}).status_code == 422
    assert client.patch(url(slug, "/7"), json={"remove_labels": ["a,b"]}).status_code == 422
    assert calls(log) == []


def test_draft_state_runs_pr_ready_undo(client, slug, log):
    r = client.post(url(slug, "/7/state/draft"))
    assert r.json()["message"] == "Converted #7 to draft."
    assert calls(log) == [["pr", "ready", "7", "--undo"]]


def test_checkout_while_another_push_runs_is_409(client, ws, slug, log):
    with gitclient.network_lock(ws):
        r = client.post(url(slug, "/7/state/checkout"))
    assert r.status_code == 409 and r.json()["detail"] == gitclient.BUSY_TEXT
    assert gh_calls(log, "pr", "checkout") == []
    assert client.post(url(slug, "/7/state/checkout")).json()["message"] == "Checked out #7."


def test_review_and_comment_bodies_go_through_stdin(client, slug, log):
    assert client.post(url(slug, "/7/review"), json={"event": "comment", "body": "Looks fine\n"}).json()["ok"]
    assert client.post(url(slug, "/7/review"), json={"event": "approve"}).json()["ok"]
    assert client.post(url(slug, "/7/comment"), json={"body": "hi"}).json()["ok"]
    assert calls(log) == [["pr", "review", "7", "--comment", "--body-file", "-"], ["<stdin>", "Looks fine\n"],
                          ["pr", "review", "7", "--approve"], ["pr", "comment", "7", "--body-file", "-"], ["<stdin>", "hi"]]


def test_a_blank_comment_is_422(client, slug, log):
    assert client.post(url(slug, "/7/comment"), json={"body": "   \n"}).status_code == 422
    assert calls(log) == []


def test_merge_pins_the_head_commit(client, slug, log):
    sha = "a1" * 20
    assert client.post(url(slug, "/7/merge"), json={"method": "squash", "match_head": sha}).json()["ok"]
    assert calls(log) == [["pr", "merge", "7", "--squash", "--match-head-commit", sha]]
    assert client.post(url(slug, "/7/merge"), json={"method": "squash", "match_head": "abc"}).status_code == 422
    assert client.post(url(slug, "/7/merge"), json={"method": "squash", "match_head": "A" * 40}).status_code == 422


def pr_branch(ws, remote_pushed: bool, name="feature/dark"):
    git(ws, "switch", "-q", "-c", name)
    commit_file(ws, "d.txt", "dark\n", "dark mode")
    if remote_pushed:
        git(ws, "push", "-q", "-u", "origin", name)
    git(ws, "switch", "-q", "main")


def merge(client, slug, delete=True, **over):
    return client.post(url(slug, "/7/merge"), json={"method": "squash", "delete_branch": delete, **over})


def test_merge_guard_refuses_unpushed_commits_when_deleting(client, ws, remote, slug, log):
    pr_branch(ws, False)
    r = merge(client, slug)
    assert r.status_code == 409 and r.json()["detail"].startswith("Your local feature/dark has 1 commit")
    assert "Push them or untick Delete branch." in r.json()["detail"]
    assert gh_calls(log, "pr", "merge") == []


def test_merge_without_delete_skips_the_guard(client, ws, remote, slug, log):
    pr_branch(ws, False)
    assert merge(client, slug, delete=False).json()["ok"]
    assert gh_calls(log, "pr", "merge") == [["pr", "merge", "7", "--squash"]]


def test_merge_guard_passes_a_pushed_branch(client, ws, remote, slug, log):
    pr_branch(ws, True)
    assert merge(client, slug).json()["ok"]
    assert gh_calls(log, "pr", "merge") == [["pr", "merge", "7", "--squash", "--delete-branch"]]


def test_merge_guard_refuses_a_dirty_checked_out_head(client, ws, remote, slug, log):
    pr_branch(ws, True)
    git(ws, "switch", "-q", "feature/dark")
    (ws / "README.md").write_text("changed\n", encoding="utf-8")
    r = merge(client, slug)
    assert r.status_code == 409 and r.json()["detail"].startswith("You have uncommitted changes on feature/dark")
    assert gh_calls(log, "pr", "merge") == []


def test_merge_guard_ignores_untracked_files(client, ws, remote, slug, log):
    pr_branch(ws, True)
    git(ws, "switch", "-q", "feature/dark")
    (ws / "scratch.txt").write_text("x\n", encoding="utf-8")
    assert merge(client, slug).json()["ok"]
    assert len(gh_calls(log, "pr", "merge")) == 1


def test_merge_guard_ignores_dirty_files_when_the_head_is_not_checked_out(client, ws, remote, slug, log):
    pr_branch(ws, True)
    (ws / "README.md").write_text("changed\n", encoding="utf-8")
    assert merge(client, slug).json()["ok"]


def test_merge_without_a_local_head_branch_goes_through(client, ws, remote, slug, log):
    assert merge(client, slug).json()["ok"]
    assert len(gh_calls(log, "pr", "merge")) == 1


def test_merge_of_a_missing_pull_request_is_404(client, ws, remote, slug, log, monkeypatch):
    monkeypatch.setenv("FAKE_GH_MODE", "not-found")
    r = merge(client, slug)
    assert r.status_code == 404
    assert gh_calls(log, "pr", "merge") == []


def test_merge_while_another_push_runs_is_409(client, ws, remote, slug, log):
    with gitclient.network_lock(ws):
        r = merge(client, slug)
    assert r.status_code == 409 and r.json()["detail"] == gitclient.BUSY_TEXT
    assert gh_calls(log, "pr", "merge") == []


def test_merge_guard_cannot_check_a_branch_name_outside_the_pattern(client, ws, remote, slug, log, monkeypatch):
    monkeypatch.setenv("FAKE_GH_HEAD_REF", "fix#12")
    pr_branch(ws, False, name="fix#12")
    r = merge(client, slug)
    assert r.status_code == 409
    assert r.json()["detail"] == "Can't check your local fix#12 branch. Untick Delete branch to merge."
    assert gh_calls(log, "pr", "merge") == []


def test_merge_guard_lets_a_local_branch_at_the_pr_head_through(client, ws, remote, slug, log, monkeypatch):
    pr_branch(ws, False)
    monkeypatch.setenv("FAKE_GH_HEAD_SHA", git(ws, "rev-parse", "feature/dark").strip())
    assert merge(client, slug).json()["ok"]
    assert gh_calls(log, "pr", "merge") == [["pr", "merge", "7", "--squash", "--delete-branch"]]


def test_checks_parse_even_when_gh_exits_with_8(client, slug):
    body = client.get(url(slug, "/7/checks")).json()
    assert body["error"] == ""
    assert [(c["name"], c["bucket"], c["workflow"]) for c in body["checks"]] == [("build", "pass", "CI"), ("lint", "pending", "CI")]
    assert set(body["checks"][0]) == {"name", "workflow", "state", "bucket", "link", "description"}


def test_no_checks_is_an_empty_list(client, slug, monkeypatch):
    monkeypatch.setenv("FAKE_GH_MODE", "no-checks")
    assert client.get(url(slug, "/7/checks")).json() == {"checks": [], "error": ""}


def test_checks_failure_is_explained(client, slug, monkeypatch):
    monkeypatch.setenv("FAKE_GH_MODE", "rate-limit")
    assert client.get(url(slug, "/7/checks")).json()["error"].startswith("GitHub's rate limit")


def test_repo_meta(client, slug):
    meta = client.get(f"/api/ws/{slug}/github/repo/meta").json()
    assert meta["merge_methods"] == ["squash", "rebase"]
    assert meta["default_method"] == "rebase"
    assert meta["delete_branch_on_merge"] is True and meta["error"] == ""
    assert meta["assignable"] == ["me", "friend"]
    assert meta["labels"][0] == {"name": "ui", "color": "0075ca", "description": "Interface work"}


def test_repo_meta_falls_back_when_gh_fails(client, slug, monkeypatch):
    monkeypatch.setenv("FAKE_GH_MODE", "rate-limit")
    meta = client.get(f"/api/ws/{slug}/github/repo/meta").json()
    assert meta["merge_methods"] == ["squash", "merge", "rebase"] and meta["default_method"] == "squash"
    assert meta["delete_branch_on_merge"] is True and meta["error"].startswith("GitHub's rate limit")


def test_diff_is_split_per_file(client, slug):
    body = client.get(url(slug, "/7/diff")).json()
    assert body["files"] == [{"path": "src/app.py", "added": 1, "removed": 1, "binary": False, "shown": True}]
    assert body["total"] == 1 and "+new" in body["diff"]


def test_a_big_diff_is_cut_at_the_budget(client, slug, monkeypatch):
    monkeypatch.setenv("FAKE_GH_MODE", "big-diff")
    body = client.get(url(slug, "/7/diff")).json()
    assert body["total"] == 350 and len(body["files"]) == 350
    shown = [f["shown"] for f in body["files"]]
    assert shown[0] is True and shown[-1] is False
    assert shown == sorted(shown, reverse=True)
    assert len(body["diff"].splitlines()) <= 60000
    assert "f349.txt" not in body["diff"] and "f0.txt" in body["diff"]
    assert body["files"][0]["added"] == 297


def test_a_refused_diff_shows_gh_text(client, slug, monkeypatch):
    monkeypatch.setenv("FAKE_GH_MODE", "diff-error")
    r = client.get(url(slug, "/7/diff"))
    assert r.status_code == 409 and "exceeded the maximum number of files" in r.json()["detail"]


def test_detail_has_head_sha_and_owner(client, slug):
    d = client.get(url(slug, "/7")).json()
    assert d["head_sha"] == "b" * 40 and d["head_owner"] == "me" and d["cross_repo"] is False


def test_a_missing_pull_request_is_404(client, slug, monkeypatch):
    monkeypatch.setenv("FAKE_GH_MODE", "not-found")
    assert client.get(url(slug, "/99")).status_code == 404


def test_rate_limit_on_the_list_is_explained_inline(client, slug, monkeypatch):
    monkeypatch.setenv("FAKE_GH_MODE", "rate-limit")
    body = client.get(url(slug)).json()
    assert body["pulls"] == [] and body["error"].startswith("GitHub's rate limit was reached.")


def test_network_error_on_a_write_is_409_with_the_sentence(client, slug, monkeypatch):
    monkeypatch.setenv("FAKE_GH_MODE", "network")
    r = client.post(url(slug, "/7/comment"), json={"body": "hi"})
    assert r.status_code == 409 and r.json()["detail"].startswith("Couldn't reach GitHub.")


def test_a_fork_pull_request_names_its_owner(client, slug, monkeypatch):
    monkeypatch.setenv("FAKE_GH_MODE", "fork")
    p = client.get(url(slug)).json()["pulls"][0]
    assert p["cross_repo"] is True and p["head_owner"] == "friend"
    d = client.get(url(slug, "/7")).json()
    assert d["cross_repo"] is True and d["head_owner"] == "friend"


def test_the_pull_routes_need_a_token(client, slug):
    client.headers.pop("Authorization")
    assert client.get(url(slug)).status_code == 401
    assert client.get(url(slug, "/7/checks")).status_code == 401
    assert client.get(f"/api/ws/{slug}/github/repo/meta").status_code == 401
    assert client.post(url(slug), json={"title": "x"}).status_code == 401
