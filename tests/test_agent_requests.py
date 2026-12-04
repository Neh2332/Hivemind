from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from claude_agent_sdk import PermissionResultAllow, PermissionResultDeny, SystemMessage, ToolResultBlock, UserMessage
from claude_agent_sdk.types import ToolPermissionContext
from fixtures.fake_sdk import load, prompts
from test_hook_policy import GELATO_CANCEL
from test_permission_request import Answerer

from hivemind import accounts, approvals, hook
from hivemind.agent import chatfile, session
from hivemind.agent import requests as req
from hivemind.agent.session import ChatManager
from hivemind.policy import Policy
from hivemind.registry import find_entry
from hivemind.server import terms, terms_api

SID = "3c6d66d1-531d-4b1e-8117-a9001c12c568"
LS = {"command": "ls -la"}
QUESTIONS = [
    {"question": "Which layout?", "header": "Layout", "options": [{"label": "Grid", "description": "tiles"}, {"label": "List", "description": "rows"}], "multiSelect": False},
    {"question": "Which parts?", "header": "Parts", "options": [{"label": "Header"}, {"label": "Footer"}], "multiSelect": True},
    {"question": "Anything else?", "header": "Other", "options": [{"label": "No"}, {"label": "Other"}], "multiSelect": False},
]


async def until(cond, timeout: float = 5.0):
    end = time.monotonic() + timeout
    while not cond():
        if time.monotonic() > end:
            raise AssertionError("timed out")
        await asyncio.sleep(0.01)


def ctx(tool_use_id: str | None = "toolu_01", **kw) -> ToolPermissionContext:
    return ToolPermissionContext(tool_use_id=tool_use_id, **kw)


def rows(ws: Path, name: str, kind: str | None = None) -> list[dict]:
    path = ws / ".hivemind" / name
    out = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()] if path.exists() else []
    return [r for r in out if kind is None or r.get("type", r.get("kind")) == kind]


def events(ws: Path, kind: str | None = None) -> list[dict]:
    return rows(ws, "events.jsonl", kind)


def approval_events(ws: Path) -> list[dict]:
    return [e for e in events(ws) if e["type"].startswith("approv") or e["type"] == "rejected"]


def security(ws: Path) -> list[dict]:
    return rows(ws, "security.jsonl")


def queue_files(hm: Path) -> list[Path]:
    folder = approvals.queue_dir(hm) / "pending"
    return list(folder.glob("*.json")) if folder.exists() else []


def grant_file(chat, tool_use_id: str, tool: str, tin: dict, prefix: str | None = None) -> Path:
    folder = chat.root / ".hivemind" / "chat" / "grants"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{prefix or chat.chat_id}-{hook.grant_key(tool_use_id, tool, tin)}"
    path.write_text("", encoding="utf-8")
    return path


def wait_answer(monkeypatch, value, seen: list | None = None) -> None:
    def wait(hm, rid, *a, **k):
        if seen is not None:
            seen.extend(e for e in approvals.pending(hm) if e["id"] == rid)
        return value

    monkeypatch.setattr(approvals, "wait", wait)


class Spy:
    def __init__(self, monkeypatch):
        self.calls = []
        spy = self

        def check(policy, data):
            spy.calls.append(data)
            return None

        monkeypatch.setattr(Policy, "check", check)


@pytest.fixture
def env(ws, fake_sdk, monkeypatch):
    ns = SimpleNamespace(ws=ws, hm=ws / ".hivemind", slug=find_entry(ws).slug, fake=fake_sdk, at_connect=None)
    monkeypatch.setattr(terms, "free_background_chat", lambda argv, root, config_dir="": None)
    monkeypatch.setattr(terms_api, "_provision", lambda root: None)
    monkeypatch.setattr(session, "EVENT_WAIT_S", 0)
    monkeypatch.setattr(session, "STOP_WAIT_S", 0.4)
    monkeypatch.setattr(session, "DROP_WAIT_S", 0.4)
    monkeypatch.setattr(session, "KILL_WAIT_S", 0.2)
    monkeypatch.setattr(session, "_job_assign", lambda pid: None)
    monkeypatch.setattr(session, "pid_alive", lambda pid: False)
    monkeypatch.setattr(session.shells, "kill", lambda procs: [p["pid"] for p in procs])

    def factory(options):
        client = fake_sdk(options)
        real = client.connect

        async def connect(prompt=None):
            if ns.at_connect:
                ns.at_connect()
            await real(prompt)

        client.connect = connect
        return client

    ns.manager = ChatManager(client_factory=factory)
    ns.chat = ns.manager.get_or_create(ns.slug, ws)
    ns.chat.session_id = SID
    ns.chat.mode = "default"
    ns.requests = ns.chat.requests
    approvals.touch_heartbeat(ns.hm)
    return ns


