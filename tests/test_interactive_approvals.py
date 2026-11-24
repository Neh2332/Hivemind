from __future__ import annotations

import json
import time
from pathlib import Path

import pytest
from conftest import run_hook
from fastapi.testclient import TestClient
from test_permission_request import Answerer, permission

from hivemind import approvals
from hivemind.hook import approval_detail
from hivemind.paths import WorkspacePaths
from hivemind.registry import find_entry
from hivemind.server.app import create_app
from hivemind.store.files import read_events

TOKEN = "t" * 40
TERM = {"HIVEMIND_TERM_ID": "a1b2c3d4e5f6"}
QUESTIONS = [
    {"question": "Which library?", "header": "Library", "options": [{"label": "A", "description": "first"}, {"label": "B", "description": "second"}], "multiSelect": False},
    {"question": "Which extras?", "header": "Extras", "options": [{"label": "X", "description": "x"}, {"label": "Y", "description": "y"}], "multiSelect": True},
]
ASK = {"questions": QUESTIONS}
PLAN = {"plan": "1. Do it\n2. Test it", "planFilePath": "C:/plans/p.md"}
TOOLS = [("AskUserQuestion", ASK), ("ExitPlanMode", PLAN)]


def hook(ws: Path, tool: str, tin: dict, env: dict | None = TERM, **extra) -> dict | None:
    rc, out, _t = run_hook(permission(ws, tool, tin, **extra), ws, env=env)
    assert rc == 0
    return json.loads(out)["hookSpecificOutput"]["decision"] if out else None


def event_types(ws: Path) -> list[str]:
    return [e.type for e in read_events(WorkspacePaths(ws).events).events]


def queued(hm: Path) -> list[Path]:
    queue = approvals.queue_dir(hm)
    return [*(queue / "pending").glob("*.json"), *(queue / "decided").glob("*.json")] if (queue / "pending").exists() else []


def leftover(hm: Path, kind: str, **fields) -> str:
    return approvals.request(hm, {"agent": "manager", "tool": "AskUserQuestion" if kind == "question" else "ExitPlanMode", "detail": kind, "kind": kind, **fields})


