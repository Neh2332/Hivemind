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


class Replier(Answerer):
    def __init__(self, ws: Path, decision: str, **fields) -> None:
        super().__init__(ws, decision)
        self.fields = fields

    def loop(self) -> None:
        while not self.stop.is_set():
            approvals.touch_heartbeat(self.hm)
            for entry in approvals.pending(self.hm):
                if any(s["id"] == entry["id"] for s in self.seen):
                    continue
                self.seen.append(entry)
                self.answer(entry)
            time.sleep(0.05)

    def answer(self, entry: dict) -> None:
        approvals.decide(self.hm, entry["id"], self.decision, entry=entry, **self.fields)


class Forger(Replier):
    def answer(self, entry: dict) -> None:
        approvals._write(approvals.queue_dir(self.hm) / "decided" / f"{entry['id']}.json", {"id": entry["id"], "decision": self.decision, **self.fields})


def hook(ws: Path, tool: str, tin: dict, env: dict | None = TERM, **extra) -> dict | None:
    rc, out, _t = run_hook(permission(ws, tool, tin, **extra), ws, env=env)
    assert rc == 0
    return json.loads(out)["hookSpecificOutput"]["decision"] if out else None


def event_types(ws: Path) -> list[str]:
    return [e.type for e in read_events(WorkspacePaths(ws).events).events]


def test_a_question_answer_is_echoed_with_the_questions(ws):
    answers = {"Which library?": "B", "Which extras?": "X, Y"}
    with Replier(ws, "approve", answers=answers) as replier:
        decision = hook(ws, "AskUserQuestion", ASK)
    assert decision == {"behavior": "allow", "updatedInput": {"questions": QUESTIONS, "answers": answers}}
    entry = replier.seen[0]
    assert entry["kind"] == "question" and [q["question"] for q in entry["questions"]] == ["Which library?", "Which extras?"]
    assert "approved" in event_types(ws)


def test_quotes_newlines_and_script_tags_come_back_unchanged(ws):
    nasty = 'say "hi"\nline two </script><b>\\ \u00e9'
    answers = {"Which library?": nasty, "Which extras?": "a, b"}
    with Replier(ws, "approve", answers=answers):
        rc, out, _t = run_hook(permission(ws, "AskUserQuestion", ASK), ws, env=TERM)
    assert json.loads(out)["hookSpecificOutput"]["decision"]["updatedInput"]["answers"] == answers


def test_a_plan_approved_with_a_mode_sets_the_session_mode(ws):
    with Replier(ws, "approve", mode="acceptEdits") as replier:
        decision = hook(ws, "ExitPlanMode", PLAN)
    assert decision == {"behavior": "allow", "updatedInput": PLAN, "updatedPermissions": [{"type": "setMode", "mode": "acceptEdits", "destination": "session"}]}
    assert replier.seen[0]["kind"] == "plan" and replier.seen[0]["plan"] == PLAN["plan"] and replier.seen[0]["planFilePath"] == "C:/plans/p.md"


def test_a_plan_approved_without_a_mode_changes_no_permissions(ws):
    with Replier(ws, "approve"):
        decision = hook(ws, "ExitPlanMode", PLAN)
    assert decision == {"behavior": "allow", "updatedInput": PLAN}


@pytest.mark.parametrize("tool, tin", [("AskUserQuestion", ASK), ("ExitPlanMode", PLAN)])
def test_reject_denies_with_the_note_or_the_default_message(ws, tool, tin):
    with Replier(ws, "reject", note="Use B instead."):
        decision = hook(ws, tool, tin)
    assert decision == {"behavior": "deny", "message": "Use B instead.", "interrupt": False}
    with Replier(ws, "reject", note=""):
        decision = hook(ws, tool, tin)
    assert decision["message"] == "The user said no in Hivemind."
    assert "rejected" in event_types(ws)


@pytest.mark.parametrize("tool, tin, decision, fields", [
    ("AskUserQuestion", ASK, "pass", {}),
    ("ExitPlanMode", PLAN, "pass", {}),
    ("AskUserQuestion", ASK, "approve", {}),
    ("AskUserQuestion", ASK, "approve", {"answers": {}}),
])
def test_a_pass_and_a_question_approved_without_answers_print_nothing(ws, tool, tin, decision, fields):
    with Replier(ws, decision, **fields):
        assert hook(ws, tool, tin) is None
    assert "approval_asked" in event_types(ws) and "approved" not in event_types(ws)


