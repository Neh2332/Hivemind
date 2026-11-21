from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from hivemind import connect, editor
from hivemind.connect import loads_jsonc, remove_array_items, remove_member, set_member, upsert_array_items

ZED_SETTINGS = """// Zed settings
//
// For information on how to configure Zed, see the Zed docs
{
  "project_panel": {
    "dock": "right"
  },
  "agent_servers": {
    "claude-acp": {
      "type": "registry"
    }
  },
  "url": "https://zed.dev/docs // not a comment",
  "theme": {
    "mode": "dark",
    "dark": "Ayu Mirage",
  },
}
"""


def test_jsonc_reads_comments_and_trailing_commas():
    data = loads_jsonc(ZED_SETTINGS)
    assert data["theme"]["dark"] == "Ayu Mirage"
    assert data["url"].endswith("// not a comment")


def test_set_member_inserts_and_keeps_comments():
    entry = {"command": "C:\\Users\\A B\\hm.exe", "args": ["mcp"], "env": {}}
    out = set_member(ZED_SETTINGS, ["context_servers", "hivemind"], entry)
    assert out.startswith("// Zed settings")
    assert loads_jsonc(out)["context_servers"]["hivemind"] == entry
    assert loads_jsonc(out)["theme"]["mode"] == "dark"
    again = set_member(out, ["context_servers", "hivemind"], entry)
    assert again == out
    changed = set_member(out, ["context_servers", "hivemind"], {**entry, "args": ["mcp", "--x"]})
    assert loads_jsonc(changed)["context_servers"]["hivemind"]["args"] == ["mcp", "--x"]
    assert changed.count('"hivemind"') == 1


def test_set_member_into_existing_object_and_empty_file():
    text = '{\n  "context_servers": {\n    "other": {"command": "x"}\n  }\n}\n'
    out = set_member(text, ["context_servers", "hivemind"], {"command": "hm"})
    data = loads_jsonc(out)
    assert set(data["context_servers"]) == {"other", "hivemind"}
    empty = set_member("", ["context_servers", "hivemind"], {"command": "hm"})
    assert loads_jsonc(empty) == {"context_servers": {"hivemind": {"command": "hm"}}}
    bare = set_member("{}", ["a"], 1)
    assert loads_jsonc(bare) == {"a": 1}


def test_remove_member():
    out = set_member(ZED_SETTINGS, ["context_servers", "hivemind"], {"command": "hm"})
    back = remove_member(out, ["context_servers", "hivemind"])
    data = loads_jsonc(back)
    assert data["context_servers"] == {}
    assert remove_member(ZED_SETTINGS, ["context_servers", "hivemind"]) == ZED_SETTINGS
    text = '{\n  "a": 1,\n  "b": 2\n}'
    assert loads_jsonc(remove_member(text, ["b"])) == {"a": 1}
    assert loads_jsonc(remove_member(text, ["a"])) == {"b": 2}


def test_tasks_upsert_and_remove():
    existing = '[\n  {\n    "label": "gh: create PR",\n    "command": "gh pr create --fill",\n    "reveal": "always"\n  }\n]\n'
    tasks = connect.zed_tasks()
    out = upsert_array_items(existing, tasks)
    data = loads_jsonc(out)
    labels = [t["label"] for t in data]
    assert labels[-1] == "gh: create PR" and len(labels) == len(tasks) + 1
    assert labels[:-1] == [t["label"] for t in tasks]
    assert upsert_array_items(out, tasks) == out
    cleaned = remove_array_items(out, lambda label: label.startswith(connect.TASK_PREFIX))
    assert loads_jsonc(cleaned) == loads_jsonc(existing)
    assert loads_jsonc(upsert_array_items("", tasks[:1])) == tasks[:1]