def ask(env, tool, tin, context=None):
    return asyncio.ensure_future(env.requests.can_use_tool(tool, tin, context or ctx()))


def rid_of(env) -> str:
    return env.requests.pending()[0].rid


async def pending(env, task=None) -> str:
    await until(lambda: env.requests.pending())
    return rid_of(env)


async def test_question_answers_for_single_multi_and_other(env):
    env.chat.state = "running"
    tin = {"questions": QUESTIONS}
    task = ask(env, "AskUserQuestion", tin)
    rid = await pending(env)
    item = env.chat.items[f"request:{rid}"]
    assert item["kind"] == "request" and item["request"]["state"] == "pending"
    assert item["request"]["kind"] == "question" and item["request"]["tool_use_id"] == "toolu_01"
    assert [q["question"] for q in item["request"]["questions"]] == [q["question"] for q in QUESTIONS]
    assert item["request"]["questions"][1] == {"question": "Which parts?", "header": "Parts", "options": [{"label": "Header", "description": ""}, {"label": "Footer", "description": ""}], "multiSelect": True}
    assert env.chat.state == "waiting" and env.chat.attention["type"] == "elicitation_dialog"
    record = json.loads(env.chat.record_path().read_text(encoding="utf-8"))
    assert record["attention"]["type"] == "elicitation_dialog" and record["busy"] is True
    env.requests.respond(rid, answers={"Which layout?": "Grid", "Which parts?": ["Header", "Footer"], "Anything else?": "make it blue"})
    result = await task
    assert isinstance(result, PermissionResultAllow)
    assert result.updated_input == {**tin, "answers": {"Which layout?": "Grid", "Which parts?": "Header, Footer", "Anything else?": "make it blue"}}
    done = env.chat.items[f"request:{rid}"]["request"]
    assert done["state"] == "answered" and done["answer"] == {"answers": result.updated_input["answers"]}
    assert env.chat.state == "running" and env.chat.attention is None and not env.requests.pending()


def test_question_text_header_and_options_are_cut_to_2000_characters():
    long = "x" * 5000
    (q,) = req._questions([{"question": long, "header": long, "options": [{"label": long, "description": long}, long]}])
    assert len(q["question"]) == len(q["header"]) == 2000
    assert [len(o["label"]) for o in q["options"]] == [2000, 2000]
    assert len(q["options"][0]["description"]) == 2000


async def test_a_bad_question_is_denied_and_bad_answers_are_refused(env):
    for bad in ({}, {"questions": []}, {"questions": [{"question": "", "options": [{"label": "a"}]}]}, {"questions": [{"question": "q"}]},
                {"questions": [{"question": "q", "options": []}]}, {"questions": [{"question": "q", "options": [{"label": ""}]}]},
                {"questions": [{"question": "q", "options": [{"label": "a"}]}] * 21}):
        result = await env.requests.can_use_tool("AskUserQuestion", bad, ctx())
        assert isinstance(result, PermissionResultDeny) and result.message == req.BAD_QUESTION
    assert not env.requests.pending() and not [i for i in env.chat.items.values() if i["kind"] == "request"]
    task = ask(env, "AskUserQuestion", {"questions": QUESTIONS})
    rid = await pending(env)
    for bad in (None, {}, {"Which layout?": "Grid"}, {**{q["question"]: "x" for q in QUESTIONS}, "Nope": "x"}, {**{q["question"]: "x" for q in QUESTIONS}, "Which layout?": "  "}):
        with pytest.raises(ValueError):
            env.requests.respond(rid, answers=bad)
    assert env.requests.has(rid)
    env.requests.withdraw(rid)
    assert (await task).message == req.WITHDRAWN
    with pytest.raises(LookupError):
        env.requests.respond(rid, answers={})
    with pytest.raises(LookupError):
        env.requests.respond("nope", decision="allow")
    assert not env.requests.has("nope")


