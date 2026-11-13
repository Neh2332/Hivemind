from __future__ import annotations

import shutil
import sys
import tempfile
from pathlib import Path

import pytest

pytestmark = [
    pytest.mark.snapshot,
    pytest.mark.skipif(sys.platform != "win32", reason="baselines are recorded on Windows paths and fonts"),
]

FIXED = Path(tempfile.gettempdir()) / "hivemind-snapshot-fixture-root-folder"
SIZES = [(80, 24), (120, 36), (200, 60)]


@pytest.fixture
def fixed_home(monkeypatch):
    shutil.rmtree(FIXED, ignore_errors=True)
    FIXED.mkdir(parents=True)
    monkeypatch.setenv("HIVEMIND_HOME", str(FIXED / "home"))
    monkeypatch.setenv("HIVEMIND_WORKSPACES_ROOT", str(FIXED / "Hivemind"))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(FIXED / "claude"))
    monkeypatch.setenv("HIVEMIND_REDUCED_MOTION", "1")
    monkeypatch.setenv("HIVEMIND_NO_AUTOSTART", "1")
    monkeypatch.delenv("NO_COLOR", raising=False)
    yield FIXED
    shutil.rmtree(FIXED, ignore_errors=True)


@pytest.fixture
def two_workspaces(fixed_home):
    from hivemind.init import init_workspace

    init_workspace(fixed_home / "Hivemind" / "Atlas", template="software", name="Atlas", icon="◆", color="purple")
    init_workspace(fixed_home / "Hivemind" / "Notes", template="personal", name="Notes", icon="●", color="green")
    return fixed_home


def lobby_app(**kw):
    from hivemind.tui.app import HivemindApp

    return HivemindApp(lobby=True, **kw)


@pytest.mark.parametrize("size", SIZES)
def test_lobby_empty(fixed_home, snap_compare, size):
    assert snap_compare(lobby_app(), terminal_size=size)


@pytest.mark.parametrize("size", SIZES)
def test_lobby_with_workspaces(two_workspaces, snap_compare, size):
    assert snap_compare(lobby_app(), terminal_size=size)


@pytest.mark.parametrize("theme", ["hivemind-light", "high-contrast", "monochrome"])
def test_lobby_themes(two_workspaces, snap_compare, theme):
    assert snap_compare(lobby_app(theme=theme), terminal_size=(120, 36))


def test_lobby_plain(two_workspaces, snap_compare):
    assert snap_compare(lobby_app(plain=True), terminal_size=(120, 36))


def test_new_workspace_wizard(fixed_home, snap_compare):
    assert snap_compare(lobby_app(), press=["n"], terminal_size=(120, 36))


@pytest.mark.parametrize("size", [(80, 24), (160, 45)])
def test_dashboard_team_tab(two_workspaces, snap_compare, size):
    from hivemind.tui.app import HivemindApp

    app = HivemindApp(root=two_workspaces / "Hivemind" / "Atlas", start_tab="team")
    assert snap_compare(app, terminal_size=size)


def test_dashboard_help(two_workspaces, snap_compare):
    from hivemind.tui.app import HivemindApp

    app = HivemindApp(root=two_workspaces / "Hivemind" / "Atlas", start_tab="help")
    assert snap_compare(app, terminal_size=(160, 45))


def test_approval_dialog(two_workspaces, snap_compare):
    from hivemind.tui.app import HivemindApp
    from hivemind.tui.approval import approval_dialog

    app = HivemindApp(root=two_workspaces / "Hivemind" / "Atlas")
    entry = {"id": "20260101T000000-abcdef", "agent": "dev", "tool": "Bash", "detail": "git push origin main",
             "reason": "It pushes to a remote. Hivemind never pushes unless you say so.", "task": 7}

    async def show(pilot):
        await pilot.pause(0.2)
        app.push_screen(approval_dialog(entry, "Atlas"))
        await pilot.pause(0.2)

    assert snap_compare(app, run_before=show, terminal_size=(120, 36))


def test_delete_confirm(two_workspaces, snap_compare):
    async def ask(pilot):
        await pilot.pause(0.3)
        from hivemind.tui.lobby import WorkspaceCard

        card = next(c for c in pilot.app.screen.query(WorkspaceCard) if c.entry is not None)
        pilot.app.screen.delete_workspace(card.entry)
        await pilot.pause(0.2)

    assert snap_compare(lobby_app(), run_before=ask, terminal_size=(120, 36))
