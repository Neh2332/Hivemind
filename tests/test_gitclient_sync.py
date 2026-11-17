from __future__ import annotations

import subprocess

import pytest
from conftest import commit_push, git

from hivemind import gitclient


def commit(root, name, msg, text=None):
    (root / name).write_text(text or msg + "\n", encoding="utf-8")
    git(root, "add", name)
    git(root, "commit", "-q", "-m", msg)


def bare_ref(bare, ref):
    res = subprocess.run(["git", "--git-dir", str(bare), "rev-parse", "-q", "--verify", ref], capture_output=True, text=True)
    return res.stdout.strip()


def test_clean_state(repo, remote):
    s = gitclient.sync_state(repo)
    assert s["available"] and s["is_repo"] and s["branch"] == "main" and not s["detached"] and not s["no_commits"]
    assert s["upstream"] == "origin/main" and s["upstream_branch"] == "main" and not s["upstream_gone"]
    assert s["remote"] == "origin" and s["remotes"] == ["origin"]
    assert (s["push_remote"], s["push_ref"], s["push_blocked"]) == ("origin", "main", "")
    assert (s["ahead"], s["behind"], s["outgoing"], s["incoming"], s["error"]) == (0, 0, [], [], "")
    assert s["head"] == git(repo, "rev-parse", "--short", "HEAD").strip()


def test_ahead_lists_outgoing_newest_first(repo, remote):
    commit(repo, "a.txt", "one")
    commit(repo, "b.txt", "two")
    s = gitclient.sync_state(repo)
    assert s["ahead"] == 2 and s["behind"] == 0 and s["incoming"] == []
    assert [c["subject"] for c in s["outgoing"]] == ["two", "one"]
    assert set(s["outgoing"][0]) == {"sha", "short", "author", "email", "date", "relative", "refs", "subject", "body", "parents"}


def test_behind_shows_after_fetch(repo, remote, other_clone):
    commit_push(other_clone, "o.txt", "x", "from other")
    s = gitclient.sync_state(repo)
    assert s["behind"] == 0 and s["fetched"] == ""
    assert gitclient.fetch(repo).ok
    s = gitclient.sync_state(repo)
    assert s["behind"] == 1 and s["ahead"] == 0 and s["fetched"].endswith("Z")
    assert [c["subject"] for c in s["incoming"]] == ["from other"]


def test_diverged(repo, remote, other_clone):
    commit_push(other_clone, "o.txt", "x", "from other")
    commit(repo, "mine.txt", "mine")
    gitclient.fetch(repo)
    s = gitclient.sync_state(repo)
    assert (s["ahead"], s["behind"]) == (1, 1)
    assert [c["subject"] for c in s["outgoing"]] == ["mine"] and [c["subject"] for c in s["incoming"]] == ["from other"]


def test_new_branch_without_upstream_counts_only_its_commits(repo, remote):
    git(repo, "switch", "-q", "-c", "feat")
    commit(repo, "f.txt", "feature work")
    s = gitclient.sync_state(repo)
    assert s["upstream"] == "" and s["behind"] == 0 and s["incoming"] == []
    assert s["ahead"] == 1 and [c["subject"] for c in s["outgoing"]] == ["feature work"]
    assert (s["remote"], s["push_remote"], s["push_ref"], s["push_blocked"]) == ("origin", "origin", "feat", "")


def test_no_remote_counts_every_commit(repo):
    commit(repo, "a.txt", "two")
    s = gitclient.sync_state(repo)
    assert s["ahead"] == 2 and s["remotes"] == [] and s["remote"] == ""
    assert (s["push_remote"], s["push_ref"], s["push_blocked"]) == ("", "", "")


def test_gone_upstream(repo, remote, other_clone):
    git(repo, "switch", "-q", "-c", "feat")
    commit(repo, "f.txt", "feature work")
    git(repo, "push", "-q", "-u", "origin", "feat")
    git(other_clone, "fetch", "-q", "origin")
    git(other_clone, "push", "-q", "origin", "--delete", "feat")
    gitclient.fetch(repo)
    s = gitclient.sync_state(repo)
    assert s["upstream_gone"] and s["upstream"] == "origin/feat" and s["behind"] == 0 and s["incoming"] == []
    assert s["ahead"] == 1 and (s["push_remote"], s["push_ref"], s["push_blocked"]) == ("origin", "feat", "")