async def test_plan_approve_and_keep_planning(env):
    tin = next(r["input"] for r in load("plan") if r["dir"] == "can_use_tool" and r["tool"] == "ExitPlanMode")
    env.chat.state = "running"
    task = ask(env, "ExitPlanMode", tin, ctx("toolu_0005"))
    rid = await pending(env)
    item = env.chat.items[f"request:{rid}"]["request"]
    assert item["kind"] == "plan" and item["plan"] == tin["plan"] and item["tool_use_id"] == "toolu_0005" and env.chat.state == "waiting"
    env.requests.respond(rid, decision="approve")
    result = await task
    assert isinstance(result, PermissionResultAllow) and result.updated_input is None
    assert env.chat.items[f"request:{rid}"]["request"]["answer"] == {"decision": "allow"}
    task = ask(env, "ExitPlanMode", tin)
    rid = await pending(env)
    env.requests.respond(rid, decision="keep_planning", message="Add a verify step.")
    result = await task
    assert isinstance(result, PermissionResultDeny) and result.message == "Add a verify step." and result.interrupt is False
    assert env.chat.items[f"request:{rid}"]["request"]["answer"] == {"decision": "deny", "message": "Add a verify step."}
    task = ask(env, "ExitPlanMode", tin)
    env.requests.respond(await pending(env), decision="deny")
    assert (await task).message == req.KEEP_PLANNING
    task = ask(env, "ExitPlanMode", tin)
    rid = await pending(env)
    with pytest.raises(ValueError):
        env.requests.respond(rid, decision="maybe")
    with pytest.raises(ValueError):
        env.requests.respond(rid)
    env.requests.withdraw_all()
    await task
    assert env.chat.state == "running"


@pytest.mark.parametrize("answer", ["approve", "reject", None])
async def test_an_approval_goes_through_the_queue_and_writes_the_hook_events(env, monkeypatch, answer):
    env.chat.state = "running"
    seen: list = []
    wait_answer(monkeypatch, answer, seen)
    tin = {"command": "ls -la", "description": "List files"}
    result = await env.requests.can_use_tool("Bash", tin, ctx("toolu_07", decision_reason="A rule asks."))
    entry = seen[0]
    assert entry["agent"] == "manager" and entry["tool"] == "Bash" and entry["detail"] == "ls -la" and entry["reason"] == "A rule asks."
    assert entry["session"] == SID[:8] and entry["chat"] == env.chat.chat_id and entry["tool_use_id"] == "toolu_07"
    assert entry["summary"] and entry["risk"] and entry["id"]
    rid = entry["id"]
    kinds = [e["type"] for e in events(env.ws)]
    sec = security(env.ws)
    item = env.chat.items[f"request:{rid}"]["request"]
    if answer == "approve":
        assert isinstance(result, PermissionResultAllow)
        assert kinds == ["approval_requested", "approved"] and events(env.ws, "approved")[0]["approval"] == rid
        assert [s["status"] for s in sec] == ["approved"] and item["state"] == "answered" and item["answer"] == {"decision": "approve"}
    elif answer == "reject":
        assert isinstance(result, PermissionResultDeny) and result.message == req.REJECTED
        assert kinds == ["approval_requested", "rejected"] and [s["status"] for s in sec] == ["rejected"]
        assert item["state"] == "answered" and item["answer"] == {"decision": "reject"}
    else:
        assert isinstance(result, PermissionResultDeny) and result.message == req.NO_ANSWER
        assert kinds == ["approval_requested", "blocked"] and sec == [] and item["state"] == "withdrawn"
    requested = events(env.ws, "approval_requested")[0]
    assert requested["agent"] == "manager" and requested["tool"] == "Bash" and requested["session"] == SID[:8] and requested["approval"] == rid
    assert env.chat.state == "running" and not env.requests.pending()
    assert item["kind"] == "approval" and item["rid"] == rid and item["tool_use_id"] == "toolu_07" and item["tool"] == "Bash"


async def test_an_approval_answered_through_the_real_queue(env):
    task = ask(env, "Bash", LS)
    with Answerer(env.ws, "approve") as answerer:
        result = await asyncio.wait_for(task, 5)
    assert isinstance(result, PermissionResultAllow)
    assert len(answerer.seen) == 1 and answerer.seen[0]["chat"] == env.chat.chat_id
    assert queue_files(env.hm) == []


