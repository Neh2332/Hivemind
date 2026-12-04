from __future__ import annotations

import asyncio
import json
import os
import time
import traceback
import uuid
from dataclasses import dataclass
from pathlib import Path

from hivemind import approvals, hook
from hivemind.agent import chatfile
from hivemind.approval_summary import summarize

GRANT_TTL_S = 120
MAX_QUESTIONS = 20
QUESTION_MAX = 2000
DETAIL_MAX = hook.APPROVAL_CONTENT_LIMIT
REJECTED = "The user rejected this in Hivemind. Do not retry it or work around it. Ask the user if you need it."
NO_ANSWER = "No answer in Hivemind."
DECLINED = "The user declined this."
KEEP_PLANNING = "Keep planning. The user wants changes before you start."
WITHDRAWN = "Withdrawn."
CLAUDE_ASKS = "Claude Code is asking for permission."
BAD_QUESTION = "Hivemind could not show this question. Ask it again with 1 to 20 questions, each with text and options."
DECISIONS = {"allow": "allow", "deny": "deny", "approve": "allow", "keep_planning": "deny"}
ATTENTION_TYPES = {"approval": "permission_prompt", "ask": "permission_prompt", "question": "elicitation_dialog", "plan": "elicitation_dialog"}


def _allow(updated: dict | None = None):
    from claude_agent_sdk import PermissionResultAllow

    return PermissionResultAllow(updated_input=updated)


def _deny(message: str):
    from claude_agent_sdk import PermissionResultDeny

    return PermissionResultDeny(message=message)


def grants_dir(root: Path) -> Path:
    return chatfile.chat_dir(Path(root)) / "grants"


def clear_grants(root: Path, chat_id: str = "") -> None:
    try:
        for path in grants_dir(root).glob(f"{chat_id}-*" if chat_id else "*"):
            try:
                path.unlink()
            except OSError:
                pass
    except OSError:
        pass


def _questions(raw) -> list[dict] | None:
    if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_QUESTIONS:
        return None
    out = []
    for q in raw:
        text = q.get("question") if isinstance(q, dict) else None
        options = q.get("options") if isinstance(q, dict) else None
        if not isinstance(text, str) or not text.strip() or not isinstance(options, list) or not options:
            return None
        opts = []
        for o in options:
            label = o.get("label") if isinstance(o, dict) else o
            if not isinstance(label, str) or not label.strip():
                return None
            opts.append({"label": label[:QUESTION_MAX], "description": str(o.get("description") or "")[:QUESTION_MAX] if isinstance(o, dict) else ""})
        out.append({"question": text[:QUESTION_MAX], "header": str(q.get("header") or "")[:QUESTION_MAX], "options": opts, "multiSelect": bool(q.get("multiSelect"))})
    return out


def _join_answers(questions: list[dict], answers) -> dict[str, str]:
    names = [q["question"] for q in questions]
    if not isinstance(answers, dict):
        raise ValueError("answers is required for a question.")
    if any(key not in names for key in answers):
        raise ValueError("answers names a question this request does not have.")
    out = {}
    for name in names:
        value = answers.get(name)
        text = ", ".join(str(v) for v in value) if isinstance(value, list) else value
        if not isinstance(text, str) or not text.strip():
            raise ValueError(f"Answer every question. Missing: {name[:80]}")
        out[name] = text
    return out


@dataclass(eq=False)
class Entry:
    rid: str
    kind: str
    item: dict
    tool: str = ""
    agent: str = "manager"
    agent_id: str = ""
    task: int | None = None
    detail: str = ""
    tool_use_id: str = ""
    attention: dict | None = None
    future: asyncio.Future | None = None
    withdrawn: bool = False

    def base(self) -> dict:
        return {"tool": self.tool, "agent": self.agent, "agent_id": self.agent_id, "task": self.task}


