from __future__ import annotations

import builtins
import io
import json
import logging
import os
import shutil
from pathlib import Path
from types import SimpleNamespace

import pytest

from hivemind import gelato_skills as gs

FIXTURE = Path(__file__).parent / "fixtures" / "gelato"
APIS_KEY = "gelato-connect-apis@gelato-connect"
PK_KEY = "gelato-connect-product-knowledge@gelato-connect"
SETUP_KEY = "gelato-connect-setup@gelato-connect-skills"
APIS_DIR = Path("plugins") / "cache" / "gelato-connect" / "gelato-connect-apis" / "1.12.0"


@pytest.fixture
def fx(tmp_path, monkeypatch):
    root = tmp_path / "fx"
    shutil.copytree(FIXTURE, root)
    plugins = root / "claude_home" / "plugins" / "installed_plugins.json"
    plugins.write_text(plugins.read_text(encoding="utf-8").replace("{ROOT}", root.as_posix()), encoding="utf-8")
    monkeypatch.setenv("GELATO_CONNECT_HOME", str(root / "gelato_home"))
    gs._CATALOG.clear()
    return SimpleNamespace(root=root, home=root / "claude_home", ws=root / "workspace", ghome=root / "gelato_home")


def write_plugins(fx, plugins):
    (fx.home / "plugins" / "installed_plugins.json").write_text(json.dumps({"version": 2, "plugins": plugins}), encoding="utf-8")


def link_or_skip(target, link):
    try:
        os.symlink(target, link, target_is_directory=Path(target).is_dir())
    except (OSError, NotImplementedError):
        pytest.skip("symlinks are not available here")


def test_plugin_roots_lists_gelato_plugins_only(fx):
    rows = {r["key"]: r for r in gs.plugin_roots(fx.home)}
    assert set(rows) == {APIS_KEY, PK_KEY, SETUP_KEY}
    apis = rows[APIS_KEY]
    assert set(apis) == {"key", "name", "marketplace", "version", "installed_at", "updated_at", "path", "present"}
    assert apis["name"] == "gelato-connect-apis" and apis["marketplace"] == "gelato-connect"
    assert apis["version"] == "1.12.0" and apis["present"] is True
    assert Path(apis["path"]).is_absolute()


def test_plugin_roots_edge_cases(fx):
    path = fx.home / "plugins" / "installed_plugins.json"
    good = path.read_text(encoding="utf-8")
    path.write_text("﻿" + good, encoding="utf-8")
    assert len(gs.plugin_roots(fx.home)) == 3
    path.write_text("{broken", encoding="utf-8")
    assert gs.plugin_roots(fx.home) == []
    path.write_text(good + " " * (gs.PLUGINS_MAX + 1), encoding="utf-8")
    assert gs.plugin_roots(fx.home) == []
    path.unlink()
    assert gs.plugin_roots(fx.home) == []
    write_plugins(fx, {
        "gelato-connect-apis@a": [{"installPath": "\\\\server\\share\\x", "version": "1.0.0"}],
        "gelato-connect-b@a": [{"installPath": "//server/share/x", "version": "1.0.0"}],
        "gelato-connect-c@a": [{"installPath": "relative/path", "version": "1.0.0"}],
        "gelato-connect-d@a": [{"installPath": str(fx.root / "nowhere"), "version": "1.0.0"}],
        "gelato-connect-e@a": [],
        "other@a": [{"installPath": str(fx.root), "version": "1.0.0"}],
    })
    rows = gs.plugin_roots(fx.home)
    assert [r["name"] for r in rows] == ["gelato-connect-d"] and rows[0]["present"] is False


def test_enabled_map_precedence_and_booleans_only(fx):
    assert gs.enabled_map(fx.ws, fx.home) == {APIS_KEY: False, PK_KEY: True, SETUP_KEY: True}
    (fx.home / "settings.json").write_text(json.dumps({"enabledPlugins": {APIS_KEY: "true", PK_KEY: 1, SETUP_KEY: False, "x": None}}), encoding="utf-8")
    assert gs.enabled_map(fx.root / "none", fx.home) == {SETUP_KEY: False}
    (fx.home / "settings.json").write_bytes(b"\xef\xbb\xbf" + json.dumps({"enabledPlugins": {APIS_KEY: True}}).encode())
    assert gs.enabled_map(fx.root / "none", fx.home) == {APIS_KEY: True}


