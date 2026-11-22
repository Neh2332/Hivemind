from __future__ import annotations

import hashlib
import json
import math
import os
import re
import time
import uuid
from pathlib import Path

from hivemind import atomicio

HEARTBEAT = "ui-heartbeat"
ALIVE_SECONDS = 6.0
WAIT_SECONDS = 540.0
STALE_PENDING_S = WAIT_SECONDS + 60
RID_RE = re.compile(r"^\d{8}T\d{6}-[0-9a-f]{6}$")
AUTO_LIMIT_S = 72 * 3600 + 60
DETAIL_SHOWN = 300
LOCK_WAIT_S = 3.0
AUTO_FILE_MAX = 4096
DECIDED_FILE_MAX = 64 * 1024
DECISIONS = ("approve", "reject", "pass")
MODES = ("default", "acceptEdits")
PLAN_CAP = 50000
ANSWER_CAP = 2000
NOTE_CAP = 4000
TEXT_CAP = 500
SUMMARY_CAP = 300
MAX_QUESTIONS = 4
MAX_OPTIONS = 8
INTERACTIVE_KINDS = ("question", "plan")


def _global_home() -> Path:
    override = os.environ.get("HIVEMIND_HOME")
    return Path(override).expanduser() if override else Path.home() / ".hivemind"


def queue_dir(hm: Path) -> Path:
    root = Path(hm).parent
    try:
        key = os.path.normcase(str(root.resolve()))
    except OSError:
        key = os.path.normcase(str(root.absolute()))
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]
    name = re.sub(r"[^A-Za-z0-9]+", "-", root.name).strip("-")[:30] or "workspace"
    return _global_home() / "approvals" / f"{name}-{digest}"


def _dir(hm: Path, sub: str) -> Path:
    d = queue_dir(hm) / sub
    d.mkdir(parents=True, exist_ok=True)
    return d


def valid_rid(rid: str) -> bool:
    return bool(RID_RE.match(str(rid or "")))


def _write(path: Path, data: dict) -> None:
    atomicio.write_json(path, data)


