from __future__ import annotations

import json

import pytest

from hivemind import resume
from hivemind.autopilot import AUTOPILOT_SUFFIX

NOW = 1_000_000.0
STOP = "2026-11-22T15:00:04Z"
TERM = "a1b2c3d4e5f6"


def limit(text: str, error: str = "rate_limit", ts: str = STOP) -> dict:
    return {"ts": ts, "error": error, "text": text}


@pytest.mark.parametrize("text, error, expected", [
    ("You've hit your session limit · resets 3pm (Europe/London)", "rate_limit", "five_hour"),
    ("You've hit your 5-hour limit · resets 3pm", "rate_limit", "five_hour"),
    ("You've hit your weekly limit · resets Mon 9am", "rate_limit", "seven_day"),
    ("You've hit your limit · resets 3pm", "rate_limit", "generic"),
    ("Usage limit reached", "rate_limit", "generic"),
    ("You've hit your Opus limit · resets 3pm", "rate_limit", "other"),
    ("Request rejected (429) · this may be a temporary capacity issue.", "rate_limit", None),
    ("You've hit your monthly spend limit · /usage-credits to raise it", "rate_limit", None),
    ("Usage credits required for 1M context", "rate_limit", None),
    ("You've hit your session limit · resets 3pm", "overloaded", None),
    ("", "rate_limit", None),
])
def test_classify(text, error, expected):
    assert resume.classify(limit(text, error)) == expected


def test_classify_handles_missing_or_odd_input():
    assert resume.classify(None) is None
    assert resume.classify({"error": "rate_limit"}) is None
    assert resume.classify({"error": "rate_limit", "text": 5}) is None
    assert resume.classify("x") is None


def windows(five=None, seven=None) -> dict:
    out = {}
    if five:
        out["five_hour"] = {"used_percentage": five[0], "resets_at": five[1]}
    if seven:
        out["seven_day"] = {"used_percentage": seven[0], "resets_at": seven[1]}
    return out


def test_pick_reset_named_window():
    w = windows((100, NOW + 100), (50, NOW + 9000))
    assert resume.pick_reset("five_hour", w, NOW) == ("five_hour", NOW + 100)
    assert resume.pick_reset("seven_day", w, NOW) == ("seven_day", NOW + 9000)


def test_pick_reset_named_window_missing_or_past():
    assert resume.pick_reset("five_hour", windows(seven=(50, NOW + 9000)), NOW) is None
    assert resume.pick_reset("five_hour", windows((100, NOW - 1)), NOW) is None
    assert resume.pick_reset("five_hour", windows((100, NOW)), NOW) is None
    assert resume.pick_reset("seven_day", {"seven_day": {"used_percentage": 1, "resets_at": "x"}}, NOW) is None


def test_pick_reset_generic_takes_the_highest_percent_then_the_later_reset():
    assert resume.pick_reset("generic", windows((100, NOW + 100), (60, NOW + 9000)), NOW) == ("five_hour", NOW + 100)
    assert resume.pick_reset("generic", windows((40, NOW + 100), (90, NOW + 9000)), NOW) == ("seven_day", NOW + 9000)
    assert resume.pick_reset("generic", windows((100, NOW + 100), (100, NOW + 9000)), NOW) == ("seven_day", NOW + 9000)
    assert resume.pick_reset("generic", windows((100, NOW - 5), (30, NOW + 9000)), NOW) == ("seven_day", NOW + 9000)


def test_pick_reset_nothing_live_or_other_kind():
    assert resume.pick_reset("generic", windows((100, NOW - 5), (100, NOW - 6)), NOW) is None
    assert resume.pick_reset("generic", {}, NOW) is None
    assert resume.pick_reset("other", windows((100, NOW + 100)), NOW) is None


def arm(state=None, text="You've hit your session limit · resets 3pm", ts=STOP, w=None):
    return resume.arm(state or resume.default_state(), limit(text, ts=ts), term=TERM, account="default", session_id="sid",
                      windows=w if w is not None else windows((100, NOW + 3600)), now=NOW)


