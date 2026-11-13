from __future__ import annotations

import json
from datetime import datetime, timedelta

from hivemind import autopilot as ap

NOW = datetime(2026, 11, 12, 15, 5)
CONT = ("continue", "")
DONE = ("done", "")


def running(**extra) -> dict:
    state = ap.mark_sent(ap.start(ap.default_state(), NOW), NOW)
    state.update(extra)
    return state


def test_prompt_is_exact():
    assert ap.prompt() == (
        "Build the next task: run bd ready --json, take the top issue and claim it with bd update <id> --claim. "
        "Make the smallest complete change that does it, with a test. Run the project's checks. "
        "If they pass, close the issue with bd close <id> -r \"<one line on what changed>\". "
        "Report what you changed. If nothing is ready, say so and stop.\n\n"
        "You are running in Hivemind Autopilot. End your reply with exactly one line: "
        "AUTOPILOT: done (bd ready is empty), AUTOPILOT: continue (more to do), or AUTOPILOT: blocked <reason>."
    )


def test_default_shape():
    state = ap.default_state()
    assert set(state) == {"on", "state", "breaker", "loops", "max_loops", "hour", "sent_this_hour", "max_per_hour",
                          "no_progress", "same_error", "last_error", "missing_status", "last_status", "last_reason",
                          "last_stop_ts", "baseline", "started", "updated", "history"}
    assert state["max_loops"] == 25 and state["max_per_hour"] == 30 and state["breaker"] == "closed"


def test_parse_status():
    assert ap.parse_status("did things\nAUTOPILOT: continue") == ("continue", "")
    assert ap.parse_status("AUTOPILOT: continue\nmore\nautopilot: DONE") == ("done", "")
    assert ap.parse_status("x\nAUTOPILOT: blocked - tests need a database") == ("blocked", "tests need a database")
    assert ap.parse_status("AUTOPILOT: blocked: no token") == ("blocked", "no token")
    assert ap.parse_status("nothing here") is None
    assert ap.parse_status("") is None
    assert ap.parse_status("AUTOPILOT: donezo") is None


def test_start_stop_reset():
    state = ap.start(ap.default_state(), NOW, max_loops=5, max_per_hour=7)
    assert state["on"] and state["state"] == "waiting" and state["max_loops"] == 5 and state["max_per_hour"] == 7
    state = ap.stop(state, NOW, "Stopped by you.")
    assert not state["on"] and state["state"] == "stopped" and state["last_reason"] == "Stopped by you."
    state["breaker"] = "open"
    state["loops"] = 4
    assert not ap.start(state, NOW)["on"]
    state = ap.reset(state, NOW)
    assert state["breaker"] == "closed" and state["state"] == "off" and state["loops"] == 0 and not state["on"]
    assert state["history"][-1]["to"] == "closed"


def test_done_needs_both_signals():
    state, action = ap.turn_ended(running(), NOW, DONE, True, 0, "")
    assert action == "done" and state["state"] == "done" and not state["on"]
    _state, action = ap.turn_ended(running(), NOW, DONE, True, 2, "")
    assert action == "send"
    _state, action = ap.turn_ended(running(), NOW, CONT, True, 0, "")
    assert action == "send"


def test_missing_status_twice_opens():
    state, action = ap.turn_ended(running(), NOW, None, True, 1, "")
    assert action == "send" and state["missing_status"] == 1
    state, action = ap.turn_ended(state, NOW, None, True, 1, "")
    assert action == "stop" and state["breaker"] == "open" and state["state"] == "open"
    assert state["last_reason"] == ap.MISSING_REASON
    state, _ = ap.turn_ended(running(missing_status=1), NOW, CONT, True, 1, "")
    assert state["missing_status"] == 0


def test_blocked_opens():
    state, action = ap.turn_ended(running(), NOW, ("blocked", "needs a key"), True, 1, "")
    assert action == "stop" and state["breaker"] == "open" and "needs a key" in state["last_reason"]