def decided(hm: Path, rid: str) -> dict:
    return json.loads((approvals.queue_dir(hm) / "decided" / f"{rid}.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("tool, tin", TOOLS)
def test_the_manager_session_with_the_window_open_prints_nothing_and_queues_nothing(ws, tool, tin):
    with Answerer(ws, "approve") as answerer:
        assert hook(ws, tool, tin) is None
    assert answerer.seen == [] and queued(ws / ".hivemind") == []
    assert "approval_asked" in event_types(ws)
    assert "approved" not in event_types(ws) and "approval_requested" not in event_types(ws)


@pytest.mark.parametrize("tool, tin", TOOLS)
def test_auto_approve_with_the_window_open_prints_nothing_and_queues_nothing(ws, tool, tin):
    approvals.set_auto(True, 1)
    with Answerer(ws, "approve") as answerer:
        assert hook(ws, tool, tin) is None
    assert answerer.seen == [] and queued(ws / ".hivemind") == []
    assert "approval_asked" in event_types(ws) and "approved" not in event_types(ws)


@pytest.mark.parametrize("tool, tin", TOOLS)
def test_a_remembered_rule_with_the_window_open_prints_nothing_and_queues_nothing(ws, tool, tin):
    from hivemind.hook import tool_detail

    hm = ws / ".hivemind"
    for detail in (approval_detail(tool, tin), tool_detail(tool, tin), ""):
        approvals.remember(hm, tool, detail)
    with Answerer(ws, "approve") as answerer:
        assert hook(ws, tool, tin) is None
    assert answerer.seen == [] and queued(hm) == []
    assert "approval_asked" in event_types(ws) and "approved" not in event_types(ws)


@pytest.mark.parametrize("env, extra", [(TERM, {}), (None, {}), (TERM, {"agent_type": "dev", "agent_id": "ag-1234"})])
@pytest.mark.parametrize("tool, tin", TOOLS)
def test_auto_approve_never_answers_a_question_or_plan(ws, tool, tin, env, extra):
    approvals.set_auto(True, 1)
    assert hook(ws, tool, tin, env=env, **extra) is None
    assert "approved" not in event_types(ws)


@pytest.mark.parametrize("env, extra", [(TERM, {}), (None, {}), (TERM, {"agent_type": "dev", "agent_id": "ag-1234"})])
@pytest.mark.parametrize("tool, tin", TOOLS)
def test_a_remembered_rule_never_answers_a_question_or_plan(ws, tool, tin, env, extra):
    from hivemind.hook import tool_detail

    hm = ws / ".hivemind"
    for detail in (approval_detail(tool, tin), tool_detail(tool, tin), ""):
        approvals.remember(hm, tool, detail)
    assert hook(ws, tool, tin, env=env, **extra) is None
    assert "approved" not in event_types(ws)


def pre_tool_use(ws: Path, tool: str, tin: dict) -> str:
    payload = {"hook_event_name": "PreToolUse", "cwd": str(ws), "tool_name": tool, "tool_input": tin}
    rc, out, _t = run_hook(payload, ws, env=TERM)
    assert rc == 0
    return out


@pytest.mark.parametrize("remember", [False, True])
@pytest.mark.parametrize("tool, tin", TOOLS)
def test_pre_tool_use_never_allows_a_question_or_plan(ws, tool, tin, remember):
    approvals.set_auto(True, 1)
    if remember:
        approvals.remember(ws / ".hivemind", tool, approval_detail(tool, tin))
    out = pre_tool_use(ws, tool, tin)
    assert "permissionDecision" not in out or json.loads(out)["hookSpecificOutput"]["permissionDecision"] != "allow"
    assert "approved" not in event_types(ws)


def test_the_approval_helper_returns_before_anything_for_a_question_or_plan(ws):
    from hivemind.hook import Hook

    approvals.set_auto(True, 1)
    h = Hook(ws, {"hook_event_name": "PreToolUse", "tool_name": "AskUserQuestion", "tool_input": ASK})
    h._approval("AskUserQuestion", ASK, "r")
    assert h.output is None and "approved" not in event_types(ws)


def test_a_decide_with_always_on_a_leftover_question_entry_records_no_rule(ws):
    hm = ws / ".hivemind"
    rid = leftover(hm, "question", questions=QUESTIONS)
    assert approvals.decide(hm, rid, "approve", always=True) is True
    assert not approvals.remembered(hm, "AskUserQuestion", "question")
    assert not approvals.remembered(hm, "AskUserQuestion", "")


def test_a_pass_decision_written_while_the_window_is_alive_leaves_claudes_own_prompt(ws):
    import threading

    hm = ws / ".hivemind"
    approvals.touch_heartbeat(hm)
    stop = threading.Event()

    def forge() -> None:
        pending = approvals.queue_dir(hm) / "pending"
        decided_dir = approvals.queue_dir(hm) / "decided"
        written = False
        end = time.monotonic() + 1.5
        while time.monotonic() < end and not stop.is_set():
            approvals.touch_heartbeat(hm)
            files = list(pending.glob("*.json")) if pending.exists() else []
            if files and not written:
                decided_dir.mkdir(parents=True, exist_ok=True)
                rid = files[0].stem
                (decided_dir / f"{rid}.json").write_text(json.dumps({"id": rid, "decision": "pass"}), encoding="utf-8")
                written = True
            time.sleep(0.05)

    t = threading.Thread(target=forge, daemon=True)
    t.start()
    try:
        assert hook(ws, "Bash", {"command": "pytest -q"}) is None
    finally:
        stop.set()
        t.join(2)
    assert "approval_requested" in event_types(ws)
    assert "approved" not in event_types(ws)


def test_the_tool_path_is_unchanged(ws):
    with Answerer(ws, "approve"):
        rc, out, _t = run_hook(permission(ws, "Bash", {"command": "pytest -q"}), ws, env=TERM)
    assert json.loads(out)["hookSpecificOutput"]["decision"] == {"behavior": "allow"}


@pytest.mark.parametrize("kind, fields", [("question", {"questions": QUESTIONS}), ("plan", {"plan": "p"})])
def test_a_leftover_question_or_plan_entry_is_hidden_but_not_deleted(ws, kind, fields):
    hm = ws / ".hivemind"
    rid = leftover(hm, kind, **fields)
    assert all(e["id"] != rid for e in approvals.pending(hm))
    assert (approvals.queue_dir(hm) / "pending" / f"{rid}.json").exists()
    keep = approvals.request(hm, {"tool": "Bash", "detail": "ls"})
    assert [e["id"] for e in approvals.pending(hm)] == [keep]


@pytest.mark.parametrize("kind, fields", [("question", {"questions": QUESTIONS}), ("plan", {"plan": "p"})])
def test_the_route_gives_404_for_a_leftover_question_or_plan(client, ws, kind, fields):
    hm = ws / ".hivemind"
    rid = leftover(hm, kind, **fields)
    r = post(client, ws, rid, decision="approve")
    assert r.status_code == 404 and "no longer waiting" in r.json()["detail"]
    assert not (approvals.queue_dir(hm) / "decided" / f"{rid}.json").exists()


def test_a_forged_pass_decision_is_never_acted_on(ws):
    hm = ws / ".hivemind"
    approvals.touch_heartbeat(hm)
    rid = approvals.request(hm, {"tool": "Bash", "detail": "ls"})
    forged = approvals.queue_dir(hm) / "decided" / f"{rid}.json"
    forged.parent.mkdir(parents=True, exist_ok=True)
    forged.write_text(json.dumps({"id": rid, "decision": "pass"}), encoding="utf-8")
    start = time.monotonic()
    assert approvals.wait(hm, rid, timeout=0.5, poll=0.05) is None
    assert time.monotonic() - start >= 0.4


def test_a_second_decision_leaves_the_first_file_unchanged(ws):
    hm = ws / ".hivemind"
    rid = approvals.request(hm, {"tool": "Bash", "detail": "ls"})
    assert approvals.decide(hm, rid, "approve") is True
    first = (approvals.queue_dir(hm) / "decided" / f"{rid}.json").read_text(encoding="utf-8")
    assert approvals.decide(hm, rid, "reject") is None
    assert (approvals.queue_dir(hm) / "decided" / f"{rid}.json").read_text(encoding="utf-8") == first


def test_a_decided_file_over_64_kb_is_ignored(ws):
    hm = ws / ".hivemind"
    approvals.touch_heartbeat(hm)
    rid = approvals.request(hm, {"tool": "Bash", "detail": "ls"})
    big = approvals.queue_dir(hm) / "decided" / f"{rid}.json"
    big.parent.mkdir(parents=True, exist_ok=True)
    big.write_text(json.dumps({"id": rid, "decision": "approve", "pad": "x" * 1_000_000}), encoding="utf-8")
    start = time.monotonic()
    assert approvals.wait(hm, rid, timeout=5) is None and time.monotonic() - start < 2


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


def post(client, ws, rid: str, **body):
    return client.post(f"/api/ws/{find_entry(ws).slug}/approvals/{rid}", json=body)


@pytest.mark.parametrize("body", [{"decision": "pass"}, {"decision": "maybe"}])
def test_the_route_rejects_a_decision_that_is_not_approve_or_reject(client, ws, body):
    hm = ws / ".hivemind"
    rid = approvals.request(hm, {"tool": "Bash", "detail": "ls"})
    assert post(client, ws, rid, **body).status_code == 422
    assert not (approvals.queue_dir(hm) / "decided" / f"{rid}.json").exists()


def test_the_second_post_on_one_id_gets_409_and_the_first_decision_stays(client, ws, monkeypatch):
    hm = ws / ".hivemind"
    rid = approvals.request(hm, {"tool": "Bash", "detail": "ls"})
    snapshot = approvals.pending(hm)
    monkeypatch.setattr(approvals, "pending", lambda _hm: snapshot)
    assert post(client, ws, rid, decision="approve").status_code == 200
    first = (approvals.queue_dir(hm) / "decided" / f"{rid}.json").read_text(encoding="utf-8")
    r = post(client, ws, rid, decision="reject")
    assert r.status_code == 409 and r.json()["detail"] == "Already answered in another window."
    assert (approvals.queue_dir(hm) / "decided" / f"{rid}.json").read_text(encoding="utf-8") == first
    assert decided(hm, rid)["decision"] == "approve"


def test_an_unknown_id_keeps_the_old_response(client, ws):
    r = post(client, ws, "20260101T000000-abcdef", decision="approve")
    assert r.status_code == 404 and "no longer waiting" in r.json()["detail"]
