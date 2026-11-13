from __future__ import annotations

import json
import threading

import pytest

from hivemind import filelock, hook, securitylog


def make_hm(tmp_path):
    hm = tmp_path / ".hivemind"
    hm.mkdir()
    return hm


def line(i: int, source: str = "") -> str:
    entry = {"ts": f"2026-11-11T10:{i // 60:02d}:{i % 60:02d}Z", "source": source or f"src{i}", "n": i, "status": "open"}
    return json.dumps(entry) + "\n"


def seed(hm, count: int, source: str = "") -> list[str]:
    (hm / "security.jsonl").write_text("".join(line(i, source) for i in range(count)), encoding="utf-8")
    return [e["id"] for e in securitylog.load(hm)]


def test_ids_are_stable_and_match_the_pattern(tmp_path):
    hm = make_hm(tmp_path)
    ids = seed(hm, 3)
    assert len(set(ids)) == 3
    assert all(securitylog.ID_RE.match(i) for i in ids)
    assert ids == [e["id"] for e in securitylog.load(hm)]
    assert ids[0].startswith("20261111T100000Z-")
    assert securitylog.entry_id('{"a": 1}\n', "") == securitylog.entry_id('{"a": 1}', "")
    assert securitylog.ID_RE.match(securitylog.entry_id("x", ""))
    assert securitylog.ID_RE.match(securitylog.entry_id("x", "!!!" + "a" * 50))


def test_identical_lines_share_an_id(tmp_path):
    hm = make_hm(tmp_path)
    text = line(1)
    (hm / "security.jsonl").write_text(text + text, encoding="utf-8")
    a, b = securitylog.load(hm)
    assert a["id"] == b["id"]


def test_load_skips_blank_bad_and_non_dict_lines(tmp_path):
    hm = make_hm(tmp_path)
    (hm / "security.jsonl").write_text("\n{not json\n[1, 2]\n" + line(1) + "   \n", encoding="utf-8")
    entries = securitylog.load(hm)
    assert len(entries) == 1 and entries[0]["n"] == 1


def test_load_without_a_log_is_empty(tmp_path):
    assert securitylog.load(make_hm(tmp_path)) == []


def test_resolution_merges_on_load(tmp_path):
    hm = make_hm(tmp_path)
    ids = seed(hm, 3)
    securitylog.resolve(hm, [ids[1]], "dismissed", source="src1")
    got = {e["n"]: e["status"] for e in securitylog.load(hm)}
    assert got == {0: "open", 1: "dismissed", 2: "open"}
    stored = json.loads((hm / securitylog.RESOLVED_NAME).read_text(encoding="utf-8"))
    assert stored["v"] == 1
    assert stored["resolved"][ids[1]]["status"] == "dismissed"
    assert stored["resolved"][ids[1]]["source"] == "src1"
    securitylog.resolve(hm, [ids[1], ids[2]], "quarantined")
    got = {e["n"]: e["status"] for e in securitylog.load(hm)}
    assert got == {0: "open", 1: "quarantined", 2: "quarantined"}


@pytest.mark.parametrize("content", [
    "[]",
    '{"v": 2, "resolved": {}}',
    '{"v": 1, "resolved": []}',
    "not json",
    '{"v": 1, "resolved": {"bad id": {"status": "dismissed"}}}',
    '{"v": 1, "resolved": {"20261111T100000Z-0123456789abcdef": {"status": "weird"}}}',
    '{"v": 1, "resolved": {"20261111T100000Z-0123456789abcdef": "dismissed"}}',
])
def test_bad_resolved_file_is_ignored(tmp_path, content):
    hm = make_hm(tmp_path)
    seed(hm, 2)
    (hm / securitylog.RESOLVED_NAME).write_text(content, encoding="utf-8")
    assert securitylog.load_resolved(hm) == {}
    assert [e["status"] for e in securitylog.load(hm)] == ["open", "open"]


def test_resolve_rejects_bad_status_and_ids(tmp_path):
    hm = make_hm(tmp_path)
    ids = seed(hm, 1)
    with pytest.raises(ValueError):
        securitylog.resolve(hm, ids, "open")
    with pytest.raises(ValueError):
        securitylog.resolve(hm, ["../x"], "dismissed")
    assert not (hm / securitylog.RESOLVED_NAME).exists()


def test_resolve_reports_a_busy_lock(tmp_path):
    hm = make_hm(tmp_path)
    ids = seed(hm, 1)
    with filelock.workspace_lock(tmp_path, "security", 1.0):
        other: list[BaseException] = []

        def attempt():
            try:
                securitylog.resolve(hm, ids, "dismissed", timeout=0.1)
            except BaseException as exc:
                other.append(exc)

        t = threading.Thread(target=attempt)
        t.start()
        t.join(5)
    assert len(other) == 1 and isinstance(other[0], filelock.LockBusy)


def test_resolve_while_the_hook_appends_keeps_every_line(tmp_path):
    hm = make_hm(tmp_path)
    log = hm / "security.jsonl"
    ids = seed(hm, 50)
    extra = [json.dumps({"ts": "2026-11-12T00:00:00Z", "source": "late", "n": 1000 + i, "status": "open"}) + "\n" for i in range(200)]

    def appender():
        for text in extra:
            hook.append(log, text)

    t = threading.Thread(target=appender)
    t.start()
    for i in ids:
        securitylog.resolve(hm, [i], "dismissed")
    t.join(30)
    lines = log.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 250
    assert [json.loads(x)["n"] for x in lines[50:]] == [1000 + i for i in range(200)]
    entries = securitylog.load(hm)
    assert all(e["status"] == "dismissed" for e in entries[:50])
    assert all(e["status"] == "open" for e in entries[50:])


def test_resolutions_survive_a_truncated_log(tmp_path):
    hm = make_hm(tmp_path)
    ids = seed(hm, 4)
    securitylog.resolve(hm, ids[1:], "dismissed")
    log = hm / "security.jsonl"
    log.write_text("".join(log.read_text(encoding="utf-8").splitlines(keepends=True)[1:]), encoding="utf-8")
    got = [(e["n"], e["status"]) for e in securitylog.load(hm)]
    assert got == [(1, "dismissed"), (2, "dismissed"), (3, "dismissed")]


def test_prune_drops_ids_no_longer_in_the_log(tmp_path):
    hm = make_hm(tmp_path)
    ids = seed(hm, 3)
    securitylog.resolve(hm, ids, "dismissed")
    log = hm / "security.jsonl"
    log.write_text("".join(log.read_text(encoding="utf-8").splitlines(keepends=True)[1:]), encoding="utf-8")
    securitylog.resolve(hm, [ids[1]], "quarantined")
    kept = securitylog.load_resolved(hm)
    assert ids[0] not in kept
    assert kept[ids[1]]["status"] == "quarantined"
    assert kept[ids[2]]["status"] == "dismissed"
