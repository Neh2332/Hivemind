from __future__ import annotations

import asyncio
import hashlib
import math
import time
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from hivemind import accounts, approvals, autopilot, gelato_skills, resume, toolkit
from hivemind import gelato_station as gs
from hivemind.agent.session import ChatError
from hivemind.server.api import resolve
from hivemind.server.autopilot_api import control_paused
from hivemind.server.chat_api import chat_sync, manager_ready
from hivemind.store.files import load_json

router = APIRouter(prefix="/api/ws/{slug}/gelato")

AreaId = Literal["orders", "setup", "inventory", "quotes"]
RESEND_GAP_S = 60.0
SEND_WAIT_S = 60.0
SETUP_PLUGIN = "gelato-connect-setup"
DECIDED = "Already decided."
CHANGED = "The draft changed since you looked at it. Review it again."
BODY_CHANGED = "The confirmed body file changed before Hivemind could send it. Nothing was sent."
SAVED = " Your confirmation is saved. Press Send to Claude again when Claude is free."
EXITED = "Claude exited before the instruction was sent. Open Claude and press Send to Claude again."
NO_SETUP = "The Gelato setup plugin isn't installed."
NO_SKILL = "That skill isn't installed for this Claude account."
NOT_OURS = "This draft wasn't confirmed in this run of Hivemind, so Hivemind won't send it."
TOO_SOON = "Hivemind sent this draft less than a minute ago. Give Claude time to run it."
HAS_OUTCOME = "Claude already reported an outcome for this draft."
NO_DRAFT = "There is no such draft."
BAD_ID = "That isn't a valid draft id."
SAVE_FAILED = "Hivemind couldn't save the confirmation. Nothing was sent."
FACILITY_BAD = "A facility must be a facility code or id."
FACILITY_SIGN_IN = "A facility goes only with sign-in."


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RefreshBody(_Strict):
    areas: list[AreaId] = Field(min_length=1, max_length=len(gs.AREAS))

    @field_validator("areas")
    @classmethod
    def _unique(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("Name each area once.")
        return value


class AskBody(_Strict):
    text: str = Field(min_length=1, max_length=gs.ASK_MAX)
    area: AreaId | None = None
    skill: str | None = None

    @field_validator("skill")
    @classmethod
    def _skill(cls, value: str | None) -> str | None:
        if value is not None and not gs.ASK_SKILL_RE.fullmatch(value):
            raise ValueError("That isn't a skill name.")
        return value


class SessionBody(_Strict):
    action: Literal["status", "sign-in", "sign-out"]
    facility: str | None = None


class ConfirmBody(_Strict):
    sha: str

    @field_validator("sha")
    @classmethod
    def _sha(cls, value: str) -> str:
        if not gs.SHA_RE.fullmatch(value):
            raise ValueError("The hash must be 64 lowercase hex characters.")
        return value


def _bag(app: FastAPI, name: str) -> dict:
    found = getattr(app.state, name, None)
    if found is None:
        found = {}
        setattr(app.state, name, found)
    return found


def _lock(app: FastAPI, slug: str) -> asyncio.Lock:
    return _bag(app, "gelato_locks").setdefault(slug, asyncio.Lock())


def _pending(app: FastAPI, slug: str) -> dict:
    return _bag(app, "gelato_pending").setdefault(slug, {})


def _confirmed(app: FastAPI, slug: str) -> dict:
    return _bag(app, "gelato_confirmed").setdefault(slug, {})


def _confirmed_shas(app: FastAPI, slug: str) -> dict:
    return _bag(app, "gelato_shas").setdefault(slug, {})


def _home(app: FastAPI, slug: str) -> Path:
    term = app.state.chats.get(slug)
    found = accounts.get(term.account) if term is not None and term.account else None
    return (found or accounts.active()).home


def _ops(home: Path) -> dict | None:
    cat = gelato_skills.catalog(home)
    return cat["ops"] if cat else None


def _on(root: Path) -> bool:
    return toolkit.load_settings(root)["enabled"].get("gelato") is True


def _gate_inputs(root: Path, term) -> dict:
    chat = load_json(root / ".hivemind" / "chat" / f"{term.id}.json", {"term": term.id}) if term is not None else {}
    inputs = {"on": _on(root), "term": term, "chat": chat if isinstance(chat, dict) else {},
              "approvals": approvals.pending(root / ".hivemind"), "paused": control_paused(root),
              "autopilot_on": autopilot.load(root).get("on") is True}
    mono = time.monotonic()
    inputs["output_idle"] = gs.idle(term.last_output, mono) if term is not None else math.inf
    inputs["input_idle"] = gs.idle(term.last_input, mono) if term is not None else math.inf
    return inputs


def _gate(app: FastAPI, slug: str, root: Path) -> str:
    term = app.state.chats.get(slug)
    inputs = _gate_inputs(root, term)
    return gs.gate(**inputs, hm_idle=gs.idle(term.last_hm_write, time.monotonic()) if term is not None else math.inf)


def _gate_and_submit(app: FastAPI, slug: str, root: Path, text: str, record: dict | None = None) -> str:
    term = chat_sync(app, slug, root)
    reason = gs.gate_before_claim(**_gate_inputs(root, term))
    if reason:
        return reason
    if record is not None and not gs.body_matches(root, record):
        return BODY_CHANGED
    if not term.claim(resume.QUIET_S):
        return gs.HM_TYPED
    try:
        asyncio.run_coroutine_threadsafe(
            term.send(text, mode="queue" if term._busy() else "start"), app.state.loop
        ).result(SEND_WAIT_S)
    except ChatError:
        return EXITED
    except TimeoutError:
        return ""
    return EXITED if term.exited else ""


async def _open_gate(app: FastAPI, slug: str, root: Path) -> None:
    await asyncio.to_thread(chat_sync, app, slug, root)
    reason = await asyncio.to_thread(_gate, app, slug, root)
    if reason:
        raise HTTPException(409, reason)


async def _need_on(root: Path) -> None:
    if not await asyncio.to_thread(_on, root):
        raise HTTPException(409, gs.OFF)


async def _send(app: FastAPI, slug: str, root: Path, text: str) -> None:
    reason = await asyncio.to_thread(_gate_and_submit, app, slug, root, text)
    if reason:
        raise HTTPException(409, gs.NO_MANAGER if reason == EXITED else reason)


def _check_id(draft_id: str) -> None:
    if not gs.DRAFT_ID_RE.fullmatch(draft_id):
        raise HTTPException(422, BAD_ID)


def _settle(root: Path, pending: dict) -> None:
    for area, entry in list(pending.items()):
        data, _ = gs.read_results(root, area)
        if data is not None and data["request_id"] == entry["request_id"]:
            pending.pop(area, None)


def _area(root: Path, area: str, entry: dict | None, full: bool) -> dict:
    data, error = gs.read_results(root, area)
    found = {s["id"]: s for s in data["sections"]} if data else {}
    sections = []
    for sid, skill, command, _ in gs.AREAS[area]:
        sec = found.get(sid, {})
        row = {"id": sid, "title": sid.replace("-", " ").capitalize(), "skill": skill, "command": command,
               "status": sec.get("status", "missing"), "count": sec.get("count"), "more": sec.get("more", False)}
        if full:
            row.update(columns=sec.get("columns", []), rows=sec.get("rows", []), truncated=sec.get("truncated", False),
                       note=sec.get("note", ""))
        sections.append(row)
    data = data or {}
    return {"id": area, "title": gs.AREA_TITLES[area], "written_at": data.get("written_at", ""), "request_id": data.get("request_id", ""),
            "facility": data.get("facility"), "error": error, "pending": dict(entry) if entry else None, "sections": sections}


def _plugin(root: Path, home: Path) -> dict:
    apis = next((p for p in gelato_skills.plugin_roots(home) if p["name"] == gelato_skills.APIS), None)
    if apis is None:
        return {"installed": False, "version": "", "enabled": "unset", "problem": gelato_skills.NO_APIS}
    enabled = gelato_skills.enabled_map(root, home)
    state = "unset" if apis["key"] not in enabled else "on" if enabled[apis["key"]] else "off"
    return {"installed": apis["present"], "version": apis["version"], "enabled": state,
            "problem": "" if apis["present"] else gelato_skills.APIS_GONE}


def _mark(row: dict, confirmed: dict) -> dict:
    return {**row, "ours": row["id"] in confirmed, "sent": confirmed.get(row["id"], 0) > 0}


def _station(app: FastAPI, slug: str, root: Path, pending: dict, confirmed: dict) -> dict:
    now = time.time()
    try:
        gs.ensure_layout(root)
    except OSError:
        pass
    gs.prune(root, now)
    home = _home(app, slug)
    _settle(root, pending)
    session, session_error = gs.read_session(root, now)
    listed = gs.list_drafts(root, _ops(home))
    return {"v": 1, "on": True, "terminal": manager_ready(app, slug), "gate": _gate(app, slug, root),
            "plugin": _plugin(root, home),
            "session": {"written_at": session["written_at"] if session else "", "sessions": session["sessions"] if session else [],
                        "error": session_error},
            "areas": [_area(root, area, pending.get(area), False) for area in gs.AREAS],
            "drafts": [_mark(row, confirmed) for row in listed["drafts"]], "orphans": listed["orphans"]}


def _draft(app: FastAPI, slug: str, root: Path, draft_id: str, confirmed: dict) -> dict | None:
    ops = _ops(_home(app, slug))
    row = gs.draft_row(root, draft_id, ops)
    if row is None:
        return None
    draft, _ = gs.read_draft(root, draft_id, ops)
    decision, _ = gs.read_decision(root, draft_id)
    shown, outcome = draft, None
    if decision is not None and decision["decision"] == "confirm":
        shown, _ = gs.validate_draft(decision["draft"], draft_id, ops)
        outcome, _ = gs.read_outcome(root, draft_id)
    shown = shown or {}
    return {"row": _mark(row, confirmed), "sha": gs.draft_sha(draft) if draft else "", "summary": shown.get("summary", ""),
            "args": shown.get("args", {}), "body": shown.get("body"), "before": shown.get("before"),
            "decision": {k: decision[k] for k in ("decision", "at", "sha")} if decision else None,
            "outcome": {k: outcome[k] for k in ("status", "message", "finished_at", "read_back")} if outcome else None}


def _already(areas: list[str]) -> str:
    titles = [gs.AREA_TITLES[a] for a in areas]
    if len(titles) == 1:
        return f"{titles[0]} is already refreshing."
    return f"{', '.join(titles[:-1])} and {titles[-1]} are already refreshing."


def _skill_installed(app: FastAPI, slug: str, skill: str) -> bool:
    return any(skill in (s["name"], f"{s['plugin']}:{s['name']}") for s in gelato_skills.skills(_home(app, slug)))


def _has_setup(app: FastAPI, slug: str) -> bool:
    return any(p["name"] == SETUP_PLUGIN and p["present"] for p in gelato_skills.plugin_roots(_home(app, slug)))


def _live_facility(root: Path) -> str:
    now = time.time()
    session, _ = gs.read_session(root, now)
    return gs.live_facility(session, now)


def _prepare(app: FastAPI, slug: str, root: Path, draft_id: str, sha: str) -> tuple[dict, str]:
    decision, problem = gs.read_decision(root, draft_id)
    if decision is not None or problem:
        raise HTTPException(409, DECIDED)
    draft, problem = gs.read_draft(root, draft_id, _ops(_home(app, slug)))
    if draft is None:
        raise HTTPException(404, NO_DRAFT) if problem == gs.DRAFT_GONE else HTTPException(409, gs.CANT_CONFIRM + problem)
    if gs.draft_sha(draft) != sha:
        raise HTTPException(409, CHANGED)
    body_sha = "" if draft["body"] is None else hashlib.sha256(gs.body_bytes(draft["body"])).hexdigest()
    record = {"v": 1, "id": draft_id, "decision": "confirm", "sha": sha, "draft": draft,
              "body_file": f"decisions/{draft_id}.body.json" if body_sha else "", "body_sha": body_sha}
    try:
        return record, gs.run_prompt(gs.new_request_id(), record, root)
    except ValueError as e:
        raise HTTPException(409, str(e))


def _decide(root: Path, draft_id: str, decision: str, draft: dict | None, sha: str) -> bool:
    try:
        return gs.write_decision(root, draft_id, decision, draft, sha)
    except (OSError, ValueError):
        raise HTTPException(409, SAVE_FAILED)


def _resend_prompt(root: Path, draft_id: str, sha: str) -> tuple[dict, str]:
    decision, _ = gs.read_decision(root, draft_id)
    if decision is None or decision["decision"] != "confirm" or not sha or decision["sha"] != sha or gs.draft_sha(decision["draft"]) != sha:
        raise HTTPException(409, gs.DECISION_INVALID)
    outcome, problem = gs.read_outcome(root, draft_id)
    if outcome is not None or problem:
        raise HTTPException(409, HAS_OUTCOME)
    try:
        return decision, gs.run_prompt(gs.new_request_id(), decision, root)
    except ValueError as e:
        raise HTTPException(409, str(e))


def _discard(app: FastAPI, slug: str, root: Path, draft_id: str) -> bool:
    ops = _ops(_home(app, slug))
    if gs.draft_row(root, draft_id, ops) is None:
        raise HTTPException(404, NO_DRAFT)
    draft, _ = gs.read_draft(root, draft_id, ops)
    return _decide(root, draft_id, "discard", None, gs.draft_sha(draft) if draft else "")


@router.get("")
async def get_station(slug: str, request: Request) -> dict:
    root = resolve(slug)
    app = request.app
    if not await asyncio.to_thread(_on, root):
        return {"v": 1, "on": False}
    return await asyncio.to_thread(_station, app, slug, root, _pending(app, slug), _confirmed(app, slug))


@router.get("/areas/{area}")
async def get_area(slug: str, area: str, request: Request) -> dict:
    root = resolve(slug)
    if area not in gs.AREAS:
        raise HTTPException(422, gs.UNKNOWN_AREA)
    await _need_on(root)
    pending = _pending(request.app, slug)

    def build() -> dict:
        _settle(root, pending)
        return _area(root, area, pending.get(area), True)

    return await asyncio.to_thread(build)


@router.get("/drafts/{draft_id}")
async def get_draft(slug: str, draft_id: str, request: Request) -> dict:
    root = resolve(slug)
    _check_id(draft_id)
    await _need_on(root)
    found = await asyncio.to_thread(_draft, request.app, slug, root, draft_id, _confirmed(request.app, slug))
    if found is None:
        raise HTTPException(404, NO_DRAFT)
    return found


@router.get("/skills")
async def get_skills(slug: str, request: Request) -> dict:
    root = resolve(slug)
    home = await asyncio.to_thread(_home, request.app, slug)
    return await asyncio.to_thread(gelato_skills.snapshot, root, home)


@router.post("/refresh")
async def refresh(slug: str, body: RefreshBody, request: Request) -> dict:
    root = resolve(slug)
    app = request.app
    pending = _pending(app, slug)
    async with _lock(app, slug):
        await _open_gate(app, slug, root)
        await asyncio.to_thread(_settle, root, pending)
        now = time.time()
        busy = {area for area, entry in pending.items() if now - entry["sent_at"] < gs.PENDING_S}
        asked = [area for area in gs.AREAS if area in body.areas]
        send = [area for area in asked if area not in busy]
        if not send:
            raise HTTPException(409, _already(asked))
        rid = gs.new_request_id()
        facility = await asyncio.to_thread(_live_facility, root)
        await _send(app, slug, root, gs.refresh_prompt(rid, send, facility))
        for area in send:
            pending[area] = {"request_id": rid, "sent_at": now}
    return await asyncio.to_thread(_station, app, slug, root, pending, _confirmed(app, slug))


@router.post("/ask")
async def ask(slug: str, body: AskBody, request: Request) -> dict:
    root = resolve(slug)
    app = request.app
    if not gs.clean_ask(body.text):
        raise HTTPException(422, gs.ASK_EMPTY)
    async with _lock(app, slug):
        await _open_gate(app, slug, root)
        if body.skill is not None and not await asyncio.to_thread(_skill_installed, app, slug, body.skill):
            raise HTTPException(422, NO_SKILL)
        rid = gs.new_request_id()
        facility = await asyncio.to_thread(_live_facility, root)
        try:
            prompt = gs.ask_prompt(rid, body.text, body.area, body.skill, facility)
        except ValueError as e:
            raise HTTPException(422, str(e))
        await _send(app, slug, root, prompt)
    return {"ok": True, "request_id": rid}


@router.post("/session")
async def session(slug: str, body: SessionBody, request: Request) -> dict:
    root = resolve(slug)
    app = request.app
    if body.facility is not None:
        if body.action != "sign-in":
            raise HTTPException(422, FACILITY_SIGN_IN)
        if not gs.FACILITY_RE.fullmatch(body.facility):
            raise HTTPException(422, FACILITY_BAD)
    async with _lock(app, slug):
        await _open_gate(app, slug, root)
        rid = gs.new_request_id()
        await _send(app, slug, root, gs.session_prompt(rid, body.action, body.facility or ""))
    return {"ok": True, "request_id": rid}


@router.post("/setup")
async def setup(slug: str, request: Request) -> dict:
    root = resolve(slug)
    app = request.app
    async with _lock(app, slug):
        await _open_gate(app, slug, root)
        if not await asyncio.to_thread(_has_setup, app, slug):
            raise HTTPException(409, NO_SETUP)
        rid = gs.new_request_id()
        await _send(app, slug, root, gs.setup_prompt(rid))
    return {"ok": True, "request_id": rid}


@router.post("/drafts/{draft_id}/confirm")
async def confirm(slug: str, draft_id: str, body: ConfirmBody, request: Request) -> dict:
    root = resolve(slug)
    _check_id(draft_id)
    app = request.app
    confirmed = _confirmed(app, slug)
    async with _lock(app, slug):
        await _open_gate(app, slug, root)
        record, prompt = await asyncio.to_thread(_prepare, app, slug, root, draft_id, body.sha)
        await _open_gate(app, slug, root)
        if not await asyncio.to_thread(_decide, root, draft_id, "confirm", record["draft"], body.sha):
            raise HTTPException(409, DECIDED)
        _confirmed_shas(app, slug)[draft_id] = body.sha
        confirmed[draft_id] = 0.0
        reason = await asyncio.to_thread(_gate_and_submit, app, slug, root, prompt, record)
        if reason:
            raise HTTPException(409, reason if reason in (BODY_CHANGED, EXITED) else reason + SAVED)
        confirmed[draft_id] = time.time()
        return await asyncio.to_thread(_draft, app, slug, root, draft_id, confirmed)


@router.post("/drafts/{draft_id}/discard")
async def discard(slug: str, draft_id: str, request: Request) -> dict:
    root = resolve(slug)
    _check_id(draft_id)
    app = request.app
    async with _lock(app, slug):
        await _need_on(root)
        if not await asyncio.to_thread(_discard, app, slug, root, draft_id):
            raise HTTPException(409, DECIDED)
        return await asyncio.to_thread(_draft, app, slug, root, draft_id, _confirmed(app, slug))


@router.post("/drafts/{draft_id}/resend")
async def resend(slug: str, draft_id: str, request: Request) -> dict:
    root = resolve(slug)
    _check_id(draft_id)
    app = request.app
    confirmed = _confirmed(app, slug)
    async with _lock(app, slug):
        await _open_gate(app, slug, root)
        if draft_id not in confirmed:
            raise HTTPException(409, NOT_OURS)
        if confirmed[draft_id] and time.time() - confirmed[draft_id] < RESEND_GAP_S:
            raise HTTPException(409, TOO_SOON)
        record, prompt = await asyncio.to_thread(_resend_prompt, root, draft_id, _confirmed_shas(app, slug).get(draft_id, ""))
        reason = await asyncio.to_thread(_gate_and_submit, app, slug, root, prompt, record)
        if reason:
            raise HTTPException(409, reason)
        confirmed[draft_id] = time.time()
        return await asyncio.to_thread(_draft, app, slug, root, draft_id, confirmed)
