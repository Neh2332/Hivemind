from __future__ import annotations

import base64
import difflib
import json
import os
import re
import time
from pathlib import Path

import pytest

from hivemind import hunks
from hivemind.hunks import Refusal, resolve_target, reverse, validate

FIXTURES = Path(__file__).parent / "fixtures" / "hunks"
SLOW = float(os.environ.get("HIVEMIND_PERF_SLACK", "1.0"))
HEADER = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")


def hk(lines: list[str], old_start: int = 1, new_start: int = 1) -> dict:
    old = sum(1 for x in lines if x[:1] in (" ", "-"))
    new = sum(1 for x in lines if x[:1] in (" ", "+"))
    return {"oldStart": old_start, "oldLines": old, "newStart": new_start, "newLines": new, "lines": lines}


def diff(before: str, after: str, context: int = 3) -> list[dict]:
    a = before.split("\n")[:-1]
    b = after.split("\n")[:-1]
    out: list[dict] = []
    for line in difflib.unified_diff(a, b, lineterm="", n=context):
        m = HEADER.match(line)
        if m:
            out.append({"oldStart": int(m[1]), "oldLines": int(m[2] or 1), "newStart": int(m[3]), "newLines": int(m[4] or 1), "lines": []})
        elif out:
            out[-1]["lines"].append(line)
    return out


def numbered(n: int, prefix: str = "line") -> str:
    return "".join(f"{prefix} {i}\n" for i in range(1, n + 1))


def fixture(name: str) -> dict:
    data = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
    return {
        "hunk": data["hunk"],
        "before": base64.b64decode(data["before_b64"]),
        "after": base64.b64decode(data["after_b64"]),
        "expect": base64.b64decode(data["expect_b64"]),
    }


@pytest.mark.parametrize("name", ["crlf", "mixed", "nonl_last", "nonl_add", "nonl_rm", "bom", "ff_ls", "write_update"])
def test_each_captured_hunk_reverses_to_the_before_bytes(name):
    f = fixture(name)
    got, line = reverse(f["after"], f["hunk"])
    assert got == f["expect"]
    assert line >= 1


def test_crlf_fixture_keeps_every_byte_outside_the_hunk_line():
    f = fixture("crlf")
    assert b"\r\n" in f["after"]
    got, line = reverse(f["after"], f["hunk"])
    assert got == b"one\r\ntwo\r\nthree\r\nfour\r\n" and line == 2


def test_mixed_fixture_shows_claude_code_wrote_lf_so_only_lf_comes_back():
    f = fixture("mixed")
    assert b"\r" not in f["after"] and b"\r" in f["before"]
    assert reverse(f["after"], f["hunk"])[0] == f["expect"] != f["before"]


def test_exact_position_and_line_number():
    text = numbered(20)
    h = hk([" line 9", " line 10", "-line 11", "+LINE 11", " line 12", " line 13"], 9, 9)
    after = text.replace("line 11\n", "LINE 11\n").encode()
    got, line = reverse(after, h)
    assert got == text.encode() and line == 11
    assert hunks.reverse(after, hk(["-line 11", "+LINE 11"], 11, 11))[1] == 11


def test_line_counts_the_leading_context():
    after = b"a\nb\nc\nD\ne\n"
    assert reverse(after, hk([" a", " b", " c", "-d", "+D", " e"], 1, 1))[1] == 4


def test_unique_fallback_after_lines_were_added_above():
    h = hk([" line 9", " line 10", "-line 11", "+LINE 11", " line 12"], 9, 9)
    shifted = "top\ntop 2\n" + numbered(20).replace("line 11\n", "LINE 11\n")
    got, line = reverse(shifted.encode(), h)
    assert got == ("top\ntop 2\n" + numbered(20)).encode() and line == 13


def test_two_fallback_matches_and_no_match_are_a_mismatch():
    h = hk([" x", "-a", "+b", " y"], 50, 50)
    twice = b"x\nb\ny\nmid\nx\nb\ny\n"
    with pytest.raises(ValueError, match="mismatch"):
        reverse(twice, h)
    with pytest.raises(ValueError, match="mismatch"):
        reverse(b"x\nc\ny\n", h)


def test_fallback_is_refused_for_a_one_line_new_side():
    h = hk(["-old", "+new"], 99, 99)
    with pytest.raises(ValueError, match="mismatch"):
        reverse(b"top\nnew\nbottom\n", h)
    assert reverse(b"new\nbottom\n", hk(["-old", "+new"], 1, 1))[0] == b"old\nbottom\n"