def test_arm_sets_due_two_minutes_after_the_reset():
    state = arm()
    assert state["state"] == "armed" and state["window"] == "five_hour"
    assert state["resets_at"] == NOW + 3600 and state["due"] == NOW + 3600 + 120 and state["reason"] == ""
    assert state["stop_ts"] == STOP and state["term"] == TERM and state["account"] == "default" and state["session_id"] == "sid"
    assert state["text"].startswith("You've hit your session limit")


def test_arm_is_a_no_op_for_the_same_stop_or_nothing_to_arm():
    state = arm()
    assert resume.arm(state, limit("You've hit your session limit", ts=STOP), term=TERM, account="x", session_id="s",
                      windows=windows((100, NOW + 5000)), now=NOW) is state
    default = resume.default_state()
    assert resume.arm(default, None, term=TERM, account="", session_id="", windows={}, now=NOW) is default
    assert resume.arm(default, limit("Request rejected (429)"), term=TERM, account="", session_id="", windows={}, now=NOW) is default
    assert resume.arm(default, {"error": "rate_limit", "text": "You've hit your session limit"}, term=TERM, account="", session_id="",
                      windows={}, now=NOW) is default


def test_arm_unknown_for_a_model_limit_or_no_live_window():
    other = arm(text="You've hit your Opus limit · resets 3pm")
    assert other["state"] == "unknown" and other["reason"] == resume.UNKNOWN_REASON and other["stop_ts"] == STOP
    none = arm(w={})
    assert none["state"] == "unknown" and none["resets_at"] == 0 and none["due"] == 0
    past = arm(w=windows((100, NOW - 10)))
    assert past["state"] == "unknown"


def test_arm_loop_guard_skips_the_same_reset():
    sent = resume.mark_sent(arm(), NOW + 4000)
    again = arm(sent, ts="2026-11-22T16:05:00Z", w=windows((100, NOW + 3600)))
    assert again["state"] == "skipped" and again["reason"] == resume.LOOP_REASON


def test_arm_after_sent_rearms_for_the_next_window():
    sent = resume.mark_sent(arm(), NOW + 4000)
    again = arm(sent, ts="2026-11-22T16:05:00Z", w=windows((100, NOW + 20000)))
    assert again["state"] == "armed" and again["due"] == NOW + 20120 and again["sent_for"] == NOW + 3600


def decide(state=None, now=None, **kw):
    state = state or arm()
    facts = dict(enabled=True, terminal=True, started=True, busy=False, approvals=0, paused=False, moved=False,
                 typed_after=False, switched=False, output_idle=60.0, input_idle=60.0)
    facts.update(kw)
    return resume.decide(state, state["due"] + 1 if now is None else now, **facts)


def test_decide_does_nothing_unless_armed_or_sent():
    for name in ("idle", "skipped", "unknown", "failed"):
        assert decide({**arm(), "state": name}) == ("none", "", 0)


def test_decide_gate_order():
    assert decide(enabled=False) == ("none", "", 0)
    assert decide(moved=True, enabled=False) == ("none", "", 0)
    assert decide(moved=True, typed_after=True) == ("skip", resume.MOVED_REASON, 0)
    assert decide(typed_after=True) == ("skip", resume.TYPED_REASON, 0)
    assert decide(moved=True, now=NOW)[0] == "skip"
    assert decide(terminal=False, started=False, busy=True, approvals=2, paused=True, output_idle=0) == ("wait", resume.NO_TERMINAL_REASON, resume.RECHECK_S)
    assert decide(started=False, busy=True, approvals=2, paused=True, output_idle=0)[1] == resume.NOT_READY_REASON
    assert decide(busy=True, approvals=2, paused=True, output_idle=0)[1] == resume.NOT_READY_REASON
    assert decide(started=False)[1] == resume.NOT_READY_REASON
    assert decide(approvals=1, paused=True, output_idle=0)[1] == resume.APPROVAL_REASON
    assert decide(paused=True, output_idle=0)[1] == resume.PAUSED_REASON
    assert decide(output_idle=1.0) == ("wait", resume.QUIET_REASON, resume.QUIET_S)
    assert decide(input_idle=4.9) == ("wait", resume.QUIET_REASON, resume.QUIET_S)
    assert decide(output_idle=5.0, input_idle=5.0) == ("send", "", 0)