def _read(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
    return data if isinstance(data, dict) else None


def touch_heartbeat(hm: Path) -> None:
    try:
        d = queue_dir(hm)
        d.mkdir(parents=True, exist_ok=True)
        (d / HEARTBEAT).write_text(str(time.time()), encoding="utf-8")
    except OSError:
        pass


def ui_alive(hm: Path) -> bool:
    try:
        return time.time() - (queue_dir(hm) / HEARTBEAT).stat().st_mtime < ALIVE_SECONDS
    except OSError:
        return False


def _always_path(hm: Path) -> Path:
    return queue_dir(hm) / "always.json"


def _auto_path() -> Path:
    return _global_home() / "auto-approve.json"


def _number(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        number = float(value)
    except OverflowError:
        return None
    return number if math.isfinite(number) else None


def auto_until() -> float:
    path = _auto_path()
    try:
        if path.stat().st_size > AUTO_FILE_MAX:
            return 0.0
    except OSError:
        return 0.0
    data = _read(path) or {}
    until = _number(data.get("until"))
    now = time.time()
    if until is None or not now < until <= now + AUTO_LIMIT_S:
        return 0.0
    if "set" in data:
        since = _number(data["set"])
        if since is None or since > now + 60 or until - since > AUTO_LIMIT_S:
            return 0.0
    return until


def auto_on() -> bool:
    return auto_until() > 0


def set_auto(on: bool, hours: float = 12.0) -> float:
    path = _auto_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    now = time.time()
    until = now + max(0.05, min(hours, 72.0)) * 3600 if on else 0.0
    _write(path, {"until": until, "set": now})
    return until


def _allowed(hm: Path) -> list[str]:
    allow = (_read(_always_path(hm)) or {}).get("allow", [])
    return [x for x in allow if isinstance(x, str)] if isinstance(allow, list) else []


def remembered(hm: Path, tool: str, detail: str) -> bool:
    return f"{tool}\n{detail}" in set(_allowed(hm))


def rule_id(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]


def always_rules(hm: Path) -> list[dict]:
    out: dict[str, dict] = {}
    for key in _allowed(hm):
        rid = rule_id(key)
        if rid in out:
            continue
        tool, _, detail = key.partition("\n")
        out[rid] = {"id": rid, "tool": tool, "detail": detail[:DETAIL_SHOWN], "length": len(detail)}
    return list(out.values())


def remember(hm: Path, tool: str, detail: str) -> None:
    path = _always_path(hm)
    path.parent.mkdir(parents=True, exist_ok=True)
    key = f"{tool}\n{detail}"

    def change(data: dict) -> bool:
        allow = data.get("allow")
        allow = [x for x in allow if isinstance(x, str)] if isinstance(allow, list) else []
        if key in allow:
            return False
        data["allow"] = [*allow, key]
        return True

    atomicio.update_json(path, change, lock_path=queue_dir(hm) / "always.lock", timeout=LOCK_WAIT_S)


def forget(hm: Path, rid: str) -> bool:
    path = _always_path(hm)
    path.parent.mkdir(parents=True, exist_ok=True)
    found: list[bool] = []

    def change(data: dict) -> bool:
        allow = data.get("allow")
        if not isinstance(allow, list):
            return False
        keep = [x for x in allow if not (isinstance(x, str) and rule_id(x) == rid)]
        found.append(len(keep) != len(allow))
        if not found[-1]:
            return False
        data["allow"] = keep
        return True

    atomicio.update_json(path, change, lock_path=queue_dir(hm) / "always.lock", timeout=LOCK_WAIT_S)
    return bool(found and found[-1])


def _text(value, limit: int) -> str:
    return value[:limit] if isinstance(value, str) else ""


def _clean_questions(raw) -> list[dict]:
    out = []
    for q in (raw if isinstance(raw, list) else [])[:MAX_QUESTIONS]:
        if not isinstance(q, dict) or not isinstance(q.get("question"), str):
            continue
        options = [
            {"label": _text(o.get("label"), TEXT_CAP), "description": _text(o.get("description"), TEXT_CAP)}
            for o in (q.get("options") if isinstance(q.get("options"), list) else [])[:MAX_OPTIONS]
            if isinstance(o, dict)
        ]
        out.append({"question": q["question"][:TEXT_CAP], "header": _text(q.get("header"), TEXT_CAP), "options": options, "multiSelect": q.get("multiSelect") is True})
    return out


def request(hm: Path, entry: dict) -> str:
    rid = time.strftime("%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex[:6]
    entry = {**entry, "id": rid, "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    if "questions" in entry:
        entry["questions"] = _clean_questions(entry["questions"])
        if entry["questions"]:
            entry["summary"] = entry["questions"][0]["question"][:SUMMARY_CAP]
    if "plan" in entry:
        plan = entry["plan"] if isinstance(entry["plan"], str) else ""
        entry["plan"] = plan[:PLAN_CAP]
        entry["planTruncated"] = len(plan) > PLAN_CAP
        first = next((ln.strip() for ln in plan.splitlines() if ln.strip()), "")
        if first:
            entry["summary"] = first[:SUMMARY_CAP]
    _write(_dir(hm, "pending") / f"{rid}.json", entry)
    return rid


def _poll(hm: Path, rid: str, timeout: float, poll: float) -> dict | None:
    if not valid_rid(rid):
        return None
    decided = _dir(hm, "decided") / f"{rid}.json"
    pending = _dir(hm, "pending") / f"{rid}.json"
    end = time.monotonic() + timeout
    try:
        while time.monotonic() < end:
            try:
                if decided.stat().st_size > DECIDED_FILE_MAX:
                    return None
            except OSError:
                pass
            data = _read(decided)
            if data and data.get("id") == rid and data.get("decision") in DECISIONS:
                return data
            if not ui_alive(hm):
                return None
            time.sleep(poll)
        return None
    finally:
        for p in (pending, decided):
            try:
                p.unlink()
            except OSError:
                pass


def wait(hm: Path, rid: str, timeout: float = WAIT_SECONDS, poll: float = 0.15) -> str | None:
    data = _poll(hm, rid, timeout, poll)
    return data["decision"] if data and data["decision"] != "pass" else None


def checked(data: dict, tin: dict) -> dict | None:
    if data.get("decision") not in ("approve", "reject"):
        return None
    out: dict = {"decision": data["decision"]}
    if "answers" in data:
        answers = data["answers"]
        questions = tin.get("questions")
        asked = {q["question"] for q in questions if isinstance(q, dict) and isinstance(q.get("question"), str)} if isinstance(questions, list) else set()
        if not isinstance(answers, dict) or set(answers) != asked or not all(isinstance(v, str) and len(v) <= ANSWER_CAP for v in answers.values()):
            return None
        out["answers"] = answers
    if "note" in data:
        if not isinstance(data["note"], str) or len(data["note"]) > NOTE_CAP:
            return None
        out["note"] = data["note"]
    if "mode" in data:
        if data["mode"] not in MODES:
            return None
        out["mode"] = data["mode"]
    return out


def wait_decision(hm: Path, rid: str, tin: dict, timeout: float = WAIT_SECONDS, poll: float = 0.15) -> dict | None:
    data = _poll(hm, rid, timeout, poll)
    return checked(data, tin) if data else None


def pending(hm: Path) -> list[dict]:
    d = queue_dir(hm) / "pending"
    if not d.exists():
        return []
    decided = queue_dir(hm) / "decided"
    now = time.time()
    out = []
    for p in sorted(d.glob("*.json")):
        if not valid_rid(p.stem):
            continue
        try:
            if now - p.stat().st_mtime > STALE_PENDING_S:
                p.unlink()
                continue
        except OSError:
            continue
        if (decided / p.name).exists():
            continue
        data = _read(p)
        if data:
            data["id"] = p.stem
            out.append(data)
    return out


def decide(hm: Path, rid: str, decision: str, always: bool = False, entry: dict | None = None,
           answers: dict | None = None, note: str | None = None, mode: str | None = None) -> bool | None:
    from hivemind import filelock

    if not valid_rid(rid):
        raise ValueError(f"invalid approval id: {rid!r}")
    if decision not in DECISIONS:
        raise ValueError(f"invalid decision: {decision!r}")
    shown = None
    if always and decision == "approve":
        shown = entry if entry is not None else _read(_dir(hm, "pending") / f"{rid}.json")
    data = {"id": rid, "decision": decision, "ts": time.time()}
    data.update({k: v for k, v in (("answers", answers), ("note", note), ("mode", mode)) if v is not None})
    try:
        with open(_dir(hm, "decided") / f"{rid}.json", "x", encoding="utf-8", newline="\n") as fh:
            fh.write(json.dumps(data, ensure_ascii=False) + "\n")
    except FileExistsError:
        return None
    if not shown or shown.get("kind") in INTERACTIVE_KINDS:
        return True
    try:
        remember(hm, str(shown.get("tool", "")), str(shown.get("detail", "")))
    except (filelock.LockBusy, OSError):
        return False
    return True