def test_fallback_is_refused_for_a_pure_deletion_outside_its_position():
    h = hk([" a", "-b", " c"], 40, 40)
    with pytest.raises(ValueError, match="mismatch"):
        reverse(b"top\na\nc\n", h)
    assert reverse(b"a\nc\n", hk([" a", "-b", " c"], 1, 1))[0] == b"a\nb\nc\n"


def test_fallback_is_refused_when_the_only_added_lines_are_blank():
    h = hk([" a", "+", " c"], 40, 40)
    with pytest.raises(ValueError, match="mismatch"):
        reverse(b"top\na\n\nc\n", h)


def test_a_repeated_block_at_the_stale_position_is_a_mismatch_for_a_pure_deletion():
    h = hk([" {", " }", " a", "-x = 1", "-b"], 1, 4)
    with pytest.raises(ValueError, match="mismatch"):
        reverse(b"t1\nt2\nt3\n{\n}\na\n{\n}\na\n", h)
    assert reverse(b"{\n}\na\n", hk([" {", " }", " a", "-x = 1", "-b"], 1, 1))[0] == b"{\n}\na\nx = 1\nb\n"


def test_a_repeated_block_at_the_stale_position_is_a_mismatch_when_lines_were_added():
    h = hk([" a", "-X", "+b"], 3, 3)
    with pytest.raises(ValueError, match="mismatch"):
        reverse(b"t\nt\na\nb\na\nb\n", h)
    assert reverse(b"a\nb\nx\n", hk([" a", "-X", "+b"], 1, 1))[0] == b"a\nX\nx\n"


def test_an_exact_match_scan_over_a_million_lines_is_fast():
    data = numbered(1_000_000, "row").encode()
    h = hk([" row 499", " row 500", "-gone"], 499, 499)
    start = time.monotonic()
    got, _ = reverse(data, h)
    assert got.count(b"gone\n") == 1
    assert time.monotonic() - start < 1.0 * SLOW


def test_an_emptied_crlf_file_is_refused_instead_of_coming_back_as_lf():
    with pytest.raises(ValueError, match="unsupported"):
        reverse(b"", hk(["-a", "-b"], 1, 1))
    nonl = "\\ No newline at end of file"
    with pytest.raises(ValueError, match="unsupported"):
        reverse(b"only", hk(["-a", nonl, "+only", nonl], 1, 1))
    assert reverse(b"x\nonly", hk([" x", "-a", nonl, "+only", nonl], 1, 1))[0] == b"x\na"


def test_crlf_file_stays_crlf_and_untouched_bytes_stay():
    before = b"one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\n"
    after = b"one\r\ntwo\r\nthree\r\nFOUR\r\nfive\r\nsix\r\nseven\r\n"
    h = hk([" two", " three", "-four", "+FOUR", " five", " six"], 2, 2)
    assert reverse(after, h)[0] == before


def test_crlf_restored_multi_line_text_uses_crlf():
    h = hk([" a", "-b", "-c", "+B", " d"], 1, 1)
    assert reverse(b"a\r\nB\r\nd\r\n", h)[0] == b"a\r\nb\r\nc\r\nd\r\n"


def test_mixed_endings_change_only_the_hunk_lines():
    after = b"one\r\ntwo\nTHREE\r\nfour\nfive\r\nsix\n"
    h = hk([" one", " two", "-three", "+THREE", " four", " five"], 1, 1)
    got, _ = reverse(after, h)
    assert got == b"one\r\ntwo\nthree\r\nfour\nfive\r\nsix\n"
    h = hk(["-b", "+B", " c"], 2, 2)
    assert reverse(b"a\nB\r\nc\nd\r\n", h)[0] == b"a\nb\r\nc\nd\r\n"


def test_form_feed_and_line_separator_in_untouched_lines_survive():
    after = "top\x0c still top\nmid mid\x0b\x1c\x85 \nA\nlast\n".encode()
    before = "top\x0c still top\nmid mid\x0b\x1c\x85 \na\nlast\n".encode()
    h = hk([" top\x0c still top", " mid mid\x0b\x1c\x85 ", "-a", "+A", " last"], 1, 1)
    assert reverse(after, h)[0] == before
    far = hk([" x", "-a", "+A", " y"], 1, 1)
    assert reverse("x\nA\ny\nz z\x0cz\n".encode(), far)[0] == "x\na\ny\nz z\x0cz\n".encode()