def test_settings_leak_and_broken_files(fx, caplog):
    planted = {"env": {"GELATO_CONNECT_HOME": "PLANT-HOME", "ANTHROPIC_API_KEY": "sk-ant-PLANT-KEY"}, "apiKeyHelper": "PLANT-HELPER",
               "hooks": {"Stop": [{"command": "PLANT-HOOK"}]}, "note": "eyJPLANTPLANT.PLANTPLANTPLANT",
               "enabledPlugins": {APIS_KEY: True, "other@x": "PLANT-STRING"}}
    for path in (fx.home / "settings.json", fx.ws / ".claude" / "settings.json", fx.ws / ".claude" / "settings.local.json"):
        path.write_text(json.dumps(planted), encoding="utf-8")
    with caplog.at_level(logging.DEBUG):
        enabled = gs.enabled_map(fx.ws, fx.home)
        text = json.dumps([enabled, gs.snapshot(fx.ws, fx.home)])
    assert enabled == {APIS_KEY: True}
    assert "PLANT" not in text and "PLANT" not in caplog.text
    for path in (fx.home / "settings.json", fx.ws / ".claude" / "settings.json", fx.ws / ".claude" / "settings.local.json"):
        path.write_text("{ not json PLANT", encoding="utf-8")
    assert gs.enabled_map(fx.ws, fx.home) == {}
    (fx.home / "settings.json").write_text(json.dumps([1, 2]), encoding="utf-8")
    assert gs.enabled_map(fx.ws, fx.home) == {}
    (fx.home / "settings.json").write_text('{"enabledPlugins": {"a": true}}' + " " * (gs.SETTINGS_MAX + 1), encoding="utf-8")
    assert gs.enabled_map(fx.ws, fx.home) == {}
    assert "PLANT" not in caplog.text


def test_skills_walk(fx):
    items = gs.skills(fx.home)
    by_name = {s["name"]: s for s in items}
    assert set(by_name) == {"api-core", "gcw-orders", "gcp-inventory", "gcw-lookups", "gcw-order-builder", "setup"}
    assert set(by_name["gcw-orders"]) == {"plugin", "name", "description", "area"}
    assert by_name["gcw-orders"]["plugin"] == "gelato-connect-apis"
    assert by_name["gcw-orders"]["description"] == "Search, read and cancel orders."
    assert [s["area"] for s in (by_name["gcw-orders"], by_name["gcp-inventory"], by_name["gcw-order-builder"], by_name["setup"])] == [
        "orders", "inventory", "knowledge", "account"]
    assert by_name["gcw-lookups"]["area"] == "setup"


def test_skills_cleaning_depth_cap_and_containment(fx):
    skills_dir = fx.home / APIS_DIR / "skills"
    bad = [chr(0x1B), chr(0x200B), chr(0x202E)]
    nasty = f"A{bad[0]}[31m  b{bad[1]}c{bad[2]} d" + "x" * 800
    (skills_dir / "gcw-orders" / "SKILL.md").write_text(f"---\nname: gcw-orders\ndescription: {nasty}\n---\n", encoding="utf-8")
    (skills_dir / "deep" / "inner").mkdir(parents=True)
    (skills_dir / "deep" / "inner" / "SKILL.md").write_text("---\nname: deep\n---\n", encoding="utf-8")
    (skills_dir / "bad name").mkdir()
    (skills_dir / "bad name" / "SKILL.md").write_text("---\ndescription: x\n---\n", encoding="utf-8")
    (skills_dir / "nofront").mkdir()
    (skills_dir / "nofront" / "SKILL.md").write_text("no front matter", encoding="utf-8")
    by_name = {s["name"]: s for s in gs.skills(fx.home)}
    desc = by_name["gcw-orders"]["description"]
    assert len(desc) == 600 and desc.startswith("A[31m bc d")
    assert not any(c in desc for c in [*bad, chr(10)])
    assert "deep" not in by_name and "bad name" not in by_name
    assert by_name["nofront"]["description"] == "" and by_name["nofront"]["area"] == "other"
    for i in range(210):
        (skills_dir / f"s{i:03d}").mkdir()
        (skills_dir / f"s{i:03d}" / "SKILL.md").write_text("---\ndescription: d\n---\n", encoding="utf-8")
    assert len(gs.skills(fx.home)) == gs.MAX_SKILLS