async def test_events_and_security_entries_have_the_hooks_shape(env, monkeypatch):
    monkeypatch.delenv("CLAUDE_CODE_ENTRYPOINT", raising=False)
    wait_answer(monkeypatch, "approve")
    await env.requests.can_use_tool("Bash", LS, ctx())
    h = hook.Hook(env.ws, {"hook_event_name": "PreToolUse", "cwd": str(env.ws), "session_id": SID})
    h.emit("approval_requested", "Bash: ls -la", task=None, tool="Bash", approval="x")
    h.emit("approved", "Bash: ls -la", task=None, tool="Bash", approval="x")
    h.security("approval", "Bash: ls -la | why", source=h.agent, task=None, status="approved")
    mine, theirs = events(env.ws)[:2], events(env.ws)[2:4]
    assert [list(a) for a in mine] == [list(b) for b in theirs]
    assert list(security(env.ws)[0]) == list(security(env.ws)[1])
    assert security(env.ws)[0]["source"] == "manager" and security(env.ws)[0]["agent"] == "manager"


async def test_auto_approve_and_remembered_allow_and_log_approved(env):
    approvals.set_auto(True, 1)
    try:
        result = await env.requests.can_use_tool("Bash", LS, ctx())
    finally:
        approvals.set_auto(False)
    assert isinstance(result, PermissionResultAllow)
    approved = events(env.ws, "approved")
    assert len(approved) == 1 and approved[0]["auto"] is True and queue_files(env.hm) == []
    approvals.remember(env.hm, "Bash", "ls -la")
    result = await env.requests.can_use_tool("Bash", LS, ctx("toolu_02"))
    assert isinstance(result, PermissionResultAllow) and events(env.ws, "approved")[1]["remembered"] is True
    assert queue_files(env.hm) == [] and not [i for i in env.chat.items.values() if i["kind"] == "request"]


async def test_a_pending_mode_change_does_not_switch_the_card_rules_until_the_cli_reports_it(env):
    env.chat.state = "running"
    env.chat.mode = "bypassPermissions"
    env.chat._reported_mode = "default"
    approvals.set_auto(True, 1)
    try:
        task = ask(env, "Bash", LS, ctx())
        done, _ = await asyncio.wait({task}, timeout=1)
        env.requests.withdraw_all()
    finally:
        approvals.set_auto(False)
    assert done and isinstance(task.result(), PermissionResultAllow)
    assert events(env.ws, "approved")[0]["auto"] is True and not events(env.ws, "full_control")
    approvals.remember(env.hm, "Bash", "ls -la")
    result = await asyncio.wait_for(env.requests.can_use_tool("Bash", LS, ctx("toolu_02")), 1)
    assert isinstance(result, PermissionResultAllow) and events(env.ws, "approved")[1]["remembered"] is True
    assert not [i for i in env.chat.items.values() if i["kind"] == "request"]


async def test_a_gelato_write_is_never_auto_allowed(env, monkeypatch):
    tin = {"command": GELATO_CANCEL}
    wait_answer(monkeypatch, "reject")
    approvals.set_auto(True, 1)
    try:
        result = await env.requests.can_use_tool("Bash", tin, ctx())
    finally:
        approvals.set_auto(False)
    assert isinstance(result, PermissionResultDeny) and result.message == req.REJECTED
    approvals.remember(env.hm, "Bash", GELATO_CANCEL)
    result = await env.requests.can_use_tool("Bash", tin, ctx("toolu_02"))
    assert isinstance(result, PermissionResultDeny)
    assert [e["type"] for e in events(env.ws)] == ["approval_requested", "rejected"] * 2
    assert not events(env.ws, "approved")


async def test_policy_deny_and_oversize_changes_are_denied(env, monkeypatch):
    result = await env.requests.can_use_tool("Bash", {"command": "claude -p hi"}, ctx())
    assert isinstance(result, PermissionResultDeny) and result.message.startswith("Hivemind's rules block this: ")
    big = {"file_path": str(env.ws / "notes.txt"), "content": "x" * (hook.APPROVAL_CONTENT_LIMIT + 1)}
    result = await env.requests.can_use_tool("Write", big, ctx("toolu_02"))
    assert isinstance(result, PermissionResultDeny) and "too large" in result.message
    assert [e["type"] for e in events(env.ws)] == ["blocked", "blocked"] and queue_files(env.hm) == []
    Spy(monkeypatch).calls.clear()
    monkeypatch.setattr(Policy, "check", lambda policy, data: (_ for _ in ()).throw(RuntimeError("boom")))
    result = await env.requests.can_use_tool("Bash", LS, ctx("toolu_03"))
    assert isinstance(result, PermissionResultDeny) and result.message.endswith(hook.POLICY_FAILED_REASON)