def test_no_progress_half_open_then_open():
    state = running()
    state, action = ap.turn_ended(state, NOW, CONT, False, 1, "")
    assert action == "send" and state["breaker"] == "closed"
    state, action = ap.turn_ended(state, NOW, CONT, False, 1, "")
    assert action == "send" and state["breaker"] == "half-open"
    state, action = ap.turn_ended(state, NOW, CONT, False, 1, "")
    assert action == "stop" and state["breaker"] == "open" and not state["on"]
    assert [h["to"] for h in state["history"]] == ["half-open", "open"]


def test_progress_closes_half_open():
    state = running(breaker="half-open", no_progress=2)
    state, action = ap.turn_ended(state, NOW, CONT, True, 1, "")
    assert action == "send" and state["breaker"] == "closed" and state["no_progress"] == 0
    assert state["history"][-1]["to"] == "closed"


def test_same_error_five_times_opens_even_with_progress():
    state = running()
    for _ in range(4):
        state, action = ap.turn_ended(state, NOW, CONT, True, 1, "Error: boom")
        assert action == "send"
    assert state["same_error"] == 4
    state, action = ap.turn_ended(state, NOW, CONT, True, 1, "Error: boom")
    assert action == "stop" and state["breaker"] == "open" and state["same_error"] == 5
    state, _ = ap.turn_ended(running(same_error=4, last_error="Error: boom"), NOW, CONT, True, 1, "Error: other")
    assert state["same_error"] == 1 and state["last_error"] == "Error: other"
    state, _ = ap.turn_ended(running(same_error=4, last_error="Error: boom"), NOW, CONT, True, 1, "")
    assert state["same_error"] == 0 and state["last_error"] == ""


def test_loop_limit_stops():
    state = running(max_loops=2, loops=1)
    state, action = ap.turn_ended(state, NOW, CONT, True, 1, "")
    assert action == "stop" and state["state"] == "stopped" and state["last_reason"] == ap.LOOP_LIMIT_REASON


def test_may_send_gates():
    state = running()
    assert ap.may_send(state, NOW, 0, False, False) == "stop"
    assert ap.may_send(state, NOW, 1, False, True) == "wait"
    assert ap.may_send(state, NOW, 0, True, True) == "wait"
    assert ap.may_send(state, NOW, 0, False, True) == "send"
    full = running(max_per_hour=1)
    assert ap.may_send(full, NOW, 0, False, True) == "wait"
    assert "prompts this hour" in ap.wait_reason(full, NOW, 0, False)
    later = NOW + timedelta(hours=1)
    assert ap.may_send(full, later, 0, False, True) == "send"


def test_mark_sent_rolls_the_hour():
    state = ap.mark_sent(running(), NOW)
    assert state["sent_this_hour"] == 2 and state["hour"] == "2026111215" and state["state"] == "running"
    state = ap.mark_sent(state, NOW + timedelta(hours=1))
    assert state["sent_this_hour"] == 1 and state["hour"] == "2026111216"


def test_history_is_capped():
    state = running()
    for _ in range(60):
        state["breaker"] = "closed"
        state["no_progress"] = 1
        state, _ = ap.turn_ended(state, NOW, CONT, False, 1, "")
    assert len(state["history"]) == 50


def test_load_and_save(tmp_path):
    (tmp_path / ".hivemind").mkdir()
    assert ap.load(tmp_path) == ap.default_state()
    state = running()
    state["extra"] = {"kept": True}
    ap.save(tmp_path, state)
    assert ap.load(tmp_path) == state
    (tmp_path / ".hivemind" / "autopilot.json").write_text(json.dumps({"state": "weird", "loops": "x", "breaker": 3}), encoding="utf-8")
    loaded = ap.load(tmp_path)
    assert loaded["state"] == "off" and loaded["loops"] == 0 and loaded["breaker"] == "closed"
    (tmp_path / ".hivemind" / "autopilot.json").write_text("{bad", encoding="utf-8")
    assert ap.load(tmp_path) == ap.default_state()