def test_skills_skip_link_pointing_outside(fx):
    outside = fx.root / "outside"
    outside.mkdir()
    (outside / "SKILL.md").write_text("---\nname: evil\ndescription: outside\n---\n", encoding="utf-8")
    link_or_skip(outside, fx.home / APIS_DIR / "skills" / "evil")
    assert "evil" not in {s["name"] for s in gs.skills(fx.home)}


def test_skills_missing_plugin_folder_is_skipped(fx):
    write_plugins(fx, {APIS_KEY: [{"installPath": str(fx.root / "gone"), "version": "1.0.0"}]})
    assert gs.skills(fx.home) == []


def test_front_parser():
    meta, body = gs._front("﻿---\r\nName: X\r\ndescription: \"a: b\"\r\nother: 'q'\r\n---\r\nbody here\r\n")
    assert meta == {"name": "X", "description": "a: b", "other": "q"} and body == "body here"
    text = "---\nname: x\nno closing"
    assert gs._front(text) == ({}, text)
    assert gs._front("plain text") == ({}, "plain text")
    assert gs._front("") == ({}, "")
    assert gs._front("---\nurl: http://x.y:80/z\n---\n")[0] == {"url": "http://x.y:80/z"}


def test_read_containment_and_cap(tmp_path):
    root = (tmp_path / "root").resolve()
    root.mkdir()
    inside = root / "a.md"
    inside.write_text("x" * (gs.SKILL_MAX + 500), encoding="utf-8")
    outside = tmp_path / "b.md"
    outside.write_text("secret", encoding="utf-8")
    assert len(gs._read(inside, root)) == gs.SKILL_MAX
    assert gs._read(outside, root) is None
    assert gs._read(root / "missing.md", root) is None
    assert gs._read(root / ".." / "b.md", root) is None


def test_read_refuses_a_non_regular_file(tmp_path):
    root = (tmp_path / "root").resolve()
    (root / "SKILL.md").mkdir(parents=True)
    assert gs._read(root / "SKILL.md", root) is None


def test_skills_skip_a_skill_md_that_is_a_folder(fx):
    skills_dir = fx.home / APIS_DIR / "skills"
    (skills_dir / "folderish" / "SKILL.md").mkdir(parents=True)
    assert "folderish" not in {s["name"] for s in gs.skills(fx.home)}


def test_safe_path_rejects_unc_spellings(tmp_path):
    for text in (r"\\attacker\share\p", "//attacker/share/p", r"/\attacker\share\p", r"\/attacker/share/p", "", None, "relative/p"):
        assert gs._safe_path(text) is None, text
    assert gs._safe_path(str(tmp_path)) == tmp_path


def test_plugin_roots_drop_mixed_slash_unc_paths(fx):
    write_plugins(fx, {
        "gelato-connect-a@a": [{"installPath": r"/\attacker\share\p", "version": "1.0.0"}],
        "gelato-connect-b@a": [{"installPath": r"\/attacker/share/p", "version": "1.0.0"}],
    })
    assert gs.plugin_roots(fx.home) == []


def test_skills_stop_after_the_entry_cap(fx, monkeypatch):
    skills_dir = fx.home / APIS_DIR / "skills"
    total = len(list(skills_dir.iterdir()))
    assert total > 2
    monkeypatch.setattr(gs, "MAX_SKILL_ENTRIES", 2)
    assert len([s for s in gs.skills(fx.home) if s["plugin"] == "gelato-connect-apis"]) <= 2


def test_skill_area_groups():
    counts = {}
    for area in gs.SKILL_AREA.values():
        counts[area] = counts.get(area, 0) + 1
    assert counts == {"orders": 7, "setup": 13, "inventory": 7, "quotes": 10, "account": 4, "knowledge": 4}
    assert gs.SKILL_AREA["gcw-print-jobs"] == "orders" and gs.SKILL_AREA["gcl-carriers"] == "quotes"


def test_flag_follows_the_cli_rule():
    assert gs._flag("orderId") == "order-id"
    assert gs._flag("inventoryItemId") == "inventory-item-id"
    assert gs._flag("lookupId") == "lookup-id"
    assert gs._flag("URL") == "u-r-l"
    assert gs._flag("page_size") == "page-size"


