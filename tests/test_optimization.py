from __future__ import annotations

import json
import subprocess
import sys
from datetime import UTC, datetime

import pytest
from conftest import click_ready

from hivemind import budget, caps, workers
from hivemind.paths import WorkspacePaths
from hivemind.store.files import load_team, save_team
from hivemind.transcripts import project_dir, today_by_model


def write_transcript(ws, rows: list[tuple[str, str, int]], sub: bool = False) -> None:
    proj = project_dir(ws)
    proj.mkdir(parents=True, exist_ok=True)
    now = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    main = proj / "11111111-2222-3333-4444-555555555555.jsonl"
    target = main.with_suffix("") / "subagents" / "agent-1.jsonl" if sub else main
    target.parent.mkdir(parents=True, exist_ok=True)
    with open(target, "a", encoding="utf-8") as fh:
        for mid, model, tokens in rows:
            fh.write(json.dumps({"type": "assistant", "timestamp": now, "message": {"id": mid, "model": model, "usage": {"input_tokens": tokens}}}) + "\n")
    if sub and not main.exists():
        main.write_text("", encoding="utf-8")


def set_caps(ws, **model_caps) -> None:
    from hivemind.gen.agents import write_policy

    paths = WorkspacePaths(ws)
    team = load_team(paths)
    team.model_caps = model_caps
    save_team(paths, team)
    write_policy(paths, team)


def test_today_by_model_dedups_and_includes_subagents(ws):
    write_transcript(ws, [("a", "claude-opus-5-5", 1000), ("a", "claude-opus-5-5", 1000), ("b", "claude-sonnet-5-5", 300)])
    write_transcript(ws, [("c", "claude-haiku-5-5", 50)], sub=True)
    assert today_by_model(ws) == {"opus": 1000, "sonnet": 300, "haiku": 50}


def test_caps_limits_cache_and_note(ws):
    assert caps.limits(ws) == {} and caps.over(ws) == {} and caps.note(ws) == ""
    set_caps(ws, opus=500, sonnet=10_000)
    assert caps.limits(ws) == {"opus": 500, "sonnet": 10_000}
    write_transcript(ws, [("a", "claude-opus-5-5", 900)])
    assert caps.over(ws) == {"opus": (900, 500)}
    assert "Opus (900 of 500 tokens)" in caps.note(ws)
    write_transcript(ws, [("b", "claude-sonnet-5-5", 20_000)])
    assert "sonnet" not in caps.over(ws)
    assert "sonnet" in {m for m in caps.used_today(ws, fresh=True)}


def test_bad_caps_are_ignored(ws):
    (ws / ".hivemind" / "policy.json").write_text(json.dumps({"model_caps": {"opus": "lots", "gpt": 5, "haiku": -1}}), encoding="utf-8")
    assert caps.limits(ws) == {}


def test_hook_mentions_a_reached_cap(ws):
    set_caps(ws, opus=10)
    write_transcript(ws, [("a", "claude-opus-5-5", 100)])
    payload = {"hook_event_name": "UserPromptSubmit", "cwd": str(ws), "session_id": "x", "prompt": "Plan the migration to Postgres"}
    res = subprocess.run([sys.executable, "-m", "hivemind.hook"], input=json.dumps(payload).encode(), capture_output=True, cwd=str(ws), timeout=30)
    ctx = json.loads(res.stdout)["hookSpecificOutput"]["additionalContext"]
    assert "cap is reached for Opus" in ctx


def test_workers_step_down_when_a_cap_is_reached(ws):
    set_caps(ws, opus=10)
    write_transcript(ws, [("a", "claude-opus-5-5", 100)])
    w = workers.spawn(ws, "Security Reviewer", "Review src/auth for injection")
    assert w.model == "sonnet" and "over today's cap" in w.model_reason
    with pytest.raises(ValueError, match="cap is reached"):
        workers.spawn(ws, "Back-end Developer", "Refactor the api", model="opus")
    set_caps(ws, opus=10, sonnet=10, haiku=10)
    write_transcript(ws, [("b", "claude-sonnet-5-5", 100), ("c", "claude-haiku-5-5", 100)])
    caps.used_today(ws, fresh=True)
    with pytest.raises(ValueError, match="every model"):
        workers.spawn(ws, "Security Reviewer", "Review src/auth")