def test_decide_waits_until_due_and_caps_the_delay():
    state = arm()
    assert decide(now=state["due"] - 10) == ("wait", "", 10)
    assert decide(now=state["due"] - 5000) == ("wait", "", resume.CAP_S)
    assert decide(now=state["due"]) == ("send", "", 0)


def test_decide_skips_another_chat_right_after_typing():
    assert decide(same_chat=False) == ("skip", resume.OTHER_CHAT, 0)
    assert decide(same_chat=False, now=NOW) == ("skip", resume.OTHER_CHAT, 0)
    assert decide(same_chat=False, typed_after=True)[1] == resume.TYPED_REASON
    assert decide(same_chat=False, moved=True)[1] == resume.MOVED_REASON
    assert decide(same_chat=False, enabled=False) == ("none", "", 0)
    assert decide(same_chat=True)[0] == "send"


def test_decide_sent_wait_is_capped():
    state = sent_state(NOW + 100000)
    assert decide(state, NOW)[0] == "wait" and decide(state, NOW)[2] == resume.CAP_S
    assert decide(sent_state(), NOW + 20)[2] == resume.CHECK_SENT_S - 20


def test_decide_switched_makes_it_due_now():
    assert decide(now=NOW, switched=True)[0] == "send"
    assert decide(now=NOW)[0] == "wait"
    assert decide(now=NOW, switched=True, typed_after=True)[0] == "skip"


def sent_state(at=NOW) -> dict:
    return {**resume.mark_sent(arm(), at), "reason": ""}


def test_decide_sent_branches():
    state = sent_state()
    assert decide(state, NOW + 5, moved=True) == ("done", "", 0)
    assert decide(state, NOW + 5, busy=True) == ("done", "", 0)
    assert decide(state, NOW + 59) == ("wait", "", 1)
    assert decide(state, NOW + 20)[2] == resume.CHECK_SENT_S - 20
    assert decide(state, NOW + 60) == ("fail", resume.FAIL_REASON, 0)
    assert decide(state, NOW + 61, enabled=False)[0] == "fail"
    assert decide(state, NOW + 61, moved=True)[0] == "done"


def test_cancel_only_changes_open_states():
    for name in ("armed", "unknown", "failed"):
        out = resume.cancel({**arm(), "state": name}, "why")
        assert out["state"] == "skipped" and out["reason"] == "why"
    for name in ("idle", "sent", "skipped"):
        state = {**arm(), "state": name}
        assert resume.cancel(state, "why") is state


def test_mark_sent_records_the_reset_and_time():
    out = resume.mark_sent({**arm(), "reason": "x"}, NOW + 5000)
    assert out["state"] == "sent" and out["sent_for"] == NOW + 3600 and out["sent_at"] == NOW + 5000 and out["reason"] == ""


def write_events(ws, *lines: str) -> None:
    (ws / ".hivemind" / "events.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")


def ev(kind: str, ts: str, agent: str | None = None) -> str:
    row = {"ts": ts, "type": kind}
    if agent is not None:
        row["agent"] = agent
    return json.dumps(row)


def test_moved_on_sees_a_manager_prompt_or_stop_after(ws):
    write_events(ws, ev("prompt", "2026-11-22T15:00:05Z"))
    assert resume.moved_on(ws, STOP)
    write_events(ws, ev("stop", "2026-11-22T15:00:05Z", "manager"))
    assert resume.moved_on(ws, STOP)


