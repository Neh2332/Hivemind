from __future__ import annotations

import re
import subprocess

from hivemind import desktop


def test_views_match_the_desktop_view_ids():
    store = (desktop.repo_root() / "desktop" / "src" / "store.ts").read_text(encoding="utf-8")
    ids = re.search(r"export const VIEW_IDS = \[([^\]]*)\]", store).group(1)
    assert set(desktop.VIEWS) == set(re.findall(r'"([^"]+)"', ids))
    assert len(desktop.VIEWS) == len(set(desktop.VIEWS))


def test_views_include_gelato_ids():
    for view in ("gelato", "gelato-area", "gelato-drafts", "gelato-skills"):
        assert view in desktop.VIEWS


def test_launch_passes_workspace_and_view(ws, tmp_path, monkeypatch):
    app = tmp_path / "Hivemind.exe"
    app.write_text("", encoding="utf-8")
    monkeypatch.setenv("HIVEMIND_DESKTOP", str(app))
    monkeypatch.setenv("HIVEMIND_SERVER_TOKEN", "secret")
    seen = {}

    def fake_popen(args, **kw):
        seen["args"] = args
        seen["env"] = kw["env"]
        return None

    monkeypatch.setattr(subprocess, "Popen", fake_popen)
    ok, message = desktop.launch(str(ws / "README.md"), "board")
    assert ok, message
    assert seen["args"] == [str(app), f"{ws}#board"]
    assert "HIVEMIND_SERVER_TOKEN" not in seen["env"]


def test_launch_explains_how_to_build_when_missing(monkeypatch, tmp_path):
    monkeypatch.setattr(desktop, "candidates", lambda: [tmp_path / "missing.exe"])
    ok, message = desktop.launch()
    assert not ok and "pnpm tauri build" in message
    ok, message = desktop.launch(view="nope")
    assert not ok and "Unknown view" in message