def test_budget_report_for_a_fresh_workspace(ws):
    items = budget.report(ws)
    assert items[0].kind == "manager" and items[0].chars > 1000
    assert not [i for i in items if i.over], [i.line() for i in items if i.over]
    assert budget.warnings(ws) == []


def test_budget_flags_a_bloated_handoff(ws, monkeypatch):
    from hivemind.doctor import run_checks

    handoff = ws / ".hivemind" / "memory" / "handoff.md"
    handoff.parent.mkdir(parents=True, exist_ok=True)
    handoff.write_text("x" * (budget.BUDGETS["handoff"] + 1), encoding="utf-8")
    warn = budget.warnings(ws)
    assert len(warn) == 1 and "handoff" in warn[0] and "over budget" in warn[0]
    monkeypatch.chdir(ws)
    check = next(c for c in run_checks() if c.name == "Context budget")
    assert not check.ok and "handoff" in check.detail


def test_deep_planner_agents_get_the_larger_budget(ws):
    agents = ws / ".claude" / "agents"
    agents.mkdir(parents=True, exist_ok=True)
    (agents / "probe-deep.md").write_text("x" * 11_500, encoding="utf-8")
    (agents / "probe.md").write_text("x" * 11_500, encoding="utf-8")
    items = {i.name: i for i in budget.report(ws)}
    assert items["Agent probe-deep"].kind == "deep" and not items["Agent probe-deep"].over
    assert items["Agent probe"].kind == "agent" and items["Agent probe"].over


def test_cli_caps(ws, monkeypatch, capsys):
    from hivemind.cli import main

    monkeypatch.chdir(ws)
    for argv in (["caps", "opus", "2m"], ["caps", "sonnet", "500k"], ["caps"]):
        try:
            main(argv)
        except SystemExit as exc:
            assert not exc.code
    out = capsys.readouterr().out
    assert "cap 2,000,000" in out and "cap 500,000" in out
    assert load_team(WorkspacePaths(ws)).model_caps == {"opus": 2_000_000, "sonnet": 500_000}
    try:
        main(["caps", "opus", "off"])
    except SystemExit:
        pass
    assert "opus" not in load_team(WorkspacePaths(ws)).model_caps


@pytest.mark.tui
async def test_analytics_shows_workers_budget_and_sets_caps(ws):
    from hivemind.tui.app import HivemindApp
    from hivemind.tui.widgets import InputPrompt, PickDialog

    w = workers.spawn(ws, "Front-end Developer", "Make the header bold")
    workers.retire(ws, w.id, result="done")
    app = HivemindApp(root=ws, start_tab="analytics")
    async with app.run_test(size=(180, 60)) as pilot:
        await pilot.pause(0.5)
        pane = app.screen.pane("analytics")
        text = str(pane.query_one("#ana-routing").render())
        assert "Workers" in text and "Front-end Developer" in text and "Context size" in text
        await pilot.click("#caps-edit")
        await pilot.pause(0.2)
        assert isinstance(app.screen, PickDialog)
        app.screen.dismiss("opus")
        await pilot.pause(0.2)
        assert isinstance(app.screen, InputPrompt)
        app.screen.query_one("#value").value = "1.5m"
        await click_ready(pilot, "#ok")
        await pilot.pause(0.3)
        assert load_team(WorkspacePaths(ws)).model_caps == {"opus": 1_500_000}
        assert caps.limits(ws) == {"opus": 1_500_000}


def test_worker_tokens_dedup(tmp_path):
    t = tmp_path / "t.jsonl"
    rows = [{"type": "assistant", "message": {"id": "x", "usage": {"input_tokens": 5, "output_tokens": 1}}}] * 3
    rows.append({"type": "assistant", "message": {"id": "y", "usage": {"input_tokens": 5}}})
    t.write_text("\n".join(json.dumps(r) for r in rows), encoding="utf-8")
    assert workers.transcript_tokens(str(t)) == {"input": 10, "output": 1, "cache_read": 0, "cache_write": 0}