def test_a_closed_window_prints_nothing_and_queues_nothing(ws):
    assert hook(ws, "AskUserQuestion", ASK) is None
    assert not approvals.pending(ws / ".hivemind")
    assert "approval_asked" in event_types(ws)


@pytest.mark.parametrize("env, extra", [(None, {}), (TERM, {"agent_type": "dev", "agent_id": "ag-1234"}), ({"CLAUDE_CODE_ENTRYPOINT": "claude-vscode", **TERM}, {})])
def test_outside_the_manager_chat_session_the_old_dialog_shows(ws, env, extra):
    with Replier(ws, "approve", answers={"Which library?": "A", "Which extras?": "X"}) as replier:
        assert hook(ws, "AskUserQuestion", ASK, env=env, **extra) is None
        assert hook(ws, "ExitPlanMode", PLAN, env=env, **extra) is None
    assert replier.seen == [] and "approved" not in event_types(ws)


@pytest.mark.parametrize("env, extra", [(TERM, {}), (None, {}), (TERM, {"agent_type": "dev", "agent_id": "ag-1234"})])
@pytest.mark.parametrize("tool, tin", [("AskUserQuestion", ASK), ("ExitPlanMode", PLAN)])
def test_auto_approve_never_answers_a_question_or_plan(ws, tool, tin, env, extra):
    approvals.set_auto(True, 1)
    assert hook(ws, tool, tin, env=env, **extra) is None
    assert "approved" not in event_types(ws)


@pytest.mark.parametrize("env, extra", [(TERM, {}), (None, {}), (TERM, {"agent_type": "dev", "agent_id": "ag-1234"})])
@pytest.mark.parametrize("tool, tin", [("AskUserQuestion", ASK), ("ExitPlanMode", PLAN)])
def test_a_remembered_rule_never_answers_a_question_or_plan(ws, tool, tin, env, extra):
    from hivemind.hook import tool_detail

    hm = ws / ".hivemind"
    for detail in (approval_detail(tool, tin), tool_detail(tool, tin), ""):
        approvals.remember(hm, tool, detail)
    assert hook(ws, tool, tin, env=env, **extra) is None
    assert "approved" not in event_types(ws)


@pytest.mark.parametrize("tool, tin, fields", [
    ("ExitPlanMode", PLAN, {"mode": "bypassPermissions"}),
    ("ExitPlanMode", PLAN, {"mode": "auto"}),
    ("AskUserQuestion", ASK, {"answers": {"Not asked": "A"}}),
    ("AskUserQuestion", ASK, {"answers": {"Which library?": 3}}),
    ("AskUserQuestion", ASK, {"answers": {"Which library?": "x" * 2001}}),
    ("AskUserQuestion", ASK, {"answers": ["A"]}),
    ("AskUserQuestion", ASK, {"answers": {"Which library?": "A"}, "note": 5}),
    ("ExitPlanMode", PLAN, {"note": "n" * 4001}),
])
def test_a_forged_decided_file_prints_nothing(ws, tool, tin, fields):
    with Forger(ws, "approve", **fields):
        assert hook(ws, tool, tin) is None
    assert "approved" not in event_types(ws)


def test_a_forged_file_with_valid_fields_still_passes_the_hook_checks(ws):
    answers = {"Which library?": "A", "Which extras?": "X"}
    with Forger(ws, "approve", answers=answers):
        decision = hook(ws, "AskUserQuestion", ASK)
    assert decision["updatedInput"]["answers"] == answers


def test_a_decided_file_answering_only_one_of_two_questions_prints_nothing(ws):
    with Forger(ws, "approve", answers={"Which library?": "A"}):
        assert hook(ws, "AskUserQuestion", ASK) is None
    assert "approved" not in event_types(ws)
    assert approvals.checked({"decision": "approve", "answers": {"Which library?": "A"}}, ASK) is None


