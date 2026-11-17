from __future__ import annotations

import json

import pytest

from hivemind import ghclient


def section(path: str, added: int, removed: int = 0, extra: list[str] | None = None) -> str:
    lines = [f"diff --git a/{path} b/{path}", f"--- a/{path}", f"+++ b/{path}", f"@@ -1,{removed} +1,{added} @@"]
    lines += [f"-old{i}" for i in range(removed)] + (extra or []) + [f"+new{i}" for i in range(added)]
    return "\n".join(lines) + "\n"


def test_split_diff_counts_changes_after_the_first_hunk():
    text = section("a.py", 2, 1, extra=["--- a dashed line"]) + section("b.py", 1)
    diff, files, total = ghclient.split_diff(text)
    assert diff == text
    assert total == 2
    assert files == [
        {"path": "a.py", "added": 2, "removed": 2, "binary": False, "shown": True},
        {"path": "b.py", "added": 1, "removed": 0, "binary": False, "shown": True},
    ]


def test_split_diff_marks_binary_files():
    text = "diff --git a/i.png b/i.png\nindex 1..2 100644\nBinary files a/i.png and b/i.png differ\n" + section("a.py", 1)
    _diff, files, total = ghclient.split_diff(text)
    assert total == 2
    assert files[0] == {"path": "i.png", "added": 0, "removed": 0, "binary": True, "shown": True}
    assert files[1]["binary"] is False


def test_split_diff_keys_a_path_with_spaces_by_its_second_group():
    _diff, files, _total = ghclient.split_diff(section("my file.txt", 1))
    assert files[0]["path"] == "my file.txt"


def quoted_section(added: int = 1) -> str:
    lines = ['diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"']
    lines += ['--- "a/caf\\303\\251.txt"', '+++ "b/caf\\303\\251.txt"', f"@@ -1,0 +1,{added} @@"]
    return "\n".join(lines + [f"+new{i}" for i in range(added)]) + "\n"


def test_split_diff_reads_a_quoted_non_ascii_path_as_its_own_file():
    _diff, files, total = ghclient.split_diff(quoted_section() + section("plain.txt", 1))
    assert total == 2
    assert [f["path"] for f in files] == ["caf\u00e9.txt", "plain.txt"]
    assert files[0]["added"] == 1 and files[1]["added"] == 1


def test_split_diff_reads_a_quoted_path_after_a_plain_one():
    _diff, files, total = ghclient.split_diff(section("plain.txt", 1) + quoted_section(2))
    assert total == 2
    assert [(f["path"], f["added"]) for f in files] == [("plain.txt", 1), ("caf\u00e9.txt", 2)]


@pytest.mark.parametrize(
    ("quoted", "path"),
    [
        ("caf\\303\\251", "caf\u00e9"),
        ('a\\tb\\\\c\\"d', 'a\tb\\c"d'),
        ("\\346\\227\\245\\346\\234\\254", "\u65e5\u672c"),
        ("plain \u00e9", "plain \u00e9"),
    ],
)
def test_unquote_path(quoted, path):
    assert ghclient.unquote_path(quoted) == path


def test_split_diff_clips_each_file_with_a_footer():
    text = section("big.txt", 2500)
    diff, files, total = ghclient.split_diff(text)
    lines = diff.splitlines()
    assert len(lines) == 2001
    assert lines[-1] == "... 504 more lines not shown"
    assert files[0]["added"] == 2500 and files[0]["shown"] is True and total == 1


def test_split_diff_stops_at_the_file_budget():
    text = "".join(section(f"f{i}.txt", 6) for i in range(5))
    diff, files, total = ghclient.split_diff(text, max_files=3)
    assert [f["shown"] for f in files] == [True, True, True, False, False]
    assert total == 5
    assert "f2.txt" in diff and "f3.txt" not in diff


def test_split_diff_stops_at_the_line_budget():
    text = "".join(section(f"f{i}.txt", 10) for i in range(4))
    diff, files, total = ghclient.split_diff(text, max_lines=20)
    assert [f["shown"] for f in files] == [True, False, False, False]
    assert total == 4
    assert len(diff.splitlines()) == 14


def test_split_diff_of_nothing():
    assert ghclient.split_diff("") == ("", [], 0)