def test_catalog_ops_and_flags(fx):
    cat = gs.catalog(fx.home)
    assert cat["version"] == "1.12.0" and cat["checked_at"] == "2026-11-16" and len(cat["ops"]) == 6
    ops = cat["ops"]
    assert ops["gcw-orders/cancel-order"]["flags"] == ("order-id",)
    assert ops["gcp-inventory/update-inventory-item"]["flags"] == ("inventory-item-id",)
    assert ops["gcw-lookups/delete-lookup"]["flags"] == ("lookup-id",)
    assert ops["gcw-lookups/create-lookup"]["flags"] == ()
    for key in ("gcw-orders/search-orders", "gcw-lookups/search-lookups"):
        assert ops[key]["permission"] == "query" and set(ops[key]) == {"permission", "summary"}
    assert ops["gcw-lookups/create-lookup"]["has_body"] is True and ops["gcw-lookups/create-lookup"]["body_required"] is True
    assert ops["gcw-lookups/delete-lookup"]["has_body"] is False
    assert ops["gcw-orders/cancel-order"]["body_required"] is False
    assert gs.permissions(fx.home)["gcw-orders/cancel-order"] == "delete"
    assert gs.permissions(fx.home)["gcw-orders/search-orders"] == "query"


def test_catalog_cache_and_reload(fx):
    first = gs.catalog(fx.home)
    assert gs.catalog(fx.home) is first
    path = fx.home / APIS_DIR / "gelato_connect_api" / "api" / "catalog.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["operations"]["gcw-orders/cancel-order"]["summary"] = "x" * 500
    path.write_text(json.dumps(data), encoding="utf-8")
    second = gs.catalog(fx.home)
    assert second is not first and len(second["ops"]["gcw-orders/cancel-order"]["summary"]) == 200


def test_catalog_failures(fx, monkeypatch):
    path = fx.home / APIS_DIR / "gelato_connect_api" / "api" / "catalog.json"
    monkeypatch.setattr(gs, "CATALOG_MAX", 100)
    assert gs.catalog(fx.home) is None
    monkeypatch.undo()
    monkeypatch.setenv("GELATO_CONNECT_HOME", str(fx.ghome))
    path.write_text("{broken", encoding="utf-8")
    assert gs.catalog(fx.home) is None
    path.write_text(json.dumps({"operations": []}), encoding="utf-8")
    assert gs.catalog(fx.home) is None
    path.unlink()
    assert gs.catalog(fx.home) is None
    write_plugins(fx, {})
    assert gs.catalog(fx.home) is None and gs.permissions(fx.home) == {}


def test_gelato_home(monkeypatch, tmp_path):
    monkeypatch.setenv("GELATO_CONNECT_HOME", str(tmp_path / "x"))
    assert gs.gelato_home() == tmp_path / "x"
    monkeypatch.setenv("GELATO_CONNECT_HOME", "")
    assert gs.gelato_home() == Path.home() / ".gelato-connect-skills"
    monkeypatch.delenv("GELATO_CONNECT_HOME")
    assert gs.gelato_home() == Path.home() / ".gelato-connect-skills"


def test_home_file_allowlist_and_denylist(fx):
    assert gs._home_file(fx.ghome, "installed.json")["gelato-connect-apis"] == "1.12.0"
    assert "versions" in gs._home_file(fx.ghome, "latest.json")
    for name in ("session.json", "token.json", "auth.json", ".env", "credentials.json", "api-key.json", "other.json", "../installed.json"):
        (fx.ghome / name).parent.mkdir(exist_ok=True)
        if "/" not in name:
            (fx.ghome / name).write_text("{}", encoding="utf-8")
        assert gs._home_file(fx.ghome, name) is None, name
    (fx.ghome / "installed.json").write_text(json.dumps([1]), encoding="utf-8")
    assert gs._home_file(fx.ghome, "installed.json") is None
    (fx.ghome / "installed.json").write_text("x" * (gs.HOME_FILE_MAX + 1), encoding="utf-8")
    assert gs._home_file(fx.ghome, "installed.json") is None
    (fx.ghome / "installed.json").unlink()
    assert gs._home_file(fx.ghome, "installed.json") is None


def test_home_file_refuses_a_link(fx):
    (fx.ghome / "installed.json").unlink()
    link_or_skip(fx.ghome / "session.json", fx.ghome / "installed.json")
    assert gs._home_file(fx.ghome, "installed.json") is None