def test_a_one_megabyte_decided_file_is_a_pass(ws):
    answers = {"Which library?": "A", "Which extras?": "X"}
    with Forger(ws, "approve", answers=answers, pad="x" * 1_000_000):
        start = time.monotonic()
        assert hook(ws, "AskUserQuestion", ASK) is None
        assert time.monotonic() - start < 10
    assert "approved" not in event_types(ws)
    hm = ws / ".hivemind"
    approvals.touch_heartbeat(hm)
    rid = pending(hm, "question", questions=QUESTIONS)
    big = approvals.queue_dir(hm) / "decided" / f"{rid}.json"
    big.write_text(json.dumps({"id": rid, "decision": "approve", "answers": answers, "pad": "x" * 1_000_000}), encoding="utf-8")
    start = time.monotonic()
    assert approvals.wait_decision(hm, rid, ASK, timeout=5) is None and time.monotonic() - start < 2


def test_a_long_question_prints_nothing_and_queues_nothing(ws):
    tin = {"questions": [{"question": "q" * 600, "header": "h", "options": [{"label": "A", "description": "a"}], "multiSelect": False}]}
    with Replier(ws, "approve", answers={"q" * 500: "A"}) as replier:
        assert hook(ws, "AskUserQuestion", tin) is None
    assert replier.seen == [] and "approval_asked" in event_types(ws) and "approval_requested" not in event_types(ws)
    queue = approvals.queue_dir(ws / ".hivemind")
    assert not list((queue / "pending").glob("*.json")) and not list((queue / "decided").glob("*.json"))


@pytest.mark.parametrize("questions", [
    [{"question": "Same?", "options": []}, {"question": "Same?", "options": []}],
    [{"question": f"q{n}", "options": []} for n in range(5)],
    [],
    "not a list",
])
def test_duplicate_too_many_or_malformed_questions_leave_claudes_own_dialog(ws, questions):
    with Replier(ws, "approve", answers={"Same?": "A"}) as replier:
        assert hook(ws, "AskUserQuestion", {"questions": questions}) is None
    assert replier.seen == [] and "approval_requested" not in event_types(ws)


def test_a_question_entry_summary_is_the_first_question_cut_to_300(ws):
    hm = ws / ".hivemind"
    rid = pending(hm, "question", questions=[{"question": "q" * 450, "options": []}, {"question": "second", "options": []}])
    stored = next(e for e in approvals.pending(hm) if e["id"] == rid)
    assert stored["summary"] == "q" * 300 and stored["detail"] == "question"
    rid = pending(hm, "question", questions=QUESTIONS)
    assert next(e for e in approvals.pending(hm) if e["id"] == rid)["summary"] == "Which library?"


def test_a_plan_entry_summary_is_its_first_non_empty_line_cut_to_300(ws):
    hm = ws / ".hivemind"
    rid = pending(hm, "plan", plan="\n  \n" + "p" * 450 + "\nsecond line")
    stored = next(e for e in approvals.pending(hm) if e["id"] == rid)
    assert stored["summary"] == "p" * 300 and stored["detail"] == "plan" and stored["plan"].endswith("second line") and stored["planTruncated"] is False
    rid = pending(hm, "plan", plan="1. Do it\n2. Test it")
    assert next(e for e in approvals.pending(hm) if e["id"] == rid)["summary"] == "1. Do it"


def test_the_tool_path_is_unchanged(ws):
    with Answerer(ws, "approve"):
        rc, out, _t = run_hook(permission(ws, "Bash", {"command": "pytest -q"}), ws, env=TERM)
    assert json.loads(out)["hookSpecificOutput"]["decision"] == {"behavior": "allow"}


def pending(hm: Path, kind: str, **fields) -> str:
    return approvals.request(hm, {"agent": "manager", "tool": "AskUserQuestion" if kind == "question" else "ExitPlanMode", "detail": kind, "kind": kind, **fields})


def decided(hm: Path, rid: str) -> dict:
    return json.loads((approvals.queue_dir(hm) / "decided" / f"{rid}.json").read_text(encoding="utf-8"))


def test_a_second_decision_leaves_the_first_file_unchanged(ws):
    hm = ws / ".hivemind"
    rid = pending(hm, "question", questions=QUESTIONS)
    assert approvals.decide(hm, rid, "approve", answers={"Which library?": "A", "Which extras?": "X"}) is True
    first = (approvals.queue_dir(hm) / "decided" / f"{rid}.json").read_text(encoding="utf-8")
    assert approvals.decide(hm, rid, "reject", note="changed my mind") is None
    assert (approvals.queue_dir(hm) / "decided" / f"{rid}.json").read_text(encoding="utf-8") == first