def test_detached_head(repo, remote):
    git(repo, "switch", "-q", "--detach")
    s = gitclient.sync_state(repo)
    assert s["detached"] and s["branch"] == "" and s["head"] == git(repo, "rev-parse", "--short", "HEAD").strip()
    assert s["remotes"] == ["origin"] and (s["push_remote"], s["push_ref"], s["push_blocked"]) == ("", "", "")


def test_unborn_branch(tmp_path):
    root = tmp_path / "fresh"
    root.mkdir()
    git(root, "init", "-q", "-b", "main")
    s = gitclient.sync_state(root)
    assert s["is_repo"] and s["no_commits"] and s["branch"] == "main"
    assert (s["ahead"], s["behind"], s["push_remote"]) == (0, 0, "")


def test_not_a_repo(tmp_path):
    plain = tmp_path / "plain"
    plain.mkdir()
    s = gitclient.sync_state(plain)
    assert s["available"] and not s["is_repo"] and s["error"]


def test_other_branch_state(repo, remote):
    git(repo, "switch", "-q", "-c", "feat")
    commit(repo, "f.txt", "feature work")
    git(repo, "switch", "-q", "main")
    s = gitclient.sync_state(repo, "feat")
    assert s["branch"] == "feat" and s["ahead"] == 1 and s["upstream"] == ""
    assert gitclient.sync_state(repo)["branch"] == "main"


def test_many_commits_cap_the_list_not_the_count(repo, remote):
    for i in range(60):
        git(repo, "commit", "-q", "--allow-empty", "-m", f"c{i}")
    s = gitclient.sync_state(repo)
    assert s["ahead"] == 60 and len(s["outgoing"]) == 50 and s["outgoing"][0]["subject"] == "c59"


@pytest.mark.parametrize("name", ["-x", "main~1", "main^", "main@{u}", "bad name"])
def test_bad_branch_names_raise_value_error(repo, name):
    with pytest.raises(ValueError):
        gitclient.sync_state(repo, name)


def test_missing_branch_raises_lookup_error(repo):
    with pytest.raises(LookupError):
        gitclient.sync_state(repo, "ghost")


def test_branch_directory_prefix_is_not_the_branch(repo, remote):
    git(repo, "switch", "-q", "-c", "feat/x")
    commit(repo, "x.txt", "on feat x")
    git(repo, "switch", "-q", "main")
    with pytest.raises(LookupError):
        gitclient.sync_state(repo, "feat")
    s = gitclient.sync_state(repo, "feat/x")
    assert s["branch"] == "feat/x" and s["ahead"] == 1


def test_push_branch_publishes_a_non_current_branch(repo, remote):
    git(repo, "switch", "-q", "-c", "feat")
    commit(repo, "f.txt", "feature work")
    git(repo, "switch", "-q", "main")
    res = gitclient.push_branch(repo, "feat")
    assert res.ok, res.output
    assert bare_ref(remote, "refs/heads/feat") == git(repo, "rev-parse", "feat").strip()
    s = gitclient.sync_state(repo, "feat")
    assert s["upstream"] == "origin/feat" and s["ahead"] == 0


def test_differently_named_upstream_is_blocked(repo, remote):
    before = bare_ref(remote, "refs/heads/main")
    git(repo, "switch", "-q", "-c", "fix", "origin/main")
    commit(repo, "f.txt", "fix work")
    s = gitclient.sync_state(repo)
    assert s["push_blocked"] == "fix tracks origin/main, which has a different name. Push it from a terminal."
    assert (s["push_remote"], s["push_ref"]) == ("", "") and s["ahead"] == 1 and len(s["outgoing"]) == 1
    res = gitclient.push_branch(repo, "fix")
    assert not res.ok and "tracks origin/main, which has a different name" in res.output
    assert bare_ref(remote, "refs/heads/main") == before


def test_local_upstream_is_blocked(repo, remote):
    git(repo, "branch", "--track", "loc", "main")
    git(repo, "switch", "-q", "loc")
    commit(repo, "l.txt", "loc work")
    main_before = git(repo, "rev-parse", "main").strip()
    s = gitclient.sync_state(repo)
    assert s["push_blocked"] and s["push_remote"] == ""
    res = gitclient.push_branch(repo, "loc")
    assert not res.ok and "different name" in res.output
    assert git(repo, "rev-parse", "main").strip() == main_before


