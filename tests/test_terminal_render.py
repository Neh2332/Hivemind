from __future__ import annotations

import json
from pathlib import Path

from hivemind import approvals, securitylog
from hivemind.paths import WorkspacePaths
from hivemind.store.files import create_task
from hivemind.tui.app import HivemindApp
from hivemind.tui.approval import DecisionDialog
from hivemind.tui.terminal import ClaudeSession, clean_output, conversation_text, split_incomplete


def session(rows: int = 6, cols: int = 30) -> ClaudeSession:
    return ClaudeSession(Path("."), ["x"], rows=rows, cols=cols)


def frame_lines(s: ClaudeSession) -> list[str]:
    s.snapshot(force=True)
    return ["".join(c[0] for c in row).rstrip() for row in s.frame]


def test_unsupported_sequences_are_removed():
    data, clips = clean_output("a\x1b[<ub\x1b[>4mc\x1b[>0qd\x1b[?u e\x1b[4:3mf\x1b[38:2::255:0:0mg")
    assert "u" not in data.replace("\x1b[?u", "")
    assert "\x1b[>4m" not in data and "\x1b[<u" not in data
    assert "\x1b[4mf" in data and "\x1b[38;2;255;0;0mg" in data
    assert clips == []


def test_osc52_is_captured_for_clipboard():
    import base64

    payload = base64.b64encode(b"copied text").decode()
    data, clips = clean_output(f"x\x1b]52;c;{payload}\x07y")
    assert data == "xy" and clips == ["copied text"]


def test_split_incomplete_carries_partial_sequences():
    assert split_incomplete("abc\x1b[3") == ("abc", "\x1b[3")
    assert split_incomplete("abc\x1b[3m") == ("abc\x1b[3m", "")
    assert split_incomplete("abc\x1b") == ("abc", "\x1b")
    s = session()
    s.feed("hello\x1b[")
    s.feed("<u world")
    assert frame_lines(s)[0] == "hello world"


def test_sync_frames_hide_half_drawn_updates():
    s = session()
    s.feed("first frame")
    s.snapshot()
    s.feed("\x1b[?2026h\x1b[H\x1b[2Jsecond")
    assert not s.snapshot()
    assert "".join(c[0] for c in s.frame[0]).rstrip() == "first frame"
    s.feed(" frame\x1b[?2026l")
    assert s.snapshot()
    assert "".join(c[0] for c in s.frame[0]).rstrip() == "second frame"


def test_no_tearing_when_frame_split_across_chunks():
    s = session()
    s.feed("\x1b[?2026h\x1b[Hline one\r\n")
    s.snapshot()
    assert all(not "".join(c[0] for c in row).strip() for row in s.frame)
    s.feed("line two\x1b[?2026l")
    s.snapshot()
    assert [ln for ln in frame_lines(s) if ln] == ["line one", "line two"]


def test_selection_text_and_all_text():
    s = session(rows=4, cols=20)
    s.feed("alpha beta\r\ngamma delta\r\nepsilon")
    s.snapshot(force=True)
    assert s.frame_text((6, 0), (4, 1)) == "beta\ngamma"
    assert s.frame_text((4, 1), (6, 0)) == "beta\ngamma"
    assert "epsilon" in s.all_text()


def test_mouse_mode_tracking():
    s = session()
    s.feed("\x1b[?1000h\x1b[?1006h")
    assert s.mouse_tracking
    s.feed("\x1b[?1000l")
    assert not s.mouse_tracking


def test_conversation_text(tmp_path):
    p = tmp_path / "t.jsonl"
    lines = [
        {"type": "user", "message": {"content": "hello there"}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "hi, how can I help"}]}},
        {"type": "user", "isMeta": True, "message": {"content": "meta"}},
    ]
    p.write_text("\n".join(json.dumps(x) for x in lines), encoding="utf-8")
    text = conversation_text(p)
    assert "You: hello there" in text and "Claude: hi, how can I help" in text and "meta" not in text