def test_bom_file_with_a_hunk_on_a_later_line_keeps_the_bom():
    before = b"\xef\xbb\xbf" + numbered(8).encode()
    after = before.replace(b"line 5\n", b"LINE 5\n")
    h = hk([" line 3", " line 4", "-line 5", "+LINE 5", " line 6", " line 7"], 3, 3)
    got, line = reverse(after, h)
    assert got == before and got.startswith(b"\xef\xbb\xbf") and line == 5


def test_bom_file_with_a_hunk_on_line_one_keeps_the_bom():
    f = fixture("bom")
    got, line = reverse(f["after"], f["hunk"])
    assert got.startswith(b"\xef\xbb\xbfone") and line == 1


def test_no_final_newline_hunk_that_appends_to_a_file_without_one():
    h = hk([" a", "-b", "\\ No newline at end of file", "+b", "+c"], 1, 1)
    assert reverse(b"a\nb\nc\n", h)[0] == b"a\nb"
    h = hk([" a", "-b", "\\ No newline at end of file", "+b", "+c", "\\ No newline at end of file"], 1, 1)
    assert reverse(b"a\nb\nc", h)[0] == b"a\nb"


def test_no_final_newline_state_must_match_the_file():
    f = fixture("nonl_last")
    with pytest.raises(ValueError, match="mismatch"):
        reverse(f["after"] + b"\n", f["hunk"])
    f = fixture("nonl_add")
    with pytest.raises(ValueError, match="mismatch"):
        reverse(f["after"][:-1], f["hunk"])


def test_marker_hunks_refuse_when_more_lines_follow_the_span():
    f = fixture("nonl_add")
    with pytest.raises(ValueError, match="mismatch"):
        reverse(f["after"] + b"four\n", f["hunk"])


def test_span_that_reaches_the_end_of_a_file_without_a_newline_needs_a_marker():
    h = hk([" a", "-b", "+B"], 1, 1)
    with pytest.raises(ValueError, match="mismatch"):
        reverse(b"a\nB", h)


def test_empty_new_side_on_a_non_empty_file_is_a_mismatch():
    h = hk(["-a", "-b"], 1, 1)
    with pytest.raises(ValueError, match="mismatch"):
        reverse(b"x\n", h)
    with pytest.raises(ValueError, match="unsupported"):
        reverse(b"", h)


def test_validate_rejects_bad_hunks():
    good = hk([" a", "-b", "+c"])
    assert validate(good)["lead"] == 1
    with pytest.raises(ValueError):
        validate(hk([" a", " b"]))
    with pytest.raises(ValueError):
        validate(hk(["-a", "+a"]))
    with pytest.raises(ValueError):
        validate({**good, "oldLines": 9})
    with pytest.raises(ValueError):
        validate({**good, "newLines": 1})
    for bad in (["x line"], [""], ["-a", "?b"], ["\\ no newline"], ["-a", "\\ x", "\\ x"], ["-a", "\\ x", " c"], [" a", "\\ x", "-b"]):
        with pytest.raises(ValueError):
            validate(hk(bad))
    with pytest.raises(ValueError):
        validate({**good, "lines": []})
    with pytest.raises(ValueError):
        validate({**good, "lines": [" a", 5]})
    with pytest.raises(ValueError):
        validate({**good, "oldStart": True})
    with pytest.raises(ValueError):
        validate({**good, "newStart": -1})
    with pytest.raises(ValueError):
        validate({**good, "oldLines": 10_000_001})
    with pytest.raises(ValueError):
        validate([])


def test_validate_caps_the_line_count_at_5000():
    ok = hk(["-x"] + [" c"] * 4999)
    assert validate(ok)
    with pytest.raises(ValueError):
        validate(hk(["-x"] + [" c"] * 5000))


def edits_in_sequence():
    original = numbered(12)
    a = original.replace("line 3\n", "A3\n")
    b = a.replace("line 5\n", "B5\n")
    return original, a, b, diff(original, a)[0], diff(a, b)[0]


def test_older_edit_cannot_be_undone_over_a_newer_one_then_both_undo_in_order():
    original, a, b, hunk_a, hunk_b = edits_in_sequence()
    with pytest.raises(ValueError, match="mismatch"):
        reverse(b.encode(), hunk_a)
    middle, _ = reverse(b.encode(), hunk_b)
    assert middle == a.encode()
    assert reverse(middle, hunk_a)[0] == original.encode()


