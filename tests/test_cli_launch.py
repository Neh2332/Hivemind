from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from hivemind import launch
from hivemind.cli import main
from hivemind.paths import WorkspacePaths, encode_project_dir
from hivemind.store.files import load_task


def run_cli(args: list[str], cwd: Path, capsys) -> tuple[int, str]:
    old = os.getcwd()
    os.chdir(cwd)
    try:
        with pytest.raises(SystemExit) as exc:
            main(args)
    finally:
        os.chdir(old)
    out = capsys.readouterr()
    return exc.value.code, out.out + out.err


@pytest.mark.parametrize("damaged", ["", "{", "[]"])
def test_task_new_with_damaged_state_json(ws, capsys, damaged):
    paths = WorkspacePaths(ws)
    paths.state.write_text(damaged, encoding="utf-8")
    code, out = run_cli(["task", "new", "x", "--kind", "quick"], ws, capsys)
    assert code == 0, out
    assert load_task(paths, 1).title == "x"


def test_task_flow_via_cli(ws, capsys):
    code, out = run_cli(["task", "new", "Push notifications", "--assignee", "dev-deep", "--goal", "Send push", "--criteria", "- works"], ws, capsys)
    assert code == 0 and "Created task 1" in out
    code, out = run_cli(["task", "status", "1", "in_progress"], ws, capsys)
    assert code == 3 and "plan file" in out
    code, out = run_cli(["task", "status", "1", "done"], ws, capsys)
    assert code == 3
    code, out = run_cli(["task", "worktree", "1"], ws, capsys)
    assert code == 3 and "Branches are off" in out
    assert not (ws / ".hivemind" / "wt" / "1").exists()
    code, out = run_cli(["task", "worktree", "1", "--yes"], ws, capsys)
    assert code == 0 and (ws / ".hivemind" / "wt" / "1").is_dir()
    code, out = run_cli(["task", "log", "1", "dev:", "status:", "editing", "app.ts"], ws, capsys)
    assert code == 0
    assert any("editing app.ts" in ln for ln in load_task(WorkspacePaths(ws), 1).log_lines)


def test_msg_respects_talk_graph(ws, capsys):
    code, out = run_cli(["msg", "send", "dev", "reviewer", "--task", "1", "Ready", "for", "review"], ws, capsys)
    assert code == 0
    code, out = run_cli(["msg", "send", "researcher", "dev", "hi"], ws, capsys)
    assert code == 3 and "talks_to" in out
    text = (ws / ".hivemind" / "channels" / "dev--reviewer.md").read_text(encoding="utf-8")
    assert "### " in text and "dev -> reviewer [task 1]" in text and "Message from Claude Agent" in text


def test_mem_cli(ws, capsys):
    (ws / ".hivemind" / "memory" / "log" / "0001-x.md").write_text("# X\n\n## Bug fixed\nRace in cache.\n", encoding="utf-8")
    code, out = run_cli(["mem", "search", "race"], ws, capsys)
    assert code == 0 and "m-" in out
    entry = out.split()[0]
    code, out = run_cli(["mem", "show", entry], ws, capsys)
    assert "Race in cache" in out


def test_version(capsys):
    with pytest.raises(SystemExit):
        main(["--version"])
    assert "hivemind" in capsys.readouterr().out


def test_claude_args_resume(ws, tmp_path):
    first = launch.claude_args(ws)
    assert first[1:] == ["--model", launch.manager_model(ws)] and Path(first[0]).stem.lower() == "claude"
    proj = tmp_path / "claude-home" / "projects" / encode_project_dir(ws.resolve())
    proj.mkdir(parents=True)
    (proj / "11111111-2222-3333-4444-555555555555.jsonl").write_text("{}\n", encoding="utf-8")
    assert launch.claude_args(ws)[-1] == "--continue"
    WorkspacePaths(ws).session.write_text(json.dumps({"session_id": "11111111-2222-3333-4444-555555555555"}), encoding="utf-8")
    assert launch.claude_args(ws)[-2:] == ["--resume", "11111111-2222-3333-4444-555555555555"]
    assert launch.claude_args(ws, resume=False)[1:] == ["--model", launch.manager_model(ws)]


def test_wt_command_layout(tmp_path):
    root = tmp_path / "My Work"
    cmd = launch.wt_command(root, "Work", ["claude", "--model", "opus"])
    assert Path(cmd[0]).stem.lower() == "wt" and cmd[1:3] == ["-w", "hivemind"]
    assert cmd.count(";") == 1
    assert str(root) in cmd and "dash" in cmd and "office" not in cmd
    assert cmd[cmd.index("split-pane") + 1] == "-V"


def test_tmux_commands(tmp_path):
    cmds = launch.tmux_commands(tmp_path / "proj", ["claude", "--model", "opus"])
    assert cmds[0][:5] == ["tmux", "new-session", "-d", "-s", "hm-proj"]
    assert ["tmux", "set-option", "-t", "hm-proj", "mouse", "on"] in cmds


def test_claude_args_add_mcp_config_before_resume(ws, tmp_path):
    mcp = WorkspacePaths(ws).hm / "mcp.json"
    model = launch.manager_model(ws)
    assert "--mcp-config" not in launch.claude_args(ws)
    mcp.write_text(json.dumps({"mcpServers": {}}), encoding="utf-8")
    assert "--mcp-config" not in launch.claude_args(ws)
    mcp.write_text("[1, 2]", encoding="utf-8")
    assert "--mcp-config" not in launch.claude_args(ws)
    mcp.write_text(json.dumps({"mcpServers": {"context7": {"type": "stdio", "command": "npx"}}}), encoding="utf-8")
    assert launch.claude_args(ws, resume=False)[1:] == ["--model", model, "--mcp-config", str(mcp)]
    proj = tmp_path / "claude-home" / "projects" / encode_project_dir(ws.resolve())
    proj.mkdir(parents=True)
    (proj / "11111111-2222-3333-4444-555555555555.jsonl").write_text("{}\n", encoding="utf-8")
    assert launch.claude_args(ws)[1:] == ["--model", model, "--mcp-config", str(mcp), "--continue"]
    WorkspacePaths(ws).session.write_text(json.dumps({"session_id": "11111111-2222-3333-4444-555555555555"}), encoding="utf-8")
    assert launch.claude_args(ws)[1:] == ["--model", model, "--mcp-config", str(mcp), "--resume", "11111111-2222-3333-4444-555555555555"]