async def test_approval_popup_writes_decision(ws):
    hm = ws / ".hivemind"
    rid = approvals.request(hm, {"agent": "dev", "tool": "Bash", "detail": "git push origin main", "reason": "It pushes to a remote.", "task": None})
    app = HivemindApp(root=ws)
    async with app.run_test(size=(160, 44)) as pilot:
        for _ in range(30):
            await pilot.pause(0.1)
            if isinstance(app.screen, DecisionDialog):
                break
        assert isinstance(app.screen, DecisionDialog)
        assert approvals.ui_alive(hm)
        assert app.focused is app.screen.query_one("#opt-reject")
        await pilot.click("#opt-approve")
        await pilot.pause(0.2)
    decided = json.loads((approvals.queue_dir(hm) / "decided" / f"{rid}.json").read_text(encoding="utf-8"))
    assert not (hm / "approvals").exists()
    assert decided["decision"] == "approve"


def test_approval_dialog_shows_summary_and_plain_button_names():
    from hivemind.tui.approval import approval_dialog

    entry = {"tool": "Bash", "detail": "rm -rf build", "agent": "dev", "summary": "Deletes files or folders, including everything inside them.", "risk": "high"}
    dialog = approval_dialog(entry, "demo")
    labels = {key: label for label, key, _ in dialog.options}
    assert labels == {"reject": "Deny (n)", "always": "Always approve this command", "approve": "Approve (y)"}
    assert dialog.summary.startswith("Deletes files") and dialog.risk == "high"
    other = approval_dialog({"tool": "Edit", "detail": "a.py", "agent": "dev"}, "demo")
    assert {key: label for label, key, _ in other.options}["always"] == "Always approve this action"


async def test_injection_popup_allow_resumes_task(ws):
    paths = WorkspacePaths(ws)
    t = create_task(paths, "Research")
    entry = {"ts": "2026-11-07T00:00:00Z", "kind": "injection", "agent": "researcher", "source": f".hivemind/research/{t.id:04d}-x.md",
             "task": t.id, "detail": "instruction pattern: ignore your instructions", "status": "open"}
    paths.security_log.write_text(json.dumps(entry) + "\n", encoding="utf-8")
    paths.state.write_text(json.dumps({"blocked_tasks": {str(t.id): "injection suspected"}}), encoding="utf-8")
    app = HivemindApp(root=ws)
    async with app.run_test(size=(160, 44)) as pilot:
        for _ in range(30):
            await pilot.pause(0.1)
            if isinstance(app.screen, DecisionDialog):
                break
        assert isinstance(app.screen, DecisionDialog)
        await pilot.press("y")
        await pilot.pause(0.3)
    state = json.loads(paths.state.read_text(encoding="utf-8"))
    assert str(t.id) not in state.get("blocked_tasks", {})
    assert securitylog.load(paths.hm)[0]["status"] == "dismissed"


def test_scrolling_up_never_changes_the_live_screen():
    live = session(rows=8, cols=40)
    ref = session(rows=8, cols=40)
    first = "".join(f"old line {i}\r\n" for i in range(60))
    for s in (live, ref):
        s.feed(first)
    live.snapshot()
    live.scroll(-10)
    assert live.snapshot()
    shown = ["".join(c[0] for c in row).rstrip() for row in live.frame]
    assert shown[0] == "old line 43" and "Scrolled up 10 lines" in shown[-1]
    more = "".join(f"new line {i}\r\n" for i in range(5)) + "\x1b[3A\x1b[2Kspinner one\x1b[1B\r\x1b[2Kspinner two"
    for s in (live, ref):
        s.feed(more)
    live.snapshot()
    still = ["".join(c[0] for c in row).rstrip() for row in live.frame]
    assert still[0] == "old line 43"
    assert live.text() == ref.text()
    assert "spinner one" in live.text() and "old line" not in live.text().split("spinner")[1]
    live.to_bottom()
    live.snapshot()
    assert ["".join(c[0] for c in row).rstrip() for row in live.frame] == live.text().split("\n")