@pytest.mark.parametrize("default", ["current", "upstream", "simple", "matching"])
def test_push_default_cannot_move_a_differently_named_upstream(repo, remote, default):
    before = bare_ref(remote, "refs/heads/main")
    git(repo, "switch", "-q", "-c", "fix", "origin/main")
    commit(repo, "f.txt", "fix work")
    git(repo, "config", "push.default", default)
    assert gitclient.sync_state(repo)["push_blocked"]
    assert not gitclient.push_branch(repo, "fix").ok
    assert bare_ref(remote, "refs/heads/main") == before


def test_push_default_nothing_blocks_a_tracked_branch(repo, remote):
    git(repo, "config", "push.default", "nothing")
    commit(repo, "a.txt", "one")
    s = gitclient.sync_state(repo)
    assert s["push_blocked"] and s["push_remote"] == ""
    assert not gitclient.push_branch(repo, "main").ok


def test_matching_pushes_only_the_named_branch(repo, remote):
    git(repo, "switch", "-q", "-c", "other")
    git(repo, "push", "-q", "-u", "origin", "other")
    commit(repo, "o.txt", "other work")
    other_local = git(repo, "rev-parse", "other").strip()
    git(repo, "switch", "-q", "main")
    commit(repo, "m.txt", "main work")
    git(repo, "config", "push.default", "matching")
    res = gitclient.push_branch(repo, "main")
    assert res.ok, res.output
    assert bare_ref(remote, "refs/heads/main") == git(repo, "rev-parse", "main").strip()
    assert bare_ref(remote, "refs/heads/other") != other_local


def test_push_remote_config_is_followed(repo, remote, second_remote):
    git(repo, "config", "branch.main.pushRemote", "up")
    commit(repo, "a.txt", "one")
    origin_before = bare_ref(remote, "refs/heads/main")
    s = gitclient.sync_state(repo)
    assert (s["push_remote"], s["push_ref"], s["push_blocked"]) == ("up", "main", "")
    res = gitclient.push_branch(repo, "main")
    assert res.ok, res.output
    assert bare_ref(second_remote, "refs/heads/main") == git(repo, "rev-parse", "main").strip()
    assert bare_ref(remote, "refs/heads/main") == origin_before


def test_url_push_remote_is_blocked(repo, remote, second_remote):
    git(repo, "config", "branch.main.pushRemote", str(second_remote))
    commit(repo, "a.txt", "one")
    s = gitclient.sync_state(repo)
    assert s["push_blocked"] and s["push_remote"] == ""
    assert not gitclient.push_branch(repo, "main").ok
    assert bare_ref(second_remote, "refs/heads/main") == ""


def test_gone_upstream_republishes_to_its_own_remote(repo, remote, second_remote):
    git(repo, "switch", "-q", "-c", "feat")
    commit(repo, "f.txt", "feature work")
    git(repo, "push", "-q", "-u", "up", "feat")
    subprocess.run(["git", "--git-dir", str(second_remote), "branch", "-D", "feat"], capture_output=True, check=True)
    gitclient.fetch(repo)
    s = gitclient.sync_state(repo)
    assert s["upstream_gone"] and (s["push_remote"], s["push_ref"], s["remote"]) == ("up", "feat", "up")
    res = gitclient.push_branch(repo, "feat")
    assert res.ok, res.output
    assert bare_ref(second_remote, "refs/heads/feat") == git(repo, "rev-parse", "feat").strip()
    assert bare_ref(remote, "refs/heads/feat") == ""


def test_push_branch_refusals(repo, remote):
    git(repo, "switch", "-q", "--detach")
    res = gitclient.push_branch(repo, "")
    assert not res.ok and res.output == gitclient.DETACHED_TEXT
    assert not gitclient.push_branch(repo, "ghost").ok


def test_push_branch_without_remote(repo):
    res = gitclient.push_branch(repo, "main")
    assert not res.ok and res.output == gitclient.NO_REMOTE_TEXT


def test_push_branch_argv_is_explicit_and_never_forces(repo, remote, monkeypatch):
    seen = []
    real = gitclient.git

    def spy(root, *args, **kw):
        seen.append(args)
        return real(root, *args, **kw)

    monkeypatch.setattr(gitclient, "git", spy)
    git(repo, "switch", "-q", "-c", "feat")
    commit(repo, "f.txt", "feature work")
    assert gitclient.push_branch(repo, "feat").ok
    commit(repo, "g.txt", "more")
    assert gitclient.push_branch(repo, "feat").ok
    pushes = [a for a in seen if a and a[0] == "push"]
    assert pushes == [
        ("push", "-u", "origin", "refs/heads/feat:refs/heads/feat"),
        ("push", "origin", "refs/heads/feat:refs/heads/feat"),
    ]