def test_moved_on_ignores_older_other_and_unrelated_events(ws):
    write_events(ws, ev("prompt", STOP), ev("stop", "2026-11-22T15:00:03Z"), ev("stop", "2026-11-22T15:09:00Z", "dev"),
                 ev("tool", "2026-11-22T15:09:00Z"), ev("session_start", "2026-11-22T15:09:00Z"))
    assert not resume.moved_on(ws, STOP)


def test_moved_on_skips_bad_lines_and_missing_files(ws):
    (ws / ".hivemind" / "events.jsonl").unlink(missing_ok=True)
    assert not resume.moved_on(ws, STOP)
    write_events(ws, "not json", "[1, 2]", '{"ts": 5, "type": "prompt"}', ev("prompt", "2026-11-22T15:00:09Z"))
    assert resume.moved_on(ws, STOP)


def test_moved_on_drops_the_first_partial_line_of_a_truncated_tail(ws):
    filler = ev("tool", "2026-11-22T14:00:00Z")
    path = ws / ".hivemind" / "events.jsonl"
    path.write_text(" " * (resume.TAIL_BYTES + 100) + ev("prompt", "2026-11-22T16:00:00Z") + f"\n{filler}\n", encoding="utf-8")
    assert not resume.moved_on(ws, STOP)
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(ev("stop", "2026-11-22T16:00:01Z") + "\n")
    assert resume.moved_on(ws, STOP)


@pytest.mark.parametrize("data, expected", [
    ("abc", True), ("\r", True), ("\x1b", False), ("\x1b[I", False), ("\x1b[O", False), ("\x1b[<64;10;5M", False),
    ("\x1b[A", False), ("\x1bOP", False), ("x\x1b[A", True), ("", False), ("\x1b[200~hi\x1b[201~", True),
])
def test_typed(data, expected):
    assert resume.typed(data) is expected


def test_load_missing_or_corrupt_gives_defaults(ws):
    assert resume.load(ws) == resume.default_state()
    path = ws / ".hivemind" / "resume.json"
    for content in ("not json", "[1]", "", "{"):
        path.write_text(content, encoding="utf-8")
        assert resume.load(ws) == resume.default_state()


def test_load_checks_every_field(ws):
    path = ws / ".hivemind" / "resume.json"
    path.write_text(json.dumps({
        "state": "bogus", "stop_ts": 5, "term": "../x", "account": ["a"], "window": "hourly", "resets_at": -3, "due": "soon",
        "sent_for": True, "sent_at": 12.5, "text": "t" * 10_000, "reason": "r" * 400, "extra": 1,
    }), encoding="utf-8")
    state = resume.load(ws)
    assert state["state"] == "idle" and state["stop_ts"] == "" and state["term"] == "" and state["account"] == ""
    assert state["window"] == "" and state["resets_at"] == 0 and state["due"] == 0 and state["sent_for"] == 0
    assert state["sent_at"] == 12.5 and len(state["text"]) == 300 and len(state["reason"]) == 300 and "extra" not in state


def test_load_rejects_nan_and_infinity(ws):
    (ws / ".hivemind" / "resume.json").write_text('{"due": NaN, "resets_at": Infinity, "sent_at": -Infinity}', encoding="utf-8")
    state = resume.load(ws)
    assert state["due"] == 0 and state["resets_at"] == 0 and state["sent_at"] == 0


def test_save_round_trips_and_stamps_updated(ws):
    saved = resume.save(ws, arm(), now=NOW)
    assert saved["updated"] == "1970-01-12T13:46:40Z"
    assert resume.load(ws) == saved
    assert saved["state"] == "armed" and saved["term"] == TERM


def test_prompt_adds_the_autopilot_suffix_only_when_on():
    assert resume.prompt(False) == resume.MESSAGE
    assert resume.prompt(True) == resume.MESSAGE + "\n\n" + AUTOPILOT_SUFFIX
    assert resume.prompt(True).endswith(AUTOPILOT_SUFFIX)