def test_fullscreen_mode_keeps_the_normal_screen_and_history_separate():
    s = session(rows=6, cols=30)
    s.feed("".join(f"chat {i}\r\n" for i in range(10)) + "prompt>")
    before = s.text()
    history = len(s.screen.history)
    s.feed("\x1b[?1049h\x1b[H\x1b[2J" + "".join(f"full {i}\r\n" for i in range(20)))
    assert len(s.screen.history) == history
    assert "chat" not in s.text()
    s.scroll(-5)
    assert not s.scrolled
    s.feed("\x1b[?1049l")
    assert s.text() == before
    assert "full" not in s.all_text()


def test_overwritten_wide_character_does_not_shift_the_line():
    s = session(rows=5, cols=20)
    s.feed("\U0001f642AB\x1b[1;2HXY")
    s.snapshot(force=True)
    row = s.frame[0]
    assert len(row) == 20
    assert "".join(c[0] for c in row).rstrip() == " XYB"
    s.feed("\x1b[2;1H中文ok✔️z")
    s.snapshot(force=True)
    from rich.cells import cell_len

    for row in s.frame:
        assert sum(cell_len(c[0]) if c[0] else 0 for c in row) == 20


def test_emoji_variation_selector_and_joiners_do_not_drop_text():
    s = session(rows=5, cols=30)
    s.feed("a\u2714\ufe0fz done\r\n")
    s.feed("\U0001f468\u200d\U0001f469\u200d\U0001f467 family\r\n")
    s.feed("\U0001f44d\U0001f3fd ok\u200b!\r\n")
    lines = s.text().split("\n")
    assert lines[0] == "a\u2714 z done"
    assert lines[1] == "\U0001f468 family"
    assert lines[2] == "\U0001f44d ok!"
    s.feed("\x1b[1;1Ha\u2714\ufe0f\x1b[2Cy")
    assert s.text().split("\n")[0] == "a\u2714 z yone"


def test_scroll_up_and_down_sequences():
    s = session(rows=4, cols=10)
    s.feed("a\r\nb\r\nc\r\nd\x1b[1S")
    assert s.text().split("\n")[:3] == ["b", "c", "d"]
    s.feed("\x1b[1T")
    assert s.text().split("\n")[:4] == ["", "b", "c", "d"]
    s.feed("\x1b[4;1Hx\x1b[3b")
    assert s.text().split("\n")[3] == "xxxx"


async def test_view_shows_scroll_hint_and_returns_on_key(ws):
    import sys

    from hivemind import launch
    from hivemind.tui.terminal import TerminalView

    prog = "import sys\nfor i in range(200): print('line', i)\nsys.stdout.flush()\nfor line in sys.stdin: print('got', line.strip(), flush=True)\n"
    launch_args = launch.claude_args
    launch.claude_args = lambda root, resume=True, session_id=None: [sys.executable, "-u", "-c", prog]
    try:
        app = HivemindApp(root=ws, start_chat=True)
        async with app.run_test(size=(140, 40)) as pilot:
            s = None
            for _ in range(100):
                await pilot.pause(0.05)
                s = app.sessions.get(str(ws))
                if s and "line 199" in s.text():
                    break
            term = app.screen.query_one(TerminalView)
            await pilot.pause(0.2)
            from types import SimpleNamespace

            for _ in range(4):
                term.on_mouse_scroll_up(SimpleNamespace(x=5, y=5, stop=lambda: None))
            await pilot.pause(0.2)
            assert s.scrolled
            last = "".join(seg.text for seg in term.render_line(term.size.height - 1))
            assert "Scrolled up" in last
            await pilot.press("h", "i", "enter")
            for _ in range(60):
                await pilot.pause(0.05)
                if "got hi" in s.text():
                    break
            assert not s.scrolled and "got hi" in s.text()
    finally:
        launch.claude_args = launch_args