async def test_a_closed_ui_denies_with_the_open_hivemind_text(env):
    (approvals.queue_dir(env.hm) / approvals.HEARTBEAT).unlink()
    result = await env.requests.can_use_tool("Bash", LS, ctx())
    assert isinstance(result, PermissionResultDeny) and result.message == "Open Hivemind to approve this."
    assert [e["type"] for e in events(env.ws)] == ["blocked"] and queue_files(env.hm) == []


async def test_a_subagent_approval_names_the_subagent(env, monkeypatch):
    row = next(r for r in load("subagent") if r["dir"] == "can_use_tool")
    context = ctx(row["context"]["tool_use_id"], agent_id=row["context"]["agent_id"])
    (env.hm / "runtime.json").write_text(json.dumps({"agent_types": {row["context"]["agent_id"]: "intern"}}), encoding="utf-8")
    spy_calls: list = []
    real = Policy.check
    monkeypatch.setattr(Policy, "check", lambda policy, data: spy_calls.append(data) or real(policy, data))
    seen: list = []
    wait_answer(monkeypatch, "approve", seen)
    result = await env.requests.can_use_tool(row["tool"], row["input"], context)
    assert isinstance(result, PermissionResultAllow) and seen[0]["agent"] == "intern" and spy_calls[0]["agent_type"] == "intern"
    requested = events(env.ws, "approval_requested")[0]
    assert requested["agent"] == "intern" and requested["agent_id"] == row["context"]["agent_id"]
    unknown = await env.requests.can_use_tool("Bash", LS, ctx("toolu_09", agent_id="zzzz1111"))
    assert isinstance(unknown, PermissionResultAllow) and seen[1]["agent"] == "subagent"


@pytest.mark.parametrize("mode", ["auto", "bypassPermissions"])
async def test_full_control_modes_show_a_plain_ask_card(env, monkeypatch, mode):
    spy = Spy(monkeypatch)
    env.chat.mode = mode
    env.chat.state = "running"
    approvals.set_auto(True, 1)
    try:
        for index, (tool, tin, allow) in enumerate([("Bash", {"command": "claude -p hi"}, True), ("Bash", {"command": GELATO_CANCEL}, False), ("Bash", LS, True)]):
            (approvals.queue_dir(env.hm) / approvals.HEARTBEAT).unlink(missing_ok=True)
            task = ask(env, tool, tin, ctx(f"toolu_{index}", decision_reason="A rule asks."))
            rid = await pending(env)
            item = env.chat.items[f"request:{rid}"]["request"]
            assert item["kind"] == "ask" and item["mode"] == mode and item["tool"] == tool and item["reason"] == "A rule asks."
            assert item["tool_use_id"] == f"toolu_{index}" and env.chat.state == "waiting"
            assert queue_files(env.hm) == [] and approvals.pending(env.hm) == []
            env.requests.respond(rid, decision="allow" if allow else "deny")
            result = await task
            if allow:
                assert isinstance(result, PermissionResultAllow)
            else:
                assert isinstance(result, PermissionResultDeny) and result.message == req.DECLINED
            assert env.chat.items[f"request:{rid}"]["request"]["answer"] == {"decision": "allow" if allow else "deny"}
    finally:
        approvals.set_auto(False)
    assert spy.calls == []
    asked = events(env.ws, "full_control")
    assert len(asked) == 3 and all(e["asked"] is True and e["permission_mode"] == mode for e in asked)
    assert [s["kind"] for s in security(env.ws)] == ["full_control"] * 3 and {s["status"] for s in security(env.ws)} == {"logged"}
    assert not events(env.ws, "approval_requested") and not events(env.ws, "approved")


async def test_full_control_entries_match_the_hooks_full_control_ask(env, monkeypatch):
    monkeypatch.delenv("CLAUDE_CODE_ENTRYPOINT", raising=False)
    env.chat.mode = "auto"
    task = ask(env, "Bash", LS)
    env.requests.respond(await pending(env), decision="allow")
    await task
    h = hook.Hook(env.ws, {"hook_event_name": "PermissionRequest", "cwd": str(env.ws), "session_id": SID, "tool_name": "Bash", "tool_input": LS})
    h._full_control_ask("Bash", LS, "auto")
    mine, theirs = events(env.ws)
    assert list(mine) == list(theirs) and mine["detail"] == theirs["detail"] and mine["asked"] is True
    a, b = security(env.ws)
    assert list(a) == list(b) and a["detail"] == b["detail"] and a["source"] == b["source"] == "manager" and a["status"] == "logged"


