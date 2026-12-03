from __future__ import annotations

import copy
import json
import math
import re
import time
from pathlib import Path

from hivemind import atomicio
from hivemind.autopilot import AUTOPILOT_SUFFIX

MARGIN_S = 120
QUIET_S = 5.0
ESC_GAP_S = 0.5
CHECK_SENT_S = 60
CAP_S = 300
RECHECK_S = 30.0
TAIL_BYTES = 64 * 1024
TEXT_CAP = 300
STATES = ("idle", "armed", "sent", "skipped", "unknown", "failed")
WINDOWS = ("five_hour", "seven_day")

MESSAGE = (
    "Your usage limit has reset. Continue the task you were working on when the limit stopped you, "
    "and don't redo work that is already done."
)
MOVED_REASON = "Claude continued already, so Hivemind sent nothing."
TYPED_REASON = "You typed in Claude after the limit, so Hivemind left the chat to you."
OTHER_CHAT = "You started another chat, so Hivemind won't continue the old one."
LOOP_REASON = "The limit came back right after Hivemind continued. Send a prompt when you want Claude to try again."
FAIL_REASON = "Hivemind typed continue but Claude didn't start. Check the Claude tab."
UNKNOWN_REASON = "Hivemind can't tell when this limit resets, so it won't continue on its own. Send continue yourself."
CANCELLED_REASON = "Cancelled by you."
NO_TERMINAL_REASON = "Waiting for the Claude tab to open."
NOT_READY_REASON = "Waiting for Claude to be ready."
APPROVAL_REASON = "Waiting for you to answer an approval."
PAUSED_REASON = "Waiting: Hivemind is paused."
QUIET_REASON = "Waiting for the terminal to go quiet."

LIMIT_RE = re.compile(r"hit your .{0,40}limit|usage limit", re.I)
SPEND_RE = re.compile(r"spend|credit", re.I)
SESSION_RE = re.compile(r"session|5-hour|five-hour", re.I)
WEEK_RE = re.compile(r"week|7-day|seven-day", re.I)
GENERIC_RE = re.compile(r"hit your limit|usage limit reached", re.I)
TYPED_STRIP_RE = re.compile(r"\x1b\[[0-9;<>?=]*[ -/]*[@-~]|\x1bO.|\x1b")
TERM_RE = re.compile(r"^[0-9a-f]{12}\Z")


def _file(root: Path) -> Path:
    return Path(root) / ".hivemind" / "resume.json"


def _num(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) and x >= 0


def _cap(x) -> str:
    return x[:TEXT_CAP] if isinstance(x, str) else ""


def default_state() -> dict:
    return {
        "v": 1, "state": "idle", "stop_ts": "", "session_id": "", "term": "", "account": "", "window": "",
        "resets_at": 0, "due": 0, "text": "", "reason": "", "sent_for": 0, "sent_at": 0, "updated": "",
    }


def _merged(data: object) -> dict:
    state = default_state()
    if not isinstance(data, dict):
        return state
    for key in ("stop_ts", "session_id", "account", "text", "reason", "updated"):
        state[key] = _cap(data.get(key))
    for key in ("resets_at", "due", "sent_for", "sent_at"):
        if _num(data.get(key)):
            state[key] = data[key]
    if data.get("state") in STATES:
        state["state"] = data["state"]
    if data.get("window") in WINDOWS:
        state["window"] = data["window"]
    if isinstance(data.get("term"), str) and TERM_RE.match(data["term"]):
        state["term"] = data["term"]
    return state


def load(root: Path) -> dict:
    try:
        data = json.loads(_file(root).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        data = None
    return _merged(data)


def save(root: Path, state: dict, now: float | None = None) -> dict:
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() if now is None else now))
    state = {**state, "updated": stamp}
    atomicio.write_json(_file(root), state)
    return state


def classify(limit: dict | None) -> str | None:
    if not isinstance(limit, dict) or limit.get("error") != "rate_limit":
        return None
    text = limit.get("text")
    text = text if isinstance(text, str) else ""
    if SPEND_RE.search(text) or not LIMIT_RE.search(text):
        return None
    if SESSION_RE.search(text):
        return "five_hour"
    if WEEK_RE.search(text):
        return "seven_day"
    return "generic" if GENERIC_RE.search(text) else "other"