def test_push_rejected_detects_real_and_fake_output(repo, remote, other_clone):
    commit_push(other_clone, "o.txt", "x", "from other")
    commit(repo, "mine.txt", "mine")
    res = gitclient.push_branch(repo, "main")
    assert not res.ok and gitclient.push_rejected(res.output)
    assert not gitclient.push_rejected(" ! [remote rejected] main -> main (pre-receive hook declined)")
    assert gitclient.push_rejected(" ! [rejected]        main -> main (fetch first)")
    assert not gitclient.push_rejected("")


def test_network_lock(tmp_path):
    root = tmp_path / "a"
    root.mkdir()
    with gitclient.network_lock(root):
        with pytest.raises(gitclient.Busy) as err:
            with gitclient.network_lock(root):
                pass
        assert str(err.value) == gitclient.BUSY_TEXT
        other = tmp_path / "b"
        other.mkdir()
        with gitclient.network_lock(other):
            pass
    with gitclient.network_lock(root):
        pass
    with pytest.raises(RuntimeError):
        with gitclient.network_lock(root):
            raise RuntimeError("boom")
    with gitclient.network_lock(root):
        pass


def test_pull_no_rebase_merges_even_when_config_says_rebase(repo, remote, other_clone):
    git(repo, "config", "pull.rebase", "true")
    commit_push(other_clone, "o.txt", "x", "from other")
    commit(repo, "mine.txt", "mine")
    res = gitclient.pull(repo, no_rebase=True)
    assert res.ok, res.output
    assert git(repo, "rev-parse", "HEAD^2").strip()


def test_pull_default_argv_is_unchanged(repo, monkeypatch):
    seen = []

    def spy(root, *args, **kw):
        seen.append(args)
        return gitclient.Result(True, "git pull", "")

    monkeypatch.setattr(gitclient, "git", spy)
    gitclient.pull(repo)
    gitclient.pull(repo, rebase=True)
    gitclient.pull(repo, no_rebase=True)
    gitclient.pull(repo, rebase=True, no_rebase=True)
    assert seen == [("pull",), ("pull", "--rebase"), ("pull", "--no-rebase", "--no-edit"), ("pull", "--rebase")]


@pytest.fixture
def spawned(monkeypatch):
    seen = []
    real = subprocess.run

    def spy(cmd, **kw):
        if "GIT_OPTIONAL_LOCKS" in kw.get("env", {}):
            seen.append(kw)
        return real(cmd, **kw)

    monkeypatch.setattr(gitclient.subprocess, "run", spy)
    return seen


def test_git_gets_no_stdin_unless_input_is_given(repo, spawned):
    gitclient.git(repo, "status")
    gitclient.git(repo, "hash-object", "--stdin", stdin="hello\n")
    assert spawned[0]["stdin"] is subprocess.DEVNULL and "input" not in spawned[0]
    assert spawned[1]["input"] == "hello\n" and "stdin" not in spawned[1]


def test_network_commands_run_ssh_without_prompts(repo, spawned, monkeypatch):
    monkeypatch.delenv("GIT_SSH_COMMAND", raising=False)
    gitclient.git(repo, "status")
    gitclient.git(repo, "fetch", "--all")
    assert "GIT_SSH_COMMAND" not in spawned[0]["env"]
    assert spawned[1]["env"]["GIT_SSH_COMMAND"] == "ssh -o BatchMode=yes"


def test_a_user_set_ssh_command_is_kept(repo, spawned, monkeypatch):
    monkeypatch.setenv("GIT_SSH_COMMAND", "ssh -i mykey")
    gitclient.git(repo, "fetch", "--all")
    assert spawned[0]["env"]["GIT_SSH_COMMAND"] == "ssh -i mykey"


def test_branch_exists_rev_sha_tracked_dirty(repo):
    assert gitclient.branch_exists(repo, "main") and not gitclient.branch_exists(repo, "ghost")
    assert gitclient.rev_sha(repo, "HEAD") == git(repo, "rev-parse", "HEAD").strip()
    assert gitclient.rev_sha(repo, "refs/heads/ghost") == ""
    assert not gitclient.tracked_dirty(repo)
    (repo / "new.txt").write_text("untracked\n", encoding="utf-8")
    assert not gitclient.tracked_dirty(repo)
    (repo / "README.md").write_text("changed\n", encoding="utf-8")
    assert gitclient.tracked_dirty(repo)