def test_connect_zed_and_desktop_end_to_end(tmp_path, monkeypatch):
    zed = tmp_path / "Zed"
    zed.mkdir()
    (zed / "settings.json").write_text(ZED_SETTINGS, encoding="utf-8")
    desk = tmp_path / "Claude"
    desk.mkdir()
    (desk / "claude_desktop_config.json").write_text(json.dumps({"preferences": {"a": 1}}, indent=2), encoding="utf-8")
    monkeypatch.setenv("HIVEMIND_ZED_DIR", str(zed))
    monkeypatch.setenv("HIVEMIND_CLAUDE_DESKTOP_DIR", str(desk))
    dry = connect.connect(["zed", "desktop"], dry_run=True)
    assert all(r.ok for r in dry)
    assert (zed / "settings.json").read_text(encoding="utf-8") == ZED_SETTINGS
    results = connect.connect(["zed", "desktop"])
    assert all(r.ok for r in results), results
    settings = loads_jsonc((zed / "settings.json").read_text(encoding="utf-8"))
    assert settings["context_servers"]["hivemind"]["args"][-1] == "mcp"
    tasks = loads_jsonc((zed / "tasks.json").read_text(encoding="utf-8"))
    assert any(t["label"].startswith("Hivemind:") for t in tasks)
    desktop = json.loads((desk / "claude_desktop_config.json").read_text(encoding="utf-8"))
    assert desktop["preferences"] == {"a": 1} and "hivemind" in desktop["mcpServers"]
    status = {r.target: r.ok for r in connect.status()}
    assert status["zed"] and status["desktop"]
    again = connect.connect(["zed", "desktop"])
    assert all("up to date" in r.detail for r in again)
    connect.connect(["zed", "desktop"], remove=True)
    assert "context_servers" in loads_jsonc((zed / "settings.json").read_text(encoding="utf-8"))
    assert "hivemind" not in loads_jsonc((zed / "settings.json").read_text(encoding="utf-8"))["context_servers"]
    assert "hivemind" not in json.loads((desk / "claude_desktop_config.json").read_text(encoding="utf-8"))["mcpServers"]
    assert list((Path(str(tmp_path / "hmhome")) / "backups").glob("*.bak"))


def test_connect_zed_refuses_broken_settings(tmp_path, monkeypatch):
    zed = tmp_path / "Zed"
    zed.mkdir()
    (zed / "settings.json").write_text('{ "a": [1, 2 }', encoding="utf-8")
    monkeypatch.setenv("HIVEMIND_ZED_DIR", str(zed))
    results = connect.connect_zed()
    assert not results[0].ok
    assert (zed / "settings.json").read_text(encoding="utf-8") == '{ "a": [1, 2 }'


def test_claude_registration_command(monkeypatch, tmp_path):
    args = connect.claude_args()
    assert args[:5] == ["mcp", "add-json", "--scope", "user", "hivemind"]
    entry = json.loads(args[5])
    assert entry["type"] == "stdio" and entry["args"][-1] == "mcp"
    assert connect.claude_args(remove=True) == ["mcp", "remove", "--scope", "user", "hivemind"]
    calls = []
    monkeypatch.setattr(connect.shutil, "which", lambda name: str(tmp_path / f"{name}.exe"))
    monkeypatch.setattr(connect, "_run_claude", lambda a, d=None: calls.append(a) or subprocess.CompletedProcess(a, 0, "", ""))
    res = connect.connect_claude()
    assert res[0].ok and calls and calls[-1][1] == "add-json"
    cfg = Path(str(tmp_path / "claude-home")) / ".claude.json"
    cfg.parent.mkdir(parents=True, exist_ok=True)
    cfg.write_text(json.dumps({"mcpServers": {"hivemind": connect.server_entry()}}), encoding="utf-8")
    calls.clear()
    res = connect.connect_claude()
    assert res[0].ok and "already" in res[0].detail and not calls


def test_claude_json_for_config_dir(tmp_path):
    assert connect.claude_json(str(tmp_path)) == tmp_path / ".claude.json"


def test_connect_claude_with_config_dir_sets_env(monkeypatch, tmp_path):
    d = tmp_path / "acct"
    runs = []
    monkeypatch.setattr(connect.shutil, "which", lambda name: str(tmp_path / f"{name}.exe"))
    monkeypatch.setattr(
        connect.subprocess, "run", lambda argv, **kw: runs.append((argv, kw["env"])) or subprocess.CompletedProcess(argv, 0, "", "")
    )
    before = dict(connect.os.environ)
    res = connect.connect_claude(config_dir=str(d))
    assert res[0].ok and res[0].detail.startswith(f"Claude Code ({d}): ")
    argv, env = runs[-1]
    assert argv[1:6] == ["mcp", "add-json", "--scope", "user", "hivemind"]
    assert env["CLAUDE_CONFIG_DIR"] == str(d)
    assert dict(connect.os.environ) == before


def test_connect_claude_without_config_dir_keeps_env(monkeypatch, tmp_path):
    envs = []
    monkeypatch.setattr(connect.shutil, "which", lambda name: str(tmp_path / f"{name}.exe"))
    monkeypatch.setattr(connect.subprocess, "run", lambda argv, **kw: envs.append(kw["env"]) or subprocess.CompletedProcess(argv, 0, "", ""))
    res = connect.connect_claude()
    assert res[0].detail.startswith("Claude Code: ")
    assert envs[-1]["CLAUDE_CONFIG_DIR"] == connect.os.environ["CLAUDE_CONFIG_DIR"]