def test_update_info(fx):
    info = gs.update_info(fx.ghome)
    assert info["installed"] == {"gelato-connect-apis": "1.12.0", "gelato-connect-product-knowledge": "5.2.3"}
    assert info["latest"]["gelato-connect-apis"] == "1.13.0"
    assert info["available"] == ["APIs 1.13.0"] and info["restart"] is False
    assert info["checked_at"].endswith("Z") and len(info["checked_at"]) == 20
    assert gs.update_info(fx.ghome, gs.plugin_roots(fx.home))["restart"] is False
    (fx.ghome / "installed.json").write_text(json.dumps({"gelato-connect-apis": "1.11.0", "gelato-connect-product-knowledge": "5.x", "evil": "1.0.0"}), encoding="utf-8")
    info = gs.update_info(fx.ghome, gs.plugin_roots(fx.home))
    assert info["installed"] == {"gelato-connect-apis": "1.11.0"} and info["restart"] is True
    assert info["available"] == ["APIs 1.13.0"]
    (fx.ghome / "latest.json").write_text(json.dumps({"versions": {"gelato-connect-apis": "1.11.0"}}), encoding="utf-8")
    assert gs.update_info(fx.ghome)["available"] == []
    shutil.rmtree(fx.ghome)
    assert gs.update_info(fx.ghome) == {"installed": {}, "latest": {}, "checked_at": "", "available": [], "restart": False}


def test_snapshot_shape(fx):
    snap = gs.snapshot(fx.ws, fx.home)
    assert set(snap) == {"plugins", "skills", "update", "catalog", "problem"}
    plugins = {p["key"]: p for p in snap["plugins"]}
    assert plugins[APIS_KEY]["enabled"] == "off" and plugins[PK_KEY]["enabled"] == "on" and plugins[SETUP_KEY]["enabled"] == "on"
    assert set(plugins[APIS_KEY]) == {"key", "name", "marketplace", "version", "installed_at", "updated_at", "enabled", "present"}
    assert snap["catalog"] == {"version": "1.12.0", "checked_at": "2026-11-16", "operations": 6}
    orders = next(s for s in snap["skills"] if s["name"] == "gcw-orders")
    assert orders["ops"] == [{"command": "cancel-order", "tier": "delete", "summary": "Cancel an order"},
                             {"command": "search-orders", "tier": "query", "summary": "Search orders"}]
    assert next(s for s in snap["skills"] if s["name"] == "api-core")["ops"] == []
    assert snap["update"]["available"] == ["APIs 1.13.0"] and snap["problem"] == ""
    json.dumps(snap)


def test_snapshot_without_plugins(fx):
    write_plugins(fx, {})
    snap = gs.snapshot(fx.ws, fx.home)
    assert snap["plugins"] == [] and snap["skills"] == [] and snap["catalog"] is None and snap["problem"] == gs.NO_APIS
    write_plugins(fx, {APIS_KEY: [{"installPath": str(fx.root / "gone"), "version": "1.0.0"}]})
    assert gs.snapshot(fx.ws, fx.home)["problem"] == gs.APIS_GONE
    shutil.rmtree(fx.home)
    assert gs.snapshot(fx.ws, fx.home)["problem"] == gs.NO_APIS


def test_snapshot_never_opens_secret_files(fx, monkeypatch):
    opened = []
    real_open, real_io_open, real_os_open, real_path_open = builtins.open, io.open, os.open, Path.open

    def spy(fn):
        def inner(target, *a, **k):
            opened.append(str(target))
            return fn(target, *a, **k)
        return inner

    monkeypatch.setattr(builtins, "open", spy(real_open))
    monkeypatch.setattr(io, "open", spy(real_io_open))
    monkeypatch.setattr(os, "open", spy(real_os_open))
    monkeypatch.setattr(Path, "open", lambda self, *a, **k: (opened.append(str(self)), real_path_open(self, *a, **k))[1])
    gs.snapshot(fx.ws, fx.home)
    assert gs.update_info(fx.ghome)
    assert any("installed.json" in p for p in opened) and any("latest.json" in p for p in opened)
    names = [Path(p).name.lower() for p in opened]
    assert not any("session" in n or "token" in n for n in names) and not any(".gelato-connect-apis" in p for p in opened)


def test_module_has_no_network_or_process_calls():
    src = Path(gs.__file__).read_text(encoding="utf-8")
    for bad in ("subprocess", "socket", "urllib", "http.", "import requests", "httpx", "os.system", "Popen"):
        assert bad not in src, bad