@pytest.mark.parametrize("kind, fields", [("question", {"questions": QUESTIONS}), ("plan", {"plan": "p"})])
def test_always_on_a_question_or_plan_never_remembers(ws, monkeypatch, kind, fields):
    hm = ws / ".hivemind"
    calls = []
    monkeypatch.setattr(approvals, "remember", lambda *a: calls.append(a))
    rid = pending(hm, kind, **fields)
    assert approvals.decide(hm, rid, "approve", always=True) is True
    assert calls == [] and decided(hm, rid)["decision"] == "approve"
    rid = approvals.request(hm, {"tool": "Bash", "detail": "ls"})
    approvals.decide(hm, rid, "approve", always=True)
    assert [c[1:] for c in calls] == [("Bash", "ls")]


def test_a_long_plan_is_stored_cut_to_50000_with_a_flag(ws):
    hm = ws / ".hivemind"
    rid = pending(hm, "plan", plan="p" * 120000, planFilePath="C:/plans/p.md")
    stored = next(e for e in approvals.pending(hm) if e["id"] == rid)
    assert len(stored["plan"]) == 50000 and stored["planTruncated"] is True and stored["planFilePath"] == "C:/plans/p.md"
    rid = pending(hm, "plan", plan="short")
    short = next(e for e in approvals.pending(hm) if e["id"] == rid)
    assert short["plan"] == "short" and short["planTruncated"] is False


def test_questions_are_capped_when_stored(ws):
    hm = ws / ".hivemind"
    many = [{"question": f"q{n}" + "z" * 600, "header": "h" * 600, "options": [{"label": f"l{n}" * 400, "description": "d" * 600} for n in range(12)], "multiSelect": True} for n in range(6)]
    rid = pending(hm, "question", questions=many + ["junk", {"nope": 1}])
    stored = next(e for e in approvals.pending(hm) if e["id"] == rid)
    assert len(stored["questions"]) == 4
    q = stored["questions"][0]
    assert len(q["question"]) == 500 and len(q["header"]) == 500 and len(q["options"]) == 8 and q["multiSelect"] is True
    assert all(len(o["label"]) == 500 and len(o["description"]) == 500 for o in q["options"])


def test_wait_decision_returns_the_checked_fields_and_none_on_pass_or_timeout(ws):
    hm = ws / ".hivemind"
    approvals.touch_heartbeat(hm)
    rid = pending(hm, "question", questions=QUESTIONS)
    full = {"Which library?": "A", "Which extras?": "X"}
    approvals.decide(hm, rid, "approve", answers=full, note="ok")
    assert approvals.wait_decision(hm, rid, ASK, timeout=1) == {"decision": "approve", "answers": full, "note": "ok"}
    rid = pending(hm, "plan", plan="p")
    approvals.decide(hm, rid, "pass")
    assert approvals.wait_decision(hm, rid, PLAN, timeout=1) is None
    rid = pending(hm, "plan", plan="p")
    approvals.decide(hm, rid, "pass")
    start = time.monotonic()
    assert approvals.wait(hm, rid, timeout=5) is None and time.monotonic() - start < 2
    rid = pending(hm, "plan", plan="p")
    assert approvals.wait_decision(hm, rid, PLAN, timeout=0.3, poll=0.05) is None
    assert not (approvals.queue_dir(hm) / "pending" / f"{rid}.json").exists()


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


def post(client, ws, rid: str, **body):
    return client.post(f"/api/ws/{find_entry(ws).slug}/approvals/{rid}", json=body)


def test_the_route_stores_answers_note_and_mode(client, ws):
    hm = ws / ".hivemind"
    rid = pending(hm, "question", questions=QUESTIONS)
    answers = {"Which library?": "A", "Which extras?": "X, Y"}
    assert post(client, ws, rid, decision="approve", answers=answers, note="fine").status_code == 200
    assert decided(hm, rid)["answers"] == answers and decided(hm, rid)["note"] == "fine"
    rid = pending(hm, "plan", plan="p")
    assert post(client, ws, rid, decision="approve", mode="default").status_code == 200
    assert decided(hm, rid)["mode"] == "default"
    rid = pending(hm, "plan", plan="p")
    assert post(client, ws, rid, decision="pass").json()["message"] == "Left for Claude's own dialog."
    rid = approvals.request(hm, {"tool": "Bash", "detail": "ls"})
    assert post(client, ws, rid, decision="pass").status_code == 200 and decided(hm, rid)["decision"] == "pass"


