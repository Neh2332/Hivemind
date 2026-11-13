from __future__ import annotations

import subprocess
import sys


def test_tui_state_shim_reexports_the_same_objects():
    import hivemind.state as core
    import hivemind.tui.state as shim

    for name in ("WorkspaceState", "describe", "AgentStatus", "STATUS_SYMBOL", "_describe"):
        assert getattr(shim, name) is getattr(core, name)
    for name in shim.__all__:
        assert getattr(shim, name) is getattr(core, name)


def test_server_and_mcp_do_not_import_the_tui():
    code = (
        "import sys\n"
        "import hivemind.server.app, hivemind.mcpserver, hivemind.cli\n"
        "bad = [m for m in sys.modules if m.startswith('hivemind.tui')]\n"
        "assert not bad, bad\n"
    )
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stderr


def test_uiprefs_round_trip():
    import hivemind.tui.chat as chat
    import hivemind.uiprefs as uiprefs

    uiprefs.save_ui_prefs(x=1)
    assert uiprefs.ui_prefs()["x"] == 1
    assert chat.ui_prefs is uiprefs.ui_prefs
    assert chat.save_ui_prefs is uiprefs.save_ui_prefs
    assert chat.workspace_prefs is uiprefs.workspace_prefs
    assert chat.save_workspace_prefs is uiprefs.save_workspace_prefs
    assert chat.autostart_enabled is uiprefs.autostart_enabled
    assert chat._ws_key is uiprefs._ws_key