def _live(windows: dict, name: str, now: float) -> tuple[float, float] | None:
    found = windows.get(name) if isinstance(windows, dict) else None
    if not isinstance(found, dict) or not _num(found.get("resets_at")) or found["resets_at"] <= now:
        return None
    used = found.get("used_percentage")
    return found["resets_at"], used if _num(used) else 0


def pick_reset(kind: str, windows: dict, now: float) -> tuple[str, float] | None:
    if kind in WINDOWS:
        live = _live(windows, kind, now)
        return (kind, live[0]) if live else None
    if kind != "generic":
        return None
    best = [(live[1], live[0], name) for name in WINDOWS if (live := _live(windows, name, now))]
    if not best:
        return None
    _used, at, name = max(best)
    return name, at


def arm(state: dict, limit: dict | None, *, term: str, account: str, session_id: str, windows: dict, now: float) -> dict:
    kind = classify(limit)
    stop_ts = limit.get("ts") if kind else None
    if kind is None or not isinstance(stop_ts, str) or not stop_ts or stop_ts == state["stop_ts"]:
        return state
    new = copy.deepcopy(state)
    new.update(stop_ts=_cap(stop_ts), term=term, account=account, session_id=session_id, text=_cap(limit.get("text")),
               window="", resets_at=0, due=0)
    found = pick_reset(kind, windows, now)
    if found is None:
        new.update(state="unknown", reason=UNKNOWN_REASON)
    elif found[1] == state["sent_for"]:
        new.update(state="skipped", reason=LOOP_REASON, window=found[0], resets_at=found[1])
    else:
        new.update(state="armed", reason="", window=found[0], resets_at=found[1], due=found[1] + MARGIN_S)
    return new


def moved_on(root: Path, since_iso: str) -> bool:
    try:
        with open(Path(root) / ".hivemind" / "events.jsonl", "rb") as fh:
            fh.seek(0, 2)
            size = fh.tell()
            fh.seek(max(0, size - TAIL_BYTES))
            raw = fh.read()
    except OSError:
        return False
    lines = raw.decode("utf-8", "replace").splitlines()
    if size > TAIL_BYTES and lines:
        lines = lines[1:]
    for line in lines:
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if (isinstance(ev, dict) and ev.get("agent", "manager") == "manager" and ev.get("type") in ("prompt", "stop")
                and isinstance(ev.get("ts"), str) and ev["ts"] > since_iso):
            return True
    return False


def typed(data: str) -> bool:
    return any(ch >= " " or ch == "\r" for ch in TYPED_STRIP_RE.sub("", data))


def decide(state: dict, now: float, *, enabled: bool, terminal: bool, started: bool, busy: bool, approvals: int,
           paused: bool, moved: bool, typed_after: bool, switched: bool, output_idle: float,
           input_idle: float, same_chat: bool = True) -> tuple[str, str, float]:
    if state["state"] == "sent":
        if moved or busy:
            return "done", "", 0
        waited = now - state["sent_at"]
        if waited >= CHECK_SENT_S:
            return "fail", FAIL_REASON, 0
        return "wait", state["reason"], min(CHECK_SENT_S - waited, CAP_S)
    if state["state"] != "armed" or not enabled:
        return "none", "", 0
    if moved:
        return "skip", MOVED_REASON, 0
    if typed_after:
        return "skip", TYPED_REASON, 0
    if not same_chat:
        return "skip", OTHER_CHAT, 0
    due = now if switched else state["due"]
    if now < due:
        return "wait", "", min(due - now, CAP_S)
    if not terminal:
        return "wait", NO_TERMINAL_REASON, RECHECK_S
    if not started or busy:
        return "wait", NOT_READY_REASON, RECHECK_S
    if approvals > 0:
        return "wait", APPROVAL_REASON, RECHECK_S
    if paused:
        return "wait", PAUSED_REASON, RECHECK_S
    if output_idle < QUIET_S or input_idle < QUIET_S:
        return "wait", QUIET_REASON, QUIET_S
    return "send", "", 0


def cancel(state: dict, reason: str) -> dict:
    if state["state"] not in ("armed", "unknown", "failed"):
        return state
    return {**state, "state": "skipped", "reason": _cap(reason)}


def mark_sent(state: dict, now: float) -> dict:
    return {**state, "state": "sent", "sent_for": state["resets_at"], "sent_at": now, "reason": ""}


def prompt(autopilot_on: bool) -> str:
    return MESSAGE + "\n\n" + AUTOPILOT_SUFFIX if autopilot_on else MESSAGE
