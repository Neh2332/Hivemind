from __future__ import annotations

import copy
import json
import re
from datetime import datetime
from pathlib import Path

from hivemind import atomicio

MAX_LOOPS = 25
MAX_PER_HOUR = 30
HALF_OPEN_AT = 2
OPEN_AT = 3
SAME_ERROR_AT = 5
MISSING_STATUS_AT = 2
HISTORY_CAP = 50
STATES = ("off", "running", "waiting", "done", "stopped", "open")

BUILD_NEXT = (
    "Build the next task: run bd ready --json, take the top issue and claim it with bd update <id> --claim. "
    "Make the smallest complete change that does it, with a test. Run the project's checks. "
    "If they pass, close the issue with bd close <id> -r \"<one line on what changed>\". "
    "Report what you changed. If nothing is ready, say so and stop."
)
AUTOPILOT_SUFFIX = (
    "You are running in Hivemind Autopilot. End your reply with exactly one line: "
    "AUTOPILOT: done (bd ready is empty), AUTOPILOT: continue (more to do), or AUTOPILOT: blocked <reason>."
)
STATUS_RE = re.compile(r"^[ \t]*AUTOPILOT:\s*(done|continue|blocked)\b[ \t:-]*(.*)$", re.M | re.I)
MISSING_REASON = "Claude ended two turns without a status line; usage limit or interruption?"
LOOP_LIMIT_REASON = "Reached the loop limit"


def _file(root: Path) -> Path:
    return Path(root) / ".hivemind" / "autopilot.json"


def _iso(now: datetime) -> str:
    return now.astimezone().isoformat(timespec="seconds")


def _hour(now: datetime) -> str:
    return now.strftime("%Y%m%d%H")


def default_state() -> dict:
    return {
        "on": False, "state": "off", "breaker": "closed", "loops": 0, "max_loops": MAX_LOOPS,
        "hour": "", "sent_this_hour": 0, "max_per_hour": MAX_PER_HOUR,
        "no_progress": 0, "same_error": 0, "last_error": "", "missing_status": 0,
        "last_status": "", "last_reason": "", "last_stop_ts": "", "baseline": {"tree": "", "closed": 0},
        "started": None, "updated": "", "history": [],
    }


def _merged(data: object) -> dict:
    state = default_state()
    if not isinstance(data, dict):
        return state
    for key, value in data.items():
        if key not in state or type(value) is type(state[key]) or state[key] is None:
            state[key] = value
    if state["state"] not in STATES:
        state["state"] = "off"
    if state["breaker"] not in ("closed", "half-open", "open"):
        state["breaker"] = "closed"
    if not isinstance(state["history"], list):
        state["history"] = []
    return state