async def test_full_control_keeps_the_question_and_plan_cards(env):
    env.chat.mode = "auto"
    task = ask(env, "AskUserQuestion", {"questions": QUESTIONS[:1]})
    rid = await pending(env)
    assert env.chat.items[f"request:{rid}"]["request"]["kind"] == "question"
    env.requests.respond(rid, answers={"Which layout?": "List"})
    assert isinstance(await task, PermissionResultAllow)
    task = ask(env, "ExitPlanMode", {"plan": "do it"})
    rid = await pending(env)
    assert env.chat.items[f"request:{rid}"]["request"]["kind"] == "plan"
    env.requests.respond(rid, decision="allow")
    await task
    assert events(env.ws) == [] and security(env.ws) == []


async def test_cancelling_the_callback_removes_the_pending_file_and_writes_no_security_entry(env):
    env.chat.state = "running"
    task = ask(env, "Bash", LS)
    rid = await pending(env)
    await until(lambda: queue_files(env.hm))
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await until(lambda: not queue_files(env.hm), 1.0)
    assert not env.requests.pending() and security(env.ws) == []
    assert [e["type"] for e in events(env.ws)] == ["approval_requested", "approval_withdrawn"]
    assert events(env.ws, "approval_withdrawn")[0]["approval"] == rid
    assert env.chat.items[f"request:{rid}"]["request"]["state"] == "withdrawn" and env.chat.state == "running"
    q = ask(env, "AskUserQuestion", {"questions": QUESTIONS[:1]})
    rid = await pending(env)
    q.cancel()
    with pytest.raises(asyncio.CancelledError):
        await q
    assert env.chat.items[f"request:{rid}"]["request"]["state"] == "withdrawn" and not env.requests.pending()


async def test_stop_withdraws_every_request_without_a_rejected_event(env):
    env.chat.state = "running"
    approval = ask(env, "Bash", LS)
    question = ask(env, "AskUserQuestion", {"questions": QUESTIONS[:1], "x": 1}, ctx("toolu_02"))
    await until(lambda: len(env.requests.pending()) == 2)
    await until(lambda: queue_files(env.hm))
    assert env.chat.state == "waiting"
    await env.chat.stop()
    approved, asked = await asyncio.gather(approval, question)
    assert isinstance(approved, PermissionResultDeny) and approved.message == req.WITHDRAWN and asked.message == req.WITHDRAWN
    await until(lambda: not queue_files(env.hm), 1.0)
    assert [e["type"] for e in events(env.ws) if e["type"] != "stop"] == ["approval_requested", "approval_withdrawn"]
    assert not events(env.ws, "rejected") and security(env.ws) == []
    states = {i["request"]["kind"]: i["request"]["state"] for i in env.chat.items.values() if i["kind"] == "request"}
    assert states == {"approval": "withdrawn", "question": "withdrawn"}
    assert env.chat.state == "idle" and env.chat.attention is None


async def test_a_dropped_process_and_a_turn_end_withdraw_requests(env):
    env.chat.state = "running"
    task = ask(env, "AskUserQuestion", {"questions": QUESTIONS[:1]})
    await pending(env)
    await env.chat._drop_process()
    assert (await task).message == req.WITHDRAWN and not env.requests.pending()
    env.chat.state = "running"
    task = ask(env, "Bash", LS)
    await pending(env)
    env.chat._turn_end(SimpleNamespace(terminal_reason="completed"))
    assert (await task).message == req.WITHDRAWN and env.chat.state == "idle"


async def test_a_frame_for_the_same_tool_use_id_withdraws_the_card(env):
    env.chat.state = "running"
    task = ask(env, "Bash", LS, ctx("toolu_55"))
    other = ask(env, "AskUserQuestion", {"questions": QUESTIONS[:1]}, ctx("toolu_56"))
    await until(lambda: len(env.requests.pending()) == 2)
    env.chat._on_message(UserMessage(content=[ToolResultBlock(tool_use_id="toolu_55", content="denied", is_error=True)]))
    assert (await task).message == req.WITHDRAWN
    assert [e.tool_use_id for e in env.requests.pending()] == ["toolu_56"]
    env.requests.withdraw_all()
    await other


async def test_a_stale_pending_request_loads_as_withdrawn(env):
    env.chat.state = "running"
    task = ask(env, "AskUserQuestion", {"questions": QUESTIONS[:1]})
    rid = await pending(env)
    chatfile.index_put(*env.chat._index_args())
    again = ChatManager(client_factory=env.fake).get_or_create(env.slug, env.ws)
    assert again.chat_id == env.chat.chat_id
    assert again.items[f"request:{rid}"]["request"]["state"] == "withdrawn"
    env.requests.withdraw_all()
    await task