def test_two_hunks_of_one_replace_all_reverse_in_either_order():
    original = "".join(f"row {i}\n" for i in range(1, 41)).replace("row 5\n", "x\n").replace("row 35\n", "x\n")
    after = original.replace("x\n", "y1\ny2\n")
    first, second = diff(original, after)
    assert reverse(reverse(after.encode(), first)[0], second)[0] == original.encode()
    assert reverse(reverse(after.encode(), second)[0], first)[0] == original.encode()


def test_a_large_non_matching_hunk_search_is_fast():
    data = numbered(1_000_000, "row").encode()
    h = hk([" zzz", " yyy", "-aaa", "+bbb"], 500, 500)
    start = time.monotonic()
    with pytest.raises(ValueError, match="mismatch"):
        reverse(data, h)
    assert time.monotonic() - start < 1.0 * SLOW


def test_a_search_where_every_line_starts_like_the_hunk_is_fast():
    data = numbered(1_000_000, "row").encode()
    h = hk([" row", " rowz", "-aaa", "+bbb"], 500, 500)
    start = time.monotonic()
    with pytest.raises(ValueError, match="mismatch"):
        reverse(data, h)
    assert time.monotonic() - start < 1.0 * SLOW


def test_a_long_line_comes_back_in_full():
    long = "x" * 3000
    after = b"head\nnew\ntail\n"
    h = hk([" head", f"-{long}", "+new", " tail"], 1, 1)
    got, _ = reverse(after, h)
    assert got == f"head\n{long}\ntail\n".encode()


@pytest.mark.parametrize("data", [b"a\0b\nc\n", b"\xff\xfe\nc\n"])
def test_nul_and_invalid_utf8_are_unsupported(data):
    with pytest.raises(ValueError, match="unsupported"):
        reverse(data, hk([" a", "-b", "+c"]))


def test_a_mismatch_leaves_the_input_bytes_unchanged():
    data = bytearray(b"x\nc\ny\n")
    snapshot = bytes(data)
    with pytest.raises(ValueError):
        reverse(bytes(data), hk([" x", "-a", "+b", " y"], 1, 1))
    assert bytes(data) == snapshot


def reserved(part: str) -> bool:
    return part.split(".")[0].strip().lower() in {"con", "nul", "aux"}


def test_resolve_target_accepts_a_file_inside_the_workspace(tmp_path):
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "a.py").write_text("x", encoding="utf-8")
    target, rel = resolve_target(tmp_path, str(tmp_path / "src" / "a.py"), reserved)
    assert target == (tmp_path / "src" / "a.py").resolve() and rel == "src/a.py"
    assert resolve_target(tmp_path, "src/a.py", reserved)[1] == "src/a.py"


@pytest.mark.parametrize(
    "name, status",
    [
        ("../outside.txt", 403),
        (".git/config", 403),
        (".hivemind/x.json", 403),
        ("src/../.git/config", 403),
        ("a.txt:ads", 422),
        ("con.txt", 422),
        ("shot.png", 422),
        ("doc.pdf", 422),
        ("a\0b.txt", 422),
        ("", 422),
    ],
)
def test_resolve_target_refusals(tmp_path, name, status):
    with pytest.raises(Refusal) as e:
        resolve_target(tmp_path, name, reserved)
    assert e.value.status == status


def test_resolve_target_refuses_an_absolute_path_outside(tmp_path):
    root = tmp_path / "ws"
    root.mkdir()
    other = tmp_path / "other.txt"
    other.write_text("x", encoding="utf-8")
    with pytest.raises(Refusal) as e:
        resolve_target(root, str(other), reserved)
    assert e.value.status == 403


def test_resolve_target_checks_the_resolved_path_through_a_symlink(tmp_path):
    root = tmp_path / "ws"
    (root / ".git").mkdir(parents=True)
    (root / ".git" / "config").write_text("x", encoding="utf-8")
    outside = tmp_path / "out"
    outside.mkdir()
    (outside / "f.txt").write_text("x", encoding="utf-8")
    try:
        (root / "to_git").symlink_to(root / ".git", target_is_directory=True)
        (root / "to_out").symlink_to(outside, target_is_directory=True)
    except OSError:
        pytest.skip("symlinks are not allowed here")
    with pytest.raises(Refusal) as e:
        resolve_target(root, "to_git/config", reserved)
    assert e.value.status == 403
    with pytest.raises(Refusal) as e:
        resolve_target(root, "to_out/f.txt", reserved)
    assert e.value.status == 403