@pytest.mark.parametrize("kind, fields, body", [
    ("question", {"questions": QUESTIONS}, {"decision": "approve", "answers": {"Which library?": "A", "Nope": "A"}}),
    ("question", {"questions": QUESTIONS}, {"decision": "approve", "answers": {"Which library?": "A"}}),
    ("question", {"questions": QUESTIONS}, {"decision": "approve", "answers": {"Which library?": "x" * 2001, "Which extras?": "X"}}),
    ("question", {"questions": QUESTIONS}, {"decision": "approve", "answers": {"Which library?": 3, "Which extras?": "X"}}),
    ("question", {"questions": QUESTIONS}, {"decision": "reject", "note": "n" * 4001}),
    ("question", {"questions": QUESTIONS}, {"decision": "approve", "mode": "default"}),
    ("question", {"questions": QUESTIONS}, {"decision": "approve", "always": True}),
    ("plan", {"plan": "p"}, {"decision": "approve", "answers": {"Which library?": "A"}}),
    ("plan", {"plan": "p"}, {"decision": "approve", "always": True}),
    ("plan", {"plan": "p"}, {"decision": "approve", "mode": "auto"}),
    ("plan", {"plan": "p"}, {"decision": "approve", "mode": "bypassPermissions"}),
    ("tool", {}, {"decision": "approve", "mode": "default"}),
    ("tool", {}, {"decision": "approve", "answers": {}}),
    ("tool", {}, {"decision": "maybe"}),
])
def test_the_route_rejects_a_body_that_does_not_fit_the_entry(client, ws, monkeypatch, kind, fields, body):
    hm = ws / ".hivemind"
    monkeypatch.setattr(approvals, "remember", lambda *a: pytest.fail("remember was called"))
    rid = pending(hm, kind, **fields) if kind != "tool" else approvals.request(hm, {"tool": "Bash", "detail": "ls"})
    assert post(client, ws, rid, **body).status_code == 422
    assert not (approvals.queue_dir(hm) / "decided" / f"{rid}.json").exists()


def test_the_second_post_on_one_id_gets_409_and_the_first_decision_stays(client, ws, monkeypatch):
    hm = ws / ".hivemind"
    rid = pending(hm, "question", questions=QUESTIONS)
    snapshot = approvals.pending(hm)
    monkeypatch.setattr(approvals, "pending", lambda _hm: snapshot)
    answers = {"Which library?": "A", "Which extras?": "X"}
    assert post(client, ws, rid, decision="approve", answers=answers).status_code == 200
    first = (approvals.queue_dir(hm) / "decided" / f"{rid}.json").read_text(encoding="utf-8")
    r = post(client, ws, rid, decision="reject", note="late")
    assert r.status_code == 409 and r.json()["detail"] == "Already answered in another window."
    assert (approvals.queue_dir(hm) / "decided" / f"{rid}.json").read_text(encoding="utf-8") == first
    assert decided(hm, rid)["decision"] == "approve"


@pytest.mark.parametrize("body", [{"decision": "approve"}, {"decision": "approve", "answers": {}}])
def test_approving_a_question_with_no_answers_gets_422(client, ws, body):
    hm = ws / ".hivemind"
    rid = pending(hm, "question", questions=QUESTIONS)
    r = post(client, ws, rid, **body)
    assert r.status_code == 422 and r.json()["detail"] == "Answer each question, or choose Answer in terminal."
    assert not (approvals.queue_dir(hm) / "decided" / f"{rid}.json").exists()
    assert post(client, ws, rid, decision="pass").status_code == 200


def test_an_unknown_id_keeps_the_old_response(client, ws):
    r = post(client, ws, "20260101T000000-abcdef", decision="approve")
    assert r.status_code == 404 and "no longer waiting" in r.json()["detail"]
