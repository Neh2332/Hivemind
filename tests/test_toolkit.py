from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

from hivemind import paths, toolkit

IDS = ["git", "claude", "uv", "node", "gh", "serena", "context7", "playwright", "ponytail", "beads", "bmad", "gelato"]


def fake_which(monkeypatch, tmp_path, present=("git", "claude", "uvx", "npx", "gh", "uv", "node")):
    real = paths.safe_which
    bindir = tmp_path / "bin"
    bindir.mkdir(exist_ok=True)
    found = {}
    for name in present:
        p = bindir / f"{name}.py"
        p.write_text(f"print('{name} version 1.2.3')\n", encoding="utf-8")
        found[name] = str(p)
    names = {"git", "claude", "uvx", "npx", "gh", "uv", "node", "bd"}
    monkeypatch.setattr(paths, "safe_which", lambda n: found.get(n) if n in names else real(n))
    return found


def rows_by_id(root, **kw):
    return {r["id"]: r for r in toolkit.status(root, **kw)}


def test_rows_in_contract_order_with_every_field(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    rows = toolkit.status(tmp_path)
    assert [r["id"] for r in rows] == IDS
    for r in rows:
        assert set(r) == {"id", "label", "purpose", "state", "version", "detail", "installable", "toggle", "enabled", "optional"}
        assert r["state"] in ("ready", "missing", "needs sign-in", "off")
        assert r["toggle"] == (r["id"] in toolkit.TOGGLES)
        assert (r["enabled"] is None) == (not r["toggle"])


def test_states_follow_detection(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    rows = rows_by_id(tmp_path)
    for tid in ("git", "claude", "uv", "node", "gh", "serena", "context7", "playwright"):
        assert rows[tid]["state"] == "ready", tid
    assert rows["git"]["version"] == "1.2.3"
    assert rows["ponytail"]["state"] == "missing"
    assert rows["bmad"]["state"] == "missing"
    assert rows["beads"]["state"] == "ready" and rows["beads"]["detail"] == "Not set up here yet."
    (tmp_path / ".beads").mkdir()
    (tmp_path / "_bmad").mkdir()
    rows = rows_by_id(tmp_path)
    assert rows["beads"]["detail"] == "" and rows["bmad"]["state"] == "ready"


def test_runners_missing(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path, present=("git",))
    monkeypatch.delenv("HIVEMIND_BD")
    rows = rows_by_id(tmp_path)
    assert rows["serena"]["state"] == "missing" and "uv" in rows["serena"]["detail"]
    assert rows["context7"]["state"] == rows["playwright"]["state"] == "missing"
    assert "Node" in rows["playwright"]["detail"]
    assert rows["claude"]["state"] == "missing" and toolkit.SETUP_URL in rows["claude"]["detail"]
    assert rows["beads"]["state"] == "missing"


def test_gh_needs_sign_in(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    assert rows_by_id(tmp_path, gh_signed_in=False)["gh"]["state"] == "needs sign-in"
    assert rows_by_id(tmp_path, gh_signed_in=True)["gh"]["state"] == "ready"
    assert rows_by_id(tmp_path, gh_signed_in=None)["gh"]["state"] == "ready"


def test_ponytail_detected_from_installed_plugins(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    home = Path(os.environ["CLAUDE_CONFIG_DIR"]) / "plugins"
    home.mkdir(parents=True)
    (home / "installed_plugins.json").write_text(json.dumps({"version": 2, "plugins": {"other@x": []}}), encoding="utf-8")
    assert rows_by_id(tmp_path)["ponytail"]["state"] == "missing"
    data = {"version": 2, "plugins": {"ponytail@ponytail": [{"scope": "user", "version": "5.3.3"}]}}
    (home / "installed_plugins.json").write_text(json.dumps(data), encoding="utf-8")
    row = rows_by_id(tmp_path)["ponytail"]
    assert row["state"] == "ready" and row["version"] == "5.3.3"
    (home / "installed_plugins.json").write_text("{broken", encoding="utf-8")
    assert rows_by_id(tmp_path)["ponytail"]["state"] == "missing"


def write_gelato_plugins(plugins):
    home = Path(os.environ["CLAUDE_CONFIG_DIR"]) / "plugins"
    home.mkdir(parents=True, exist_ok=True)
    (home / "installed_plugins.json").write_text(json.dumps({"version": 2, "plugins": plugins}), encoding="utf-8")


def write_settings(root, data):
    (root / ".hivemind").mkdir(exist_ok=True)
    (root / ".hivemind" / "toolkit.json").write_text(json.dumps(data), encoding="utf-8")


def read_settings(root):
    return json.loads((root / ".hivemind" / "toolkit.json").read_text(encoding="utf-8"))


def test_gelato_is_on_by_default_and_last(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    assert toolkit.TOGGLES[-1] == "gelato" and toolkit.OPTIONAL == ("gelato",)
    assert not hasattr(toolkit, "DEFAULT_OFF")
    tool = toolkit.TOOLS[-1]
    assert tool["id"] == "gelato" and tool["label"] == "Gelato"
    assert tool["purpose"] == "Drive the Gelato Connect skills from a Hivemind section."
    assert toolkit.load_settings(tmp_path)["enabled"]["gelato"] is True
    row = rows_by_id(tmp_path)["gelato"]
    assert row["state"] == "missing" and row["toggle"] is True and row["enabled"] is True
    write_settings(tmp_path, {"enabled": {"gelato": "yes"}, "toggles_version": 2})
    assert toolkit.load_settings(tmp_path)["enabled"]["gelato"] is True


def test_missing_gelato_does_not_count_as_missing(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    rows = toolkit.status(tmp_path)
    gelato = {r["id"]: r for r in rows}["gelato"]
    assert gelato["state"] == "missing" and gelato["detail"] == toolkit.GELATO_HINT
    assert toolkit.summary(rows) == {"ready": len(rows) - 3, "missing": 2}


def test_saved_gelato_false_stays_off(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    write_gelato_plugins({"gelato-connect-apis@gelato-connect": [{"version": "1.12.0"}]})
    toolkit.set_enabled(tmp_path, "gelato", False)
    assert toolkit.load_settings(tmp_path)["enabled"]["gelato"] is False
    assert rows_by_id(tmp_path)["gelato"]["state"] == "off"
    assert "Gelato" not in toolkit.instructions(tmp_path)
    toolkit.set_enabled(tmp_path, "serena", False)
    assert toolkit.load_settings(tmp_path)["enabled"]["gelato"] is False


def test_materialized_gelato_false_from_old_default_turns_on(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    write_settings(tmp_path, {"enabled": {"serena": False, "context7": True, "gelato": False}})
    enabled = toolkit.load_settings(tmp_path)["enabled"]
    assert enabled["gelato"] is True and enabled["serena"] is False and enabled["context7"] is True


def test_explicit_gelato_false_with_version_2_stays_off(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    write_settings(tmp_path, {"enabled": {"gelato": False}, "toggles_version": 2})
    assert toolkit.load_settings(tmp_path)["enabled"]["gelato"] is False
    write_settings(tmp_path, {"enabled": {"gelato": True}, "toggles_version": 1})
    assert toolkit.load_settings(tmp_path)["enabled"]["gelato"] is True
    write_settings(tmp_path, {"enabled": {"gelato": False}, "toggles_version": "2"})
    assert toolkit.load_settings(tmp_path)["enabled"]["gelato"] is True


def test_set_enabled_writes_only_its_key(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    toolkit.set_enabled(tmp_path, "serena", False)
    assert read_settings(tmp_path) == {"enabled": {"serena": False}, "toggles_version": 2}
    toolkit.set_enabled(tmp_path, "gelato", True)
    assert read_settings(tmp_path) == {"enabled": {"serena": False, "gelato": True}, "toggles_version": 2}


def test_set_enabled_on_old_file_drops_materialized_gelato_false(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    old = {t: t != "gelato" for t in toolkit.TOGGLES}
    write_settings(tmp_path, {"enabled": old, "provisioned": {"mcp_hash": "abc", "at": "x"}, "extra": 1})
    toolkit.set_enabled(tmp_path, "context7", False)
    data = read_settings(tmp_path)
    assert "gelato" not in data["enabled"] and data["enabled"]["context7"] is False and data["enabled"]["serena"] is True
    assert data["provisioned"] == {"mcp_hash": "abc", "at": "x"} and data["extra"] == 1 and data["toggles_version"] == 2
    assert toolkit.load_settings(tmp_path)["enabled"]["gelato"] is True


def test_set_enabled_stamps_toggles_version_2(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    assert toolkit.TOGGLES_VERSION == 2
    write_settings(tmp_path, {"enabled": "broken", "toggles_version": 1})
    toolkit.set_enabled(tmp_path, "bmad", True)
    assert read_settings(tmp_path) == {"enabled": {"bmad": True}, "toggles_version": 2}


def test_gelato_row_is_marked_optional(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    rows = rows_by_id(tmp_path)
    assert rows["gelato"]["optional"] is True
    assert all(r["optional"] is False for tid, r in rows.items() if tid != "gelato")
    toolkit.set_enabled(tmp_path, "gelato", False)
    assert rows_by_id(tmp_path)["gelato"]["optional"] is True


def test_gelato_switch_round_trip(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    toolkit.set_enabled(tmp_path, "gelato", True)
    assert toolkit.load_settings(tmp_path)["enabled"]["gelato"] is True
    assert rows_by_id(tmp_path)["gelato"]["enabled"] is True
    toolkit.set_enabled(tmp_path, "gelato", False)
    assert toolkit.load_settings(tmp_path)["enabled"]["gelato"] is False
    assert rows_by_id(tmp_path)["gelato"]["state"] == "off"


def test_gelato_ready_with_version_or_missing(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    row = rows_by_id(tmp_path)["gelato"]
    assert row["state"] == "missing" and row["detail"] == toolkit.GELATO_HINT and row["installable"] is False
    assert "/plugin" in row["detail"] and "Skills view" in row["detail"]
    write_gelato_plugins({"gelato-connect-setup@gelato-connect-skills": [{"version": "0.1.4"}], "gelato-connect-apis-x@m": [{"version": "9"}]})
    assert rows_by_id(tmp_path)["gelato"]["state"] == "missing"
    write_gelato_plugins({"gelato-connect-apis@gelato-connect": [{"scope": "user", "version": "1.12.0"}]})
    row = rows_by_id(tmp_path)["gelato"]
    assert row["state"] == "ready" and row["version"] == "1.12.0" and row["detail"] == ""
    toolkit.set_enabled(tmp_path, "gelato", False)
    assert rows_by_id(tmp_path)["gelato"]["state"] == "off"


def test_gelato_instruction_only_when_on_and_ready(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    write_gelato_plugins({"gelato-connect-apis@gelato-connect": [{"version": "1.12.0"}]})
    lines = toolkit.instructions(tmp_path).splitlines()
    assert lines[-1] == "- " + toolkit.INSTRUCTIONS["gelato"] and "Hivemind Gelato station" in lines[-1]
    assert ".hivemind/gelato/contract.md" in lines[-1] and "confirmed draft" in lines[-1]
    toolkit.set_enabled(tmp_path, "gelato", False)
    assert "Gelato" not in toolkit.instructions(tmp_path)
    toolkit.set_enabled(tmp_path, "gelato", True)
    assert toolkit.instructions(tmp_path).splitlines()[-1] == "- " + toolkit.INSTRUCTIONS["gelato"]
    write_gelato_plugins({})
    assert "Gelato" not in toolkit.instructions(tmp_path)


def test_switches(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    assert toolkit.load_settings(tmp_path)["enabled"] == {t: True for t in toolkit.TOGGLES}
    toolkit.set_enabled(tmp_path, "playwright", False)
    row = rows_by_id(tmp_path)["playwright"]
    assert row["state"] == "off" and row["enabled"] is False
    data = json.loads((tmp_path / ".hivemind" / "toolkit.json").read_text(encoding="utf-8"))
    assert data["enabled"]["playwright"] is False
    with pytest.raises(ValueError):
        toolkit.set_enabled(tmp_path, "git", False)
    (tmp_path / ".hivemind" / "toolkit.json").write_text(json.dumps({"enabled": {"serena": "no"}, "extra": 1}), encoding="utf-8")
    loaded = toolkit.load_settings(tmp_path)
    assert loaded["enabled"]["serena"] is True and loaded["extra"] == 1
    toolkit.set_enabled(tmp_path, "bmad", False)
    assert json.loads((tmp_path / ".hivemind" / "toolkit.json").read_text(encoding="utf-8"))["extra"] == 1


def test_summary_counts_missing_and_sign_in(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path)
    rows = toolkit.status(tmp_path, gh_signed_in=False)
    s = toolkit.summary(rows)
    assert s["missing"] == 3 and s["ready"] == len(rows) - 4


def test_installers_on_windows(monkeypatch):
    monkeypatch.setattr(toolkit, "IS_WINDOWS", True)
    monkeypatch.setattr(toolkit, "IS_MAC", False)
    assert toolkit.install_argv("git") == ["winget", "install", "--id", "Git.Git", "-e"]
    assert toolkit.install_argv("uv") == ["winget", "install", "--id", "astral-sh.uv", "-e"]
    assert toolkit.install_argv("node") == ["winget", "install", "--id", "OpenJS.NodeJS.LTS", "-e"]
    assert toolkit.install_argv("gh") == ["winget", "install", "--id", "GitHub.cli", "-e"]
    cmd = paths.comspec()
    assert toolkit.install_argv("beads") == [cmd, "/c", "npm", "install", "-g", "@beads/bd"]
    assert toolkit.install_argv("ponytail") == [cmd, "/c", "claude", "plugin", "marketplace", "add", "DietrichGebert/ponytail", "&&",
                                                "claude", "plugin", "install", "ponytail@ponytail"]
    assert toolkit.install_argv("bmad") == [cmd, "/c", "npx", "-y", "bmad-method@6", "install", "--yes", "--modules", "bmm", "--tools", "claude-code"]
    for tid in ("claude", "serena", "context7", "playwright"):
        assert toolkit.install_argv(tid) is None


def test_installers_on_mac_and_linux(monkeypatch):
    monkeypatch.setattr(toolkit, "IS_WINDOWS", False)
    monkeypatch.setattr(toolkit, "IS_MAC", True)
    assert toolkit.install_argv("gh") == ["brew", "install", "gh"]
    assert toolkit.install_argv("beads") == ["/bin/sh", "-c", "npm install -g @beads/bd"]
    assert toolkit.install_argv("ponytail")[2] == "claude plugin marketplace add DietrichGebert/ponytail && claude plugin install ponytail@ponytail"
    monkeypatch.setattr(toolkit, "IS_MAC", False)
    assert toolkit.install_argv("git") is None and toolkit.install_argv("node") is None
    assert toolkit.install_argv("bmad")[:2] == ["/bin/sh", "-c"]


def test_version_is_cached_and_tolerant(tmp_path):
    script = tmp_path / "tool.py"
    script.write_text("print('tool v9.8.7 (x)')\n", encoding="utf-8")
    mtime = script.stat().st_mtime_ns
    assert toolkit.version(str(script)) == "9.8.7"
    script.write_text("print('no version here')\n", encoding="utf-8")
    os.utime(script, ns=(mtime, mtime))
    assert toolkit.version(str(script)) == "9.8.7"
    os.utime(script, ns=(mtime + 10**9, mtime + 10**9))
    assert toolkit.version(str(script)) == "no version here"
    assert toolkit.version(str(tmp_path / "missing.exe")) == ""
    assert toolkit.version(None) == ""


def test_instructions_list_only_ready_and_enabled(tmp_path, monkeypatch):
    fake_which(monkeypatch, tmp_path, present=("npx",))
    text = toolkit.instructions(tmp_path)
    assert "Context7" in text and "Playwright" in text and "Beads" in text
    assert "Serena" not in text and "Ponytail" not in text and "BMAD" not in text
    toolkit.set_enabled(tmp_path, "context7", False)
    assert "Context7" not in toolkit.instructions(tmp_path)
    assert all(line.startswith("- ") for line in toolkit.instructions(tmp_path).splitlines())


def test_toolkit_uses_only_stdlib_and_paths():
    src = Path(toolkit.__file__).read_text(encoding="utf-8")
    for bad in ("socket", "urllib", "http.client", "ghclient", "gitclient", "shell=True"):
        assert bad not in src
    assert sys.modules["hivemind.toolkit"] is toolkit