def load(root: Path) -> dict:
    try:
        data = json.loads(_file(root).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        data = None
    return _merged(data)


def save(root: Path, state: dict) -> None:
    atomicio.write_json(_file(root), state)


def _touch(state: dict, now: datetime) -> dict:
    state["updated"] = _iso(now)
    return state


def _breaker(state: dict, now: datetime, to: str, reason: str) -> None:
    if state["breaker"] == to:
        return
    state["history"] = [*state["history"], {"ts": _iso(now), "loop": state["loops"], "from": state["breaker"], "to": to,
                                            "reason": reason}][-HISTORY_CAP:]
    state["breaker"] = to


def _open(state: dict, now: datetime, reason: str) -> None:
    _breaker(state, now, "open", reason)
    state["on"] = False
    state["state"] = "open"
    state["last_reason"] = reason


def start(state: dict, now: datetime, max_loops: int | None = None, max_per_hour: int | None = None) -> dict:
    state = copy.deepcopy(state)
    if state["breaker"] == "open":
        return _touch(state, now)
    if max_loops is not None:
        state["max_loops"] = int(max_loops)
    if max_per_hour is not None:
        state["max_per_hour"] = int(max_per_hour)
    state.update({"on": True, "state": "waiting", "loops": 0, "no_progress": 0, "same_error": 0, "last_error": "",
                  "missing_status": 0, "last_status": "", "last_reason": "Waiting for Claude to finish its turn.",
                  "started": _iso(now)})
    return _touch(state, now)


def stop(state: dict, now: datetime, reason: str) -> dict:
    state = copy.deepcopy(state)
    state["on"] = False
    if state["state"] not in ("done", "open"):
        state["state"] = "stopped"
    state["last_reason"] = reason
    return _touch(state, now)


def reset(state: dict, now: datetime) -> dict:
    state = copy.deepcopy(state)
    _breaker(state, now, "closed", "Reset by you")
    state.update({"on": False, "state": "off", "loops": 0, "sent_this_hour": 0, "no_progress": 0, "same_error": 0,
                  "last_error": "", "missing_status": 0, "last_status": "", "last_reason": ""})
    return _touch(state, now)


def parse_status(tail: str) -> tuple[str, str] | None:
    found = STATUS_RE.findall(tail or "")
    if not found:
        return None
    kind, reason = found[-1]
    return kind.lower(), reason.strip()


def turn_ended(state: dict, now: datetime, status: tuple[str, str] | None, progress: bool, ready_count: int,
               error_line: str) -> tuple[dict, str]:
    state = copy.deepcopy(state)
    _touch(state, now)
    state["loops"] += 1
    kind, reason = status if status else ("", "")
    state["last_status"] = f"AUTOPILOT: {kind} {reason}".strip() if status else ""
    if status is None:
        state["missing_status"] += 1
        if state["missing_status"] >= MISSING_STATUS_AT:
            _open(state, now, MISSING_REASON)
            return state, "stop"
    else:
        state["missing_status"] = 0
    if kind == "blocked":
        _open(state, now, f"Claude is blocked: {reason}" if reason else "Claude is blocked")
        return state, "stop"
    if progress:
        state["no_progress"] = 0
        if state["breaker"] == "half-open":
            _breaker(state, now, "closed", "Progress again")
    else:
        state["no_progress"] += 1
        if state["no_progress"] >= OPEN_AT:
            _open(state, now, f"{state['no_progress']} loops without progress")
            return state, "stop"
        if state["no_progress"] >= HALF_OPEN_AT:
            _breaker(state, now, "half-open", f"{state['no_progress']} loops without progress")
    if error_line:
        state["same_error"] = state["same_error"] + 1 if error_line == state["last_error"] else 1
        state["last_error"] = error_line
        if state["same_error"] >= SAME_ERROR_AT:
            _open(state, now, f"The same error {state['same_error']} times: {error_line}")
            return state, "stop"
    else:
        state["same_error"] = 0
        state["last_error"] = ""
    if kind == "done" and ready_count == 0:
        state["on"] = False
        state["state"] = "done"
        state["last_reason"] = "Nothing is ready and Claude says it is done."
        return state, "done"
    if state["loops"] >= state["max_loops"]:
        state["on"] = False
        state["state"] = "stopped"
        state["last_reason"] = LOOP_LIMIT_REASON
        return state, "stop"
    state["state"] = "waiting"
    state["last_reason"] = ""
    return state, "send"


def sent_this_hour(state: dict, now: datetime) -> int:
    return state["sent_this_hour"] if state["hour"] == _hour(now) else 0


def may_send(state: dict, now: datetime, approvals_pending: int, paused: bool, terminal_alive: bool) -> str:
    if not terminal_alive:
        return "stop"
    if approvals_pending > 0 or paused:
        return "wait"
    if sent_this_hour(state, now) >= state["max_per_hour"]:
        return "wait"
    return "send"


def wait_reason(state: dict, now: datetime, approvals_pending: int, paused: bool) -> str:
    if approvals_pending > 0:
        return "Waiting for you to answer an approval."
    if paused:
        return "Waiting: Hivemind is paused."
    if sent_this_hour(state, now) >= state["max_per_hour"]:
        return f"Waiting: {state['max_per_hour']} prompts this hour already."
    return "Waiting for Claude to finish its turn."


def mark_sent(state: dict, now: datetime) -> dict:
    state = copy.deepcopy(state)
    state["sent_this_hour"] = sent_this_hour(state, now) + 1
    state["hour"] = _hour(now)
    state["state"] = "running"
    state["last_reason"] = ""
    return _touch(state, now)


def prompt() -> str:
    return BUILD_NEXT + "\n\n" + AUTOPILOT_SUFFIX