def test_connect_claude_already_registered_reads_config_dir(monkeypatch, tmp_path):
    d = tmp_path / "acct"
    d.mkdir()
    calls = []
    monkeypatch.setattr(connect.shutil, "which", lambda name: str(tmp_path / f"{name}.exe"))
    (d / ".claude.json").write_text(json.dumps({"mcpServers": {"hivemind": connect.server_entry()}}), encoding="utf-8")
    monkeypatch.setattr(connect, "_run_claude", lambda a, c=None: calls.append(a) or subprocess.CompletedProcess(a, 0, "", ""))
    res = connect.connect_claude(config_dir=str(d))
    assert "already" in res[0].detail and not calls
    res = connect.connect_claude()
    assert "already" not in res[0].detail and calls


def test_status_and_connect_pass_config_dir_to_claude_only(monkeypatch, tmp_path):
    d = tmp_path / "acct"
    d.mkdir()
    (d / ".claude.json").write_text(json.dumps({"mcpServers": {"hivemind": {"command": "hm-x"}}}), encoding="utf-8")
    monkeypatch.setenv("HIVEMIND_ZED_DIR", str(tmp_path / "noZed"))
    monkeypatch.setenv("HIVEMIND_CLAUDE_DESKTOP_DIR", str(tmp_path / "noDesk"))
    st = connect.status(config_dir=str(d))
    assert st[0].target == "claude" and st[0].ok and "hm-x" in st[0].detail
    assert not connect.status()[0].ok
    seen = {}

    def fake_claude(remove=False, dry_run=False, config_dir=None):
        seen["claude"] = config_dir
        return []

    def fake_zed(*args, **kwargs):
        seen["zed"] = (args, kwargs)
        return []

    monkeypatch.setattr(connect, "connect_claude", fake_claude)
    monkeypatch.setattr(connect, "connect_zed", fake_zed)
    connect.connect(["claude", "zed"], config_dir=str(d))
    assert seen["claude"] == str(d) and seen["zed"] == ((False, False), {})


def test_editor_commands(tmp_path):
    root = tmp_path / "ws"
    root.mkdir()
    f = root / "a.py"
    f.write_text("x", encoding="utf-8")
    assert editor.command(("zed", "zed"), f, 3, root) == ["zed", str(root), f"{f}:3"]
    assert editor.command(("zed", "zed"), root, None, root) == ["zed", str(root)]
    assert editor.command(("code", "code"), f, 3, root) == ["code", str(root), "--goto", f"{f}:3"]
    assert editor.split_spot("src/a.py:12") == (Path("src/a.py"), 12)
    assert editor.split_spot("C:\\x\\a.py") == (Path("C:\\x\\a.py"), None)
    assert editor.split_spot("C:12") == (Path("C:12"), None)


def test_editor_preference(monkeypatch):
    monkeypatch.setenv("HIVEMIND_EDITOR", "system")
    assert editor.find() is None
    assert editor.label() == "default app"


def test_cli_connect_status_runs(tmp_path, monkeypatch):
    monkeypatch.setenv("HIVEMIND_ZED_DIR", str(tmp_path / "noZed"))
    monkeypatch.setenv("HIVEMIND_CLAUDE_DESKTOP_DIR", str(tmp_path / "noDesk"))
    proc = subprocess.run([sys.executable, "-m", "hivemind", "connect", "--status"], capture_output=True, text=True, timeout=60)
    assert "Claude Code" in proc.stdout


@pytest.mark.parametrize("entry,expected", [("", ""), ("cli", ""), ("sdk-ts", "zed/sdk"), ("claude-vscode", "vscode"), ("claude-desktop", "desktop")])
def test_hook_client_labels(entry, expected):
    from hivemind.hook import client_of

    assert client_of(entry) == expected


def test_sdk_session_does_not_replace_manager_session(ws, monkeypatch):
    import os

    hook_input = {"hook_event_name": "SessionStart", "session_id": "zed-session-1", "cwd": str(ws), "source": "startup", "transcript_path": "t.jsonl"}
    env = {**os.environ, "CLAUDE_CODE_ENTRYPOINT": "sdk-ts", "CLAUDE_PROJECT_DIR": str(ws)}
    subprocess.run([sys.executable, "-m", "hivemind.hook"], input=json.dumps(hook_input), text=True, env=env, timeout=60)
    hm = ws / ".hivemind"
    assert not (hm / "session.json").exists() or "zed-session-1" not in (hm / "session.json").read_text(encoding="utf-8")
    assert "zed-session-1" in (hm / "client-session.json").read_text(encoding="utf-8")
    assert '"client": "zed/sdk"' in (hm / "events.jsonl").read_text(encoding="utf-8")
    env["CLAUDE_CODE_ENTRYPOINT"] = "cli"
    hook_input["session_id"] = "cli-session-2"
    subprocess.run([sys.executable, "-m", "hivemind.hook"], input=json.dumps(hook_input), text=True, env=env, timeout=60)
    assert "cli-session-2" in (hm / "session.json").read_text(encoding="utf-8")