async def test_a_matching_grant_allows_without_a_card_and_is_used_once(env, monkeypatch):
    tin = {"command": "git push origin main"}
    path = grant_file(env.chat, "toolu_01", "Bash", tin)
    result = await env.requests.can_use_tool("Bash", tin, ctx("toolu_01"))
    assert isinstance(result, PermissionResultAllow) and not path.exists()
    assert events(env.ws) == [] and security(env.ws) == [] and not [i for i in env.chat.items.values() if i["kind"] == "request"]
    wait_answer(monkeypatch, "approve")
    await env.requests.can_use_tool("Bash", tin, ctx("toolu_01"))
    assert [e["type"] for e in events(env.ws)] == ["approval_requested", "approved"]


@pytest.mark.parametrize("case", ["stale", "future", "other_chat", "other_id", "other_command"])
async def test_a_grant_that_does_not_match_falls_through_to_the_normal_flow(env, monkeypatch, case):
    tin = {"command": "git push origin main"}
    spec = {"id": "toolu_01", "tin": tin, "prefix": None}
    if case == "other_chat":
        spec["prefix"] = "a1b2c3d4e5f6"
    elif case == "other_id":
        spec["id"] = "toolu_99"
    elif case == "other_command":
        spec["tin"] = {"command": "git push origin dev"}
    path = grant_file(env.chat, spec["id"], "Bash", spec["tin"], spec["prefix"])
    if case in ("stale", "future"):
        shift = -(req.GRANT_TTL_S + 1) if case == "stale" else 60
        os.utime(path, (time.time() + shift, time.time() + shift))
    wait_answer(monkeypatch, "approve")
    result = await env.requests.can_use_tool("Bash", tin, ctx("toolu_01"))
    assert isinstance(result, PermissionResultAllow)
    assert [e["type"] for e in events(env.ws)] == ["approval_requested", "approved"]
    assert path.exists() == (case not in ("stale", "future"))


async def test_a_call_without_a_tool_use_id_skips_the_grant_check(env, monkeypatch):
    tin = {"command": "git push origin main"}
    path = grant_file(env.chat, "", "Bash", tin)
    wait_answer(monkeypatch, "approve")
    await env.requests.can_use_tool("Bash", tin, ctx(None))
    assert [e["type"] for e in events(env.ws)] == ["approval_requested", "approved"] and path.exists()


async def test_the_askrule_replay_uses_a_grant_then_asks_for_the_next_call(env, monkeypatch):
    rows_ = load("askrule")
    first, second = prompts(rows_)
    calls = [r for r in rows_ if r["dir"] == "can_use_tool"]
    env.at_connect = lambda: grant_file(env.chat, calls[0]["context"]["tool_use_id"], calls[0]["tool"], calls[0]["input"])
    wait_answer(monkeypatch, "approve")
    env.fake.use("askrule")
    await env.chat.send(first)
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))
    assert not approval_events(env.ws) and not [i for i in env.chat.items.values() if i["kind"] == "request"]
    assert list((env.hm / "chat" / "grants").iterdir()) == []
    await env.chat.send(second)
    await until(lambda: sum(1 for i in env.chat.order if i.startswith("turn:")) == 2)
    assert [e["type"] for e in approval_events(env.ws)] == ["approval_requested", "approved"]
    assert [a.behavior for a in env.fake.clients[0].answers] == ["allow", "allow"]


async def test_grants_are_cleared_by_set_mode_connect_close_and_a_mode_report(env):
    tin = {"command": "git push origin main"}
    path = grant_file(env.chat, "toolu_01", "Bash", tin)
    env.chat.set_mode("auto")
    assert not path.exists() and env.chat.mode == "auto" and env.chat.public_state()["mode"] == "auto"
    other = grant_file(env.chat, "toolu_02", "Bash", tin, prefix="a1b2c3d4e5f6")
    kept = grant_file(env.chat, "toolu_03", "Bash", tin)
    env.chat.set_mode("default")
    assert not kept.exists() and other.exists()
    env.fake.use("basic")
    path = grant_file(env.chat, "toolu_01", "Bash", tin)
    await env.chat.manager.ensure_started(env.slug)
    assert not path.exists() and other.exists()
    path = grant_file(env.chat, "toolu_01", "Bash", tin)
    env.chat._on_message(SystemMessage(subtype="status", data={"status": "requesting"}))
    env.chat._on_message(SystemMessage(subtype="init", data={"permissionMode": "default"}))
    assert path.exists()
    env.chat._on_message(SystemMessage(subtype="status", data={"permissionMode": "acceptEdits"}))
    assert not path.exists()
    path = grant_file(env.chat, "toolu_01", "Bash", tin)
    env.chat._on_message(SystemMessage(subtype="status", data={"permissionMode": "acceptEdits"}))
    assert path.exists()
    await env.chat.close()
    assert not path.exists() and other.exists()


