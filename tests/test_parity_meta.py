from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

TESTS = Path(__file__).parent
DESKTOP_TESTS = TESTS.parent / "desktop" / "src" / "test"
LEDGER = TESTS / "fixtures" / "parity.json"
LAYER_FILES = {"py": TESTS / "test_parity_server.py", "pty": TESTS / "test_parity_pty.py"}
STATES = {"planned", "covered", "na"}
EXPECTED_IDS = [f"P{n:02d}" for n in range(1, 86)]
PY_NAME = re.compile(r"^\s*(?:async\s+)?def test_(P\d\d)_", re.M)
UI_NAME = re.compile(r'\bit\("(P\d\d) ')


def ids_in(layer: str, sources: dict[str, str]) -> set[str]:
    if layer == "ui":
        return {m for text in sources["ui"] for m in UI_NAME.findall(text)}
    return set(PY_NAME.findall(sources[layer]))


def read_sources() -> dict:
    return {
        "py": LAYER_FILES["py"].read_text(encoding="utf-8"),
        "pty": LAYER_FILES["pty"].read_text(encoding="utf-8"),
        "ui": [p.read_text(encoding="utf-8") for p in sorted(DESKTOP_TESTS.glob("*.test.tsx"))],
    }


def problems(rows: list[dict], sources: dict) -> list[str]:
    found = []
    ids = [r["id"] for r in rows]
    if ids != EXPECTED_IDS:
        found.append(f"ids are not exactly P01 to P85 in order: {sorted(set(EXPECTED_IDS) ^ set(ids))}")
    have = {layer: ids_in(layer, sources) for layer in ("py", "pty", "ui")}
    for row in rows:
        if row["state"] not in STATES:
            found.append(f"{row['id']} has the unknown state {row['state']}")
        if row["state"] == "na" and row["layers"]:
            found.append(f"{row['id']} is na but lists layers")
        if row["state"] == "covered" and not row["layers"]:
            found.append(f"{row['id']} is covered but lists no layer")
        for layer in row["layers"]:
            if layer not in have:
                found.append(f"{row['id']} names the unknown layer {layer}")
            elif row["state"] == "covered" and row["id"] not in have[layer]:
                found.append(f"{row['id']} is covered but has no {layer} test")
    for layer, names in have.items():
        for stray in sorted(names - set(ids)):
            found.append(f"a {layer} test names {stray}, which is not in the ledger")
    return found


def load() -> list[dict]:
    return json.loads(LEDGER.read_text(encoding="utf-8"))


def test_ledger_is_complete_and_every_covered_row_has_its_tests():
    assert problems(load(), read_sources()) == []


def test_ledger_rows_have_a_title_and_known_layers():
    for row in load():
        assert set(row) == {"id", "title", "layers", "state"} and row["title"].strip()
        assert set(row["layers"]) <= {"py", "pty", "ui"}


def test_meta_check_fails_when_a_covered_row_loses_its_test():
    rows = load()
    sources = read_sources()
    sources["py"] = sources["py"].replace("def test_P13_", "def test_renamed_")
    assert any("P13 is covered but has no py test" in p for p in problems(rows, sources))


def test_meta_check_fails_on_a_missing_ui_name_a_stray_id_and_a_short_ledger():
    rows = load()
    sources = read_sources()
    sources["ui"] = [text.replace('it("P04 ', 'it("renamed ') for text in sources["ui"]]
    assert any("P04 is covered but has no ui test" in p for p in problems(rows, sources))
    assert any("P85" in p for p in problems(rows[:-1], read_sources()))
    sources = read_sources()
    sources["pty"] += "\n\ndef test_P99_stray():\n    pass\n"
    assert any("P99" in p for p in problems(rows, sources))


def test_planned_rows_need_no_test_yet():
    rows = [{**r, "state": "planned"} for r in load()]
    assert problems(rows, {"py": "", "pty": "", "ui": []}) == []


@pytest.mark.parametrize("row", [r for r in load() if r["state"] == "na"], ids=lambda r: r["id"])
def test_na_rows_are_only_the_removed_upstream_feature(row):
    assert row["id"] == "P55"
