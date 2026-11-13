from __future__ import annotations

import time
from pathlib import Path

from conftest import git

from hivemind import gitops
from hivemind.memory import MemoryIndex
from hivemind.paths import WorkspacePaths
from hivemind.store.files import create_task, send_message


def make_branch(root: Path, branch: str, filename: str, content: str) -> None:
    git(root, "checkout", "-q", "-b", branch)
    (root / filename).write_text(content, encoding="utf-8")
    git(root, "add", filename)
    git(root, "commit", "-q", "-m", f"change {filename}")
    git(root, "checkout", "-q", "main")


def test_merge_requires_branch_clean_and_pass(repo):
    assert not gitops.merge_task(repo, "hivemind/0001-x", "main", "PASS").ok
    make_branch(repo, "hivemind/0001-x", "a.txt", "a\n")
    assert "not PASS" in gitops.merge_task(repo, "hivemind/0001-x", "main", "FAIL").message
    (repo / "README.md").write_text("dirty\n", encoding="utf-8")
    assert "uncommitted" in gitops.merge_task(repo, "hivemind/0001-x", "main", "PASS").message
    git(repo, "checkout", "--", "README.md")
    res = gitops.merge_task(repo, "hivemind/0001-x", "main", "PASS")
    assert res.ok and (repo / "a.txt").exists()


def test_override_merges_without_pass(repo):
    make_branch(repo, "hivemind/0002-y", "b.txt", "b\n")
    assert gitops.merge_task(repo, "hivemind/0002-y", "main", "FAIL", override=True).ok


def test_conflict_aborts_cleanly(repo):
    make_branch(repo, "hivemind/0003-z", "README.md", "branch\n")
    (repo / "README.md").write_text("main side\n", encoding="utf-8")
    git(repo, "commit", "-q", "-am", "main change")
    res = gitops.merge_task(repo, "hivemind/0003-z", "main", "PASS")
    assert not res.ok and res.conflicts == ["README.md"]
    assert gitops.is_clean(repo)
    assert (repo / "README.md").read_text(encoding="utf-8") == "main side\n"


def test_refuses_when_not_on_base(repo):
    make_branch(repo, "hivemind/0004-w", "c.txt", "c\n")
    git(repo, "checkout", "-q", "-b", "feature")
    assert "not 'main'" in gitops.merge_task(repo, "hivemind/0004-w", "main", "PASS").message


def test_diff_stat_and_file(repo):
    make_branch(repo, "hivemind/0005-v", "d.txt", "one\ntwo\n")
    info = gitops.diff_stat(repo, "main", "hivemind/0005-v")
    assert [(f.path, f.added, f.removed) for f in info.files] == [("d.txt", 2, 0)]
    assert "+one" in gitops.diff_file(repo, "main", "hivemind/0005-v", "d.txt")


def test_worktrees_isolate_parallel_edits(ws):
    p = WorkspacePaths(ws)
    t1 = create_task(p, "One", branch=True)
    t2 = create_task(p, "Two", branch=True)
    w1 = gitops.add_worktree(ws, t1.id, t1.branch, "main")
    w2 = gitops.add_worktree(ws, t2.id, t2.branch, "main")
    (w1 / "README.md").write_text("from one\n", encoding="utf-8")
    (w2 / "README.md").write_text("from two\n", encoding="utf-8")
    assert (ws / "README.md").read_text(encoding="utf-8") == "hello\n"
    for w, t in ((w1, t1), (w2, t2)):
        git(w, "commit", "-q", "-am", t.title)
    assert gitops.merge_task(ws, t1.branch, "main", "PASS").ok
    second = gitops.merge_task(ws, t2.branch, "main", "PASS")
    assert not second.ok and second.conflicts == ["README.md"]
    gitops.remove_worktree(ws, t1.id)
    assert not w1.exists()


def test_memory_search_timeline_show(ws):
    p = WorkspacePaths(ws)
    (p.memory_log / "0007-push.md").write_text(
        "# Push notifications\n\n## What was built\nAPNs token registration in app/push.ts.\n\n"
        "## Bugs found\nToken refresh race fixed by locking.\n\n## Failed approaches\nPolling every second drained battery.\n",
        encoding="utf-8",
    )
    (p.research / "0007-apns.md").write_text("> Untrusted: summarized\n# APNs\nUse the sandbox environment for dev builds.\n", encoding="utf-8")
    send_message(p, "dev", "reviewer", "<private>secret-token-123</private> please review push", 7)
    with MemoryIndex(p) as idx:
        idx.refresh()
        hits = idx.search("token refresh")
        assert hits and hits[0].type == "bugfix"
        assert idx.search("polling", type_="failed")
        research = idx.search("sandbox")
        assert research and research[0].trust == "untrusted"
        assert not idx.search("secret-token-123")
        tl = idx.timeline(hits[0].id)
        assert any(e.id == hits[0].id for e in tl)
        full = idx.get([hits[0].id])
        assert "locking" in full[0].body


def test_memory_finds_new_file_fast(ws):
    p = WorkspacePaths(ws)
    with MemoryIndex(p) as idx:
        idx.reindex()
        (p.memory_log / "0009-fresh.md").write_text("# Fresh\n\n## Decision\nUse zustand for state.\n", encoding="utf-8")
        t = time.perf_counter()
        idx.refresh()
        hits = idx.search("zustand")
        assert hits and (time.perf_counter() - t) < 0.2


def test_reindex_from_files_alone(ws):
    p = WorkspacePaths(ws)
    with MemoryIndex(p) as idx:
        n = idx.reindex()
    p.index_db.unlink()
    with MemoryIndex(p) as idx:
        assert idx.reindex() == n