@pytest.mark.parametrize("output, sentence", [
    ("HTTP 403: API rate limit exceeded for user ID 1.", "GitHub's rate limit was reached. Try again in a few minutes."),
    ("error connecting to api.github.com", "Couldn't reach GitHub. Check your internet connection and try again."),
    ("dial tcp: no such host", "Couldn't reach GitHub. Check your internet connection and try again."),
    ("Post: connection refused", "Couldn't reach GitHub. Check your internet connection and try again."),
    ("net/http: TLS handshake timeout", "Couldn't reach GitHub. Check your internet connection and try again."),
    ("could not resolve host: github.com", "Couldn't reach GitHub. Check your internet connection and try again."),
    ("context deadline: timed out", "Couldn't reach GitHub. Check your internet connection and try again."),
    ("To log in, run: gh auth login", "gh isn't signed in to GitHub. Link GitHub again from the GitHub view."),
    ("You are not logged in", "gh isn't signed in to GitHub. Link GitHub again from the GitHub view."),
    ("HTTP 401: Bad credentials", "gh isn't signed in to GitHub. Link GitHub again from the GitHub view."),
    ("no git remotes found", "This workspace has no GitHub remote."),
    ("none of the git remotes configured for this repository point to a known GitHub host", "This workspace has no GitHub remote."),
    ("Run gh repo set-default to pick one", "gh doesn't know which repository to use. Ask Claude to run gh repo set-default in this folder."),
])
def test_explain_adds_one_sentence_before_gh_text(output, sentence):
    assert ghclient.explain(ghclient.Result(False, "gh x", output)) == f"{sentence}\n\n{output}"


def test_explain_leaves_unmatched_text_alone_and_cuts_long_text():
    assert ghclient.explain(ghclient.Result(False, "gh x", "GraphQL: something odd")) == "GraphQL: something odd"
    long = "x" * 9000
    assert ghclient.explain(ghclient.Result(False, "gh x", long)) == "x" * 4000
    assert ghclient.explain(ghclient.Result(False, "gh x", "")) == "Failed."


@pytest.mark.parametrize("name", ["ui", "good first issue", "a" * 50, "bug/ui", "é"])
def test_label_ok_accepts(name):
    assert ghclient.label_ok(name)


@pytest.mark.parametrize("name", ["", "a,b", "a" * 51, "x\ny", "x\x00", "x\x7f"])
def test_label_ok_refuses(name):
    assert not ghclient.label_ok(name)


@pytest.mark.parametrize("name", ["bob", "Bob-1", "a", "org/team", "org/team.name_1", "a" * 39])
def test_reviewer_re_accepts(name):
    assert ghclient.REVIEWER_RE.match(name)


@pytest.mark.parametrize("name", ["", "bad user!", "-bob", "bob\n", "a" * 40, "org/", "org/te am", "a,b", "org/team/x"])
def test_reviewer_re_refuses(name):
    assert not ghclient.REVIEWER_RE.match(name)


def test_gh_stdin_reaches_the_program_byte_exact(tmp_path, monkeypatch):
    log = tmp_path / "gh.log"
    monkeypatch.setenv("FAKE_GH_LOG", str(log))
    body = "line one\nline two é 日本\n"
    res = ghclient.gh(None, "pr", "comment", "7", "--body-file", "-", stdin=body)
    assert res.ok
    rows = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
    assert rows[0] == ["pr", "comment", "7", "--body-file", "-"]
    assert rows[1] == ["<stdin>", body]
    assert "\r" not in rows[1][1]


def test_gh_without_stdin_gives_no_input(tmp_path, monkeypatch):
    log = tmp_path / "gh.log"
    monkeypatch.setenv("FAKE_GH_LOG", str(log))
    assert ghclient.gh(None, "auth", "status").ok
    assert len(log.read_text(encoding="utf-8").splitlines()) == 1


def test_gh_decodes_non_ascii_output():
    res = ghclient.gh(None, "auth", "status")
    assert "✓" in res.output


def test_pr_edit_only_reads_stdin_for_a_body(tmp_path, monkeypatch):
    log = tmp_path / "gh.log"
    monkeypatch.setenv("FAKE_GH_LOG", str(log))
    ghclient.pr_edit(None, 7, title="T")
    rows = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
    assert rows == [["pr", "edit", "7", "--title", "T"]]


def test_pr_merge_refuses_a_bad_match_head():
    res = ghclient.pr_merge(None, 7, "squash", False, "abc")
    assert not res.ok and "commit" in res.output.lower()