async def test_the_startup_sweep_clears_every_grant(env):
    other = grant_file(env.chat, "toolu_02", "Bash", LS, prefix="a1b2c3d4e5f6")
    mine = grant_file(env.chat, "toolu_03", "Bash", LS)
    ChatManager()
    assert not other.exists() and not mine.exists()


async def test_the_mode_replay_clears_a_grant_when_the_cli_reports_another_mode(env):
    env.fake.use("mode", strict=False)
    tin = {"command": "git push origin main"}
    env.at_connect = lambda: grant_file(env.chat, "toolu_01", "Bash", tin)
    await env.chat.manager.ensure_started(env.slug)
    path = next((env.hm / "chat" / "grants").iterdir())
    client = env.fake.clients[0]
    await asyncio.sleep(0.05)
    assert path.exists()
    await client.set_permission_mode("acceptEdits")
    await env.chat.send(prompts(load("mode"))[0])
    await until(lambda: not path.exists())
    assert env.chat._reported_mode == "acceptEdits"
    await env.chat.close()


async def test_a_plan_file_write_in_plan_mode_is_allowed_without_a_card(env):
    row = next(r for r in load("plan") if r["dir"] == "can_use_tool" and r["tool"] == "Write")
    plans = accounts.default_home() / "plans"
    target = plans / "spike-test-act-directly-kind-castle.md"
    env.chat.mode = "plan"
    for tool, tin in (("Write", {**row["input"], "file_path": str(target)}), ("Edit", {"file_path": str(target), "old_string": "a", "new_string": "b"})):
        result = await env.requests.can_use_tool(tool, tin, ctx("toolu_04", blocked_path=str(Path.home() / ".claude" / "plans" / "x.md")))
        assert isinstance(result, PermissionResultAllow)
    assert events(env.ws) == [] and queue_files(env.hm) == []


@pytest.mark.parametrize("case", ["blocked_path_only", "default_mode", "plan_not_reported", "traversal", "other_tool"])
async def test_a_write_outside_the_account_plans_folder_is_not_auto_allowed(env, monkeypatch, case):
    plans = accounts.default_home() / "plans"
    target = Path.home() / ".claude" / "plans" / "x.md"
    tool = "Write"
    env.chat.mode = "plan"
    if case == "default_mode":
        env.chat.mode = "default"
        target = plans / "x.md"
    elif case == "plan_not_reported":
        env.chat._reported_mode = "default"
        target = plans / "x.md"
    elif case == "traversal":
        target = plans / ".." / "settings.json"
    elif case == "other_tool":
        tool, target = "MultiEdit", plans / "x.md"
    wait_answer(monkeypatch, "reject")
    result = await env.requests.can_use_tool(tool, {"file_path": str(target), "content": "x"}, ctx("toolu_04", blocked_path=str(plans / "x.md")))
    assert isinstance(result, PermissionResultDeny)
    assert [e["type"] for e in events(env.ws)] == ["approval_requested", "rejected"]


async def test_attention_and_the_waiting_state_follow_the_pending_requests(env):
    env.chat.state = "running"
    one = ask(env, "AskUserQuestion", {"questions": QUESTIONS[:1]})
    two = ask(env, "ExitPlanMode", {"plan": "p"}, ctx("toolu_02"))
    await until(lambda: len(env.requests.pending()) == 2)
    first, second = [e.rid for e in env.requests.pending()]

    def record():
        return json.loads(env.chat.record_path().read_text(encoding="utf-8"))

    assert env.chat.state == "waiting" and record()["attention"]["message"] == "Which layout?"
    env.requests.respond(first, answers={"Which layout?": "Grid"})
    await one
    assert env.chat.state == "waiting" and record()["attention"]["type"] == "elicitation_dialog"
    env.requests.respond(second, decision="allow")
    await two
    assert env.chat.state == "running" and record()["attention"] is None and record()["busy"] is True