class Requests:
    def __init__(self, session):
        self.session = session
        self.hm = session.root / ".hivemind"
        self.entries: dict[str, Entry] = {}

    def pending(self) -> list[Entry]:
        return list(self.entries.values())

    def has(self, rid: str) -> bool:
        entry = self.entries.get(rid)
        return entry is not None and (entry.future is None or not entry.future.done())

    def _emit(self, etype: str, detail: str, *, tool: str = "", agent: str = "manager", agent_id: str = "", task: int | None = None, **extra) -> None:
        ev = {"ts": hook.now_iso(), "type": etype, "agent": agent, "task": task, "detail": hook.redact(detail), "tool": tool,
              "session": self.session.session_id[:8]}
        if agent_id:
            ev["agent_id"] = agent_id[:64]
        ev.update({k: (hook.redact(v) if isinstance(v, str) else v) for k, v in extra.items() if v is not None})
        hook.append(self.hm / "events.jsonl", json.dumps(ev, ensure_ascii=False) + "\n")

    def _security(self, kind: str, detail: str, agent: str, task: int | None, status: str) -> None:
        entry = {"ts": hook.now_iso(), "kind": kind, "agent": agent, "source": agent, "task": task, "detail": hook.redact(detail), "status": status}
        hook.append(self.hm / "security.jsonl", json.dumps(entry, ensure_ascii=False) + "\n")

    def _add(self, kind: str, tool_use_id: str, label: str, rid: str | None = None, base: dict | None = None, **fields) -> Entry:
        rid = rid or uuid.uuid4().hex[:12]
        item = {"id": f"request:{rid}", "kind": "request", "ts": hook.now_iso(), "turn": self.session.norm.turn,
                "request": {"kind": kind, "rid": rid, "tool_use_id": tool_use_id, **fields, "state": "pending"}}
        entry = Entry(rid=rid, kind=kind, item=item, tool_use_id=tool_use_id, **(base or {}))
        entry.attention = {"type": ATTENTION_TYPES[kind], "message": hook.short(label, 300), "ts": hook.now_iso()}
        if kind != "approval":
            entry.future = asyncio.get_running_loop().create_future()
        self.entries[rid] = entry
        self.session._put(item)
        self.session.sync_waiting()
        return entry

    def _finish(self, entry: Entry, state: str, answer: dict | None = None) -> None:
        self.entries.pop(entry.rid, None)
        req = {**entry.item["request"], "state": state}
        if answer is not None:
            req["answer"] = answer
        entry.item = {**entry.item, "request": req}
        self.session._put(entry.item)
        self.session.sync_waiting()

    def withdraw(self, rid: str) -> None:
        entry = self.entries.get(rid)
        if entry is None or entry.withdrawn:
            return
        entry.withdrawn = True
        if entry.kind == "approval":
            try:
                approvals.decide(self.hm, rid, "reject")
            except (ValueError, OSError):
                hook.log_error(self.session.root, traceback.format_exc())
            self._emit("approval_withdrawn", hook.short(f"{entry.tool}: {entry.detail}", 200), approval=rid, **entry.base())
        elif entry.future is not None and not entry.future.done():
            entry.future.set_result(None)
        self._finish(entry, "withdrawn")

    def withdraw_all(self) -> None:
        for rid in list(self.entries):
            self.withdraw(rid)

    def moved_on(self, tool_use_id: str) -> None:
        for entry in self.pending():
            if entry.tool_use_id == tool_use_id:
                self.withdraw(entry.rid)

    def respond(self, rid: str, decision: str | None = None, answers=None, message: str | None = None) -> None:
        entry = self.entries.get(rid)
        if entry is None or (entry.future is not None and entry.future.done()):
            raise LookupError("This request is unknown or already answered.")
        if entry.kind == "approval":
            raise ValueError("Answer approvals through the approvals route.")
        if entry.kind == "question":
            answer = {"answers": _join_answers(entry.item["request"]["questions"], answers)}
            result = answer["answers"]
        else:
            if decision not in DECISIONS:
                raise ValueError("decision must be allow or deny.")
            result = answer = {"decision": DECISIONS[decision]}
            if entry.kind == "plan" and message:
                result = {**answer, "message": message}
                answer = result
        entry.future.set_result(result)
        self._finish(entry, "answered", answer)

    async def _wait(self, entry: Entry):
        try:
            return await entry.future
        except asyncio.CancelledError:
            self.withdraw(entry.rid)
            raise

    def _agent(self, ctx) -> tuple[str, str]:
        agent_id = getattr(ctx, "agent_id", None)
        if not isinstance(agent_id, str) or not agent_id:
            return "manager", ""
        types = hook.load_json(self.hm / "runtime.json", {}).get("agent_types")
        name = types.get(agent_id) if isinstance(types, dict) else None
        return (name if isinstance(name, str) and name else "subagent"), agent_id

    def _consume_grant(self, tool_use_id: str, tool: str, tin: dict) -> bool:
        path = grants_dir(self.session.root) / f"{self.session.chat_id}-{hook.grant_key(tool_use_id, tool, tin)}"
        try:
            made = os.stat(path).st_mtime
            os.unlink(path)
        except OSError:
            return False
        return 0 <= time.time() - made <= GRANT_TTL_S

    def _plan_file(self, tool: str, tin: dict) -> bool:
        target = tin.get("file_path")
        if tool not in ("Write", "Edit") or (self.session._reported_mode or self.session.mode) != "plan" or not isinstance(target, str) or not target:
            return False
        try:
            plans = (self.session.manager._account(self.session).home / "plans").resolve()
            return Path(target).resolve().is_relative_to(plans)
        except (OSError, ValueError):
            return False

    async def can_use_tool(self, tool, tin, ctx):
        tin = tin if isinstance(tin, dict) else {}
        tool_use_id = getattr(ctx, "tool_use_id", None)
        tool_use_id = tool_use_id if isinstance(tool_use_id, str) else ""
        if tool == "AskUserQuestion":
            return await self._question(tin, tool_use_id)
        if tool == "ExitPlanMode":
            return await self._plan(tin, tool_use_id)
        if tool_use_id and self._consume_grant(tool_use_id, tool, tin):
            return _allow()
        if self._plan_file(tool, tin):
            return _allow()
        return await self._tool(tool, tin, ctx, tool_use_id)

    async def _question(self, tin: dict, tool_use_id: str):
        questions = _questions(tin.get("questions"))
        if questions is None:
            return _deny(BAD_QUESTION)
        entry = self._add("question", tool_use_id, questions[0]["question"], questions=questions)
        answers = await self._wait(entry)
        return _deny(WITHDRAWN) if answers is None else _allow({**tin, "answers": answers})

    async def _plan(self, tin: dict, tool_use_id: str):
        plan = tin.get("plan")
        plan = plan if isinstance(plan, str) else ""
        entry = self._add("plan", tool_use_id, "Claude has a plan for you to approve.", plan=plan[:DETAIL_MAX])
        answer = await self._wait(entry)
        if answer is None:
            return _deny(WITHDRAWN)
        return _allow() if answer["decision"] == "allow" else _deny(answer.get("message") or KEEP_PLANNING)

    async def _tool(self, tool: str, tin: dict, ctx, tool_use_id: str):
        agent, agent_id = self._agent(ctx)
        detail = hook.approval_detail(tool, tin)
        task = hook.find_task(hook.tool_detail(tool, tin)) or hook.Hook(self.session.root, {}).agent_task(agent)
        base = {"tool": tool, "agent": agent, "agent_id": agent_id, "task": task}
        reason = getattr(ctx, "decision_reason", None)
        reason = reason if isinstance(reason, str) and reason else CLAUDE_ASKS
        kind, why, extra = hook.instant_decision(self.session.root, self.hm, agent, tool, tin, self.session._reported_mode or self.session.mode)
        shown = hook.short(f"{tool}: {detail}", 200)
        if kind == "full_control":
            return await self._ask(tool, tin, detail, why, reason, tool_use_id, base)
        if kind in ("auto", "remembered"):
            self._emit("approved", shown, **base, **extra)
            return _allow()
        if kind in ("deny", "too_large", "no_ui"):
            text = f"Hivemind's rules block this: {why}" if kind == "deny" else why
            self._emit("blocked", hook.short(f"{tool}: {text} | {detail}", 200), **base)
            return _deny(text)
        return await self._approve(tool, tin, detail, reason, tool_use_id, base)

    async def _ask(self, tool: str, tin: dict, detail: str, mode: str, reason: str, tool_use_id: str, base: dict):
        note = f"Claude Code is asking for permission in {mode} mode; Hivemind stepped aside."
        self._emit("full_control", hook.short(f"{tool}: {detail}", 200), permission_mode=mode, asked=True, **base)
        self._security("full_control", f"{tool}: {hook.tool_detail(tool, tin)} | {note}", base["agent"], base["task"], "logged")
        entry = self._add("ask", tool_use_id, f"{tool}: {detail}", base=base, tool=tool, detail=detail[:DETAIL_MAX], reason=reason, mode=mode,
                          agent=base["agent"])
        entry.detail = detail
        answer = await self._wait(entry)
        if answer is None:
            return _deny(WITHDRAWN)
        return _allow() if answer["decision"] == "allow" else _deny(DECLINED)

    async def _approve(self, tool: str, tin: dict, detail: str, reason: str, tool_use_id: str, base: dict):
        s = self.session
        summary, risk = summarize(tool, tin, str(s.root))
        rid = approvals.request(self.hm, {"agent": base["agent"], "tool": tool, "detail": detail, "reason": reason, "summary": summary, "risk": risk,
                                          "task": base["task"], "session": s.session_id[:8], "chat": s.chat_id, "tool_use_id": tool_use_id})
        entry = self._add("approval", tool_use_id, f"{tool}: {detail}", rid=rid, base=base, tool=tool, detail=detail[:DETAIL_MAX], reason=reason,
                          agent=base["agent"])
        entry.detail = detail
        shown = hook.short(f"{tool}: {detail}", 200)
        self._emit("approval_requested", shown, approval=rid, **base)
        try:
            decision = await asyncio.to_thread(approvals.wait, self.hm, rid)
        except asyncio.CancelledError:
            self.withdraw(rid)
            raise
        if entry.withdrawn:
            return _deny(WITHDRAWN)
        if decision == "approve":
            self._emit("approved", shown, approval=rid, **base)
            self._security("approval", f"{tool}: {detail} | {reason}", base["agent"], base["task"], "approved")
            self._finish(entry, "answered", {"decision": "approve"})
            return _allow()
        if decision == "reject":
            self._emit("rejected", shown, approval=rid, **base)
            self._security("approval", f"{tool}: {detail} | {reason}", base["agent"], base["task"], "rejected")
            self._finish(entry, "answered", {"decision": "reject"})
            return _deny(REJECTED)
        self._emit("blocked", hook.short(f"{tool}: {NO_ANSWER} | {detail}", 200), **base)
        self._finish(entry, "withdrawn")
        return _deny(NO_ANSWER)
