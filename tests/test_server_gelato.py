from __future__ import annotations

import asyncio
import hashlib
import json
import shutil
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fake_chat import install
from fastapi.testclient import TestClient

from hivemind import approvals, autopilot, gelato_skills, resume, toolkit
from hivemind import gelato_station as gs
from hivemind.agent.session import ChatError, ChatRefused
from hivemind.init import init_workspace
from hivemind.registry import find_entry
from hivemind.server import gelato_api
from hivemind.server.api import resolve
from hivemind.server.app import create_app

TOKEN = "t" * 40
FIXTURE = Path(__file__).parent / "fixtures" / "gelato"
APIS_KEY = "gelato-connect-apis@gelato-connect"
CANCEL = "cancel-order-10045"
UPDATE = "update-item-77"
SAVED = " Your confirmation is saved. Press Send to Claude again when Claude is free."
EXITED = "Claude exited before the instruction was sent. Open Claude and press Send to Claude again."
BODY_CHANGED = "The confirmed body file changed before Hivemind could send it. Nothing was sent."
CHANGED = "The draft changed since you looked at it. Review it again."


@pytest.fixture
def fx(tmp_path, monkeypatch):
    root = tmp_path / "fx"
    shutil.copytree(FIXTURE, root)
    plugins = root / "claude_home" / "plugins" / "installed_plugins.json"
    plugins.write_text(plugins.read_text(encoding="utf-8").replace("{ROOT}", root.as_posix()), encoding="utf-8")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(root / "claude_home"))
    monkeypatch.setenv("GELATO_CONNECT_HOME", str(root / "gelato_home"))
    gelato_skills._CATALOG.clear()
    gs._CACHE.clear()
    gs._PRUNED.clear()
    return SimpleNamespace(root=root, home=root / "claude_home", ghome=root / "gelato_home")


@pytest.fixture
def app():
    return create_app(TOKEN, extra_hosts=("testserver",))


@pytest.fixture
def client(app, fx):
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def chat(root: Path, session, **fields) -> None:
    path = root / ".hivemind" / "chat" / f"{session.id}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"term": session.id, "busy": False, "attention": None, **fields}), encoding="utf-8")


def manager(app, root: Path, slug: str):
    session = install(app, slug, root, quiet_for=100)
    chat(root, session)
    return session


@pytest.fixture
def term(app, ws, slug):
    return manager(app, ws, slug)


def ready(term) -> None:
    term.last_hm_write = 0.0


def url(slug: str, rest: str = "") -> str:
    return f"/api/ws/{slug}/gelato{rest}"


def gelato_dir(root: Path) -> Path:
    return root / ".hivemind" / "gelato"


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


def cancel_draft(root: Path, **over) -> dict:
    data = {"v": 1, "id": CANCEL, "title": "Cancel order 10045", "summary": "Cancel the order.", "skill": "gcw-orders",
            "command": "cancel-order", "tier": "delete", "facility": {"code": "ABC", "name": "Acme Print"},
            "args": {"order-id": "c1d2e3f4"}, "body": None, "before": None, **over}
    write_json(gelato_dir(root) / "drafts" / f"{data['id']}.json", data)
    return data


def update_draft(root: Path, **over) -> dict:
    data = {"v": 1, "id": UPDATE, "title": "Set stock", "summary": "Set it to 5.", "skill": "gcp-inventory",
            "command": "update-inventory-item", "tier": "commit", "facility": {"code": "ABC", "name": "Acme Print"},
            "args": {"inventory-item-id": 123456789012}, "body": {"quantity": 5}, "before": {"quantity": 3}, **over}
    write_json(gelato_dir(root) / "drafts" / f"{data['id']}.json", data)
    return data


def sha_of(client, slug: str, draft_id: str) -> str:
    body = client.get(url(slug, f"/drafts/{draft_id}")).json()
    assert len(body["sha"]) == 64, body
    return body["sha"]


def decision_file(root: Path, draft_id: str) -> Path:
    return gelato_dir(root) / "decisions" / f"{draft_id}.json"


def test_every_route_needs_the_token(app, slug, fx):
    with TestClient(app) as c:
        assert c.get(url(slug)).status_code == 401
        assert c.post(url(slug, "/refresh"), json={"areas": ["orders"]}).status_code == 401


def test_an_unknown_workspace_is_404(client):
    assert client.get(url("nope")).status_code == 404
    assert client.post(url("nope", "/setup")).status_code == 404


def test_off_answers_on_false_and_every_post_is_409(client, slug, ws, term):
    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)
    toolkit.set_enabled(ws, "gelato", False)
    assert client.get(url(slug)).json() == {"v": 1, "on": False}
    posts = [("/refresh", {"areas": ["orders"]}), ("/ask", {"text": "hi"}), ("/session", {"action": "status"}), ("/setup", None),
             (f"/drafts/{CANCEL}/confirm", {"sha": sha}), (f"/drafts/{CANCEL}/discard", None), (f"/drafts/{CANCEL}/resend", None)]
    for path, body in posts:
        r = client.post(url(slug, path), json=body)
        assert r.status_code == 409 and r.json()["detail"] == gs.OFF, path
    assert term.sent == [] and not decision_file(ws, CANCEL).exists()
    assert client.get(url(slug, "/skills")).status_code == 200


def test_get_station_shape(client, slug, ws, term):
    body = client.get(url(slug)).json()
    assert body["v"] == 1 and body["on"] is True and body["terminal"] is True and body["gate"] == ""
    assert body["plugin"] == {"installed": True, "version": "1.12.0", "enabled": "on", "problem": ""}
    assert body["session"] == {"written_at": "", "sessions": [], "error": ""}
    assert [a["id"] for a in body["areas"]] == list(gs.AREAS)
    orders = body["areas"][0]
    assert orders["title"] == "Orders and print jobs" and orders["pending"] is None and orders["facility"] is None
    assert [s["id"] for s in orders["sections"]] == [s[0] for s in gs.AREAS["orders"]]
    assert orders["sections"][0] == {"id": "orders-recent", "title": "Orders recent", "skill": "gcw-orders", "command": "search-orders",
                                     "status": "missing", "count": None, "more": False}
    assert body["drafts"] == [] and body["orphans"] == []
    assert (gelato_dir(ws) / "contract.md").read_text(encoding="utf-8") == gs.CONTRACT
    for sub in gs.SUBDIRS:
        assert (gelato_dir(ws) / sub).is_dir()


def test_get_station_without_a_chat_session_does_not_create_one(client, app, slug, ws):
    assert app.state.chats.get(slug) is None
    body = client.get(url(slug)).json()
    assert body["terminal"] is True and body["gate"] == gs.NO_MANAGER
    assert app.state.chats.get(slug) is None


def test_get_station_while_the_chat_is_refused_reports_no_terminal(client, app, slug, ws, term):
    term.refuse("Remove the key and press Retry.")
    assert client.get(url(slug)).json()["terminal"] is False


def test_get_area_and_bad_area(client, slug, ws, term):
    write_json(gelato_dir(ws) / "results" / "orders.json", {
        "v": 1, "area": "orders", "request_id": "r-0123456789ab", "written_at": "2026-11-23T21:04:05Z",
        "facility": {"code": "ABC", "name": "Acme"},
        "sections": [{"id": "orders-recent", "status": "ok", "count": 1, "more": True, "columns": ["Order"], "rows": [["10045"]],
                      "note": "<b>x</b>"}]})
    body = client.get(url(slug, "/areas/orders")).json()
    first = body["sections"][0]
    assert first["status"] == "ok" and first["rows"] == [["10045"]] and first["columns"] == ["Order"] and first["count"] == 1
    assert first["note"] == "<b>x</b>" and first["truncated"] is False and first["more"] is True
    assert body["sections"][1]["status"] == "missing" and body["sections"][1]["rows"] == []
    assert body["facility"] == {"code": "ABC", "name": "Acme"} and body["request_id"] == "r-0123456789ab"
    assert client.get(url(slug, "/areas/nope")).status_code == 422


def test_get_draft_shapes_and_errors(client, slug, ws, term):
    update_draft(ws)
    body = client.get(url(slug, f"/drafts/{UPDATE}")).json()
    assert body["row"]["state"] == "pending" and body["row"]["ours"] is False and body["row"]["sent"] is False
    assert body["args"] == {"inventory-item-id": 123456789012} and body["body"] == {"quantity": 5} and body["before"] == {"quantity": 3}
    assert body["summary"] == "Set it to 5." and body["decision"] is None and body["outcome"] is None
    assert client.get(url(slug, "/drafts/BAD")).status_code == 422
    assert client.get(url(slug, "/drafts/no-such-draft")).status_code == 404


def test_refresh_types_once_sets_pending_and_refuses_a_second(client, slug, ws, term):
    r = client.post(url(slug, "/refresh"), json={"areas": ["orders"]})
    assert r.status_code == 200, r.text
    assert len(term.sent) == 1
    typed = term.sent[0]
    assert typed.startswith("Hivemind Gelato station, request r-") and "Refresh the station dashboards for: Orders and print jobs." in typed
    pending = r.json()["areas"][0]["pending"]
    assert pending["request_id"] in typed and abs(pending["sent_at"] - time.time()) < 5
    ready(term)
    again = client.post(url(slug, "/refresh"), json={"areas": ["orders"]})
    assert again.status_code == 409 and again.json()["detail"] == "Orders and print jobs is already refreshing."
    assert len(term.sent) == 1


def test_refresh_sends_only_areas_not_pending(client, slug, ws, term):
    client.post(url(slug, "/refresh"), json={"areas": ["orders"]})
    ready(term)
    r = client.post(url(slug, "/refresh"), json={"areas": ["orders", "setup"]})
    assert r.status_code == 200 and len(term.sent) == 2
    assert "for: Workflows and setup." in term.sent[1] and "Orders and print jobs" not in term.sent[1]
    areas = {a["id"]: a for a in r.json()["areas"]}
    assert areas["orders"]["pending"]["request_id"] != areas["setup"]["pending"]["request_id"]


def test_refresh_body_is_strict(client, slug, term):
    for body in ({"areas": []}, {"areas": ["orders", "orders"]}, {"areas": ["nope"]}, {"areas": ["orders"], "x": 1},
                 {"areas": ["orders", "setup", "inventory", "quotes", "orders"]}, {}):
        assert client.post(url(slug, "/refresh"), json=body).status_code == 422, body
    assert term.sent == []


def test_a_result_clears_pending(client, slug, ws, term):
    rid = client.post(url(slug, "/refresh"), json={"areas": ["orders"]}).json()["areas"][0]["pending"]["request_id"]
    write_json(gelato_dir(ws) / "results" / "orders.json", {"v": 1, "area": "orders", "request_id": rid, "sections": []})
    assert client.get(url(slug)).json()["areas"][0]["pending"] is None
    ready(term)
    assert client.post(url(slug, "/refresh"), json={"areas": ["orders"]}).status_code == 200


def test_an_old_pending_entry_stays_and_allows_a_new_refresh(client, app, slug, ws, term):
    client.post(url(slug, "/refresh"), json={"areas": ["orders"]})
    entry = app.state.gelato_pending[slug]["orders"]
    entry["sent_at"] = time.time() - gs.PENDING_S - 1
    shown = client.get(url(slug)).json()["areas"][0]["pending"]
    assert shown == entry
    ready(term)
    assert client.post(url(slug, "/refresh"), json={"areas": ["orders"]}).status_code == 200 and len(term.sent) == 2


def test_refresh_uses_the_one_live_facility(client, slug, ws, term):
    soon = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3600))
    write_json(gelato_dir(ws) / "session.json", {"v": 1, "sessions": [
        {"tier": "read-only", "facility": {"code": "ABC", "name": "Acme"}, "expires_at": soon, "purpose": "x", "delete_command": ""}]})
    client.post(url(slug, "/refresh"), json={"areas": ["quotes"]})
    assert "Use facility ABC." in term.sent[0]


def close_off(client, app, slug, ws, term, monkeypatch):
    toolkit.set_enabled(ws, "gelato", False)


def close_manager(client, app, slug, ws, term, monkeypatch):
    term.closed = True


def close_started(client, app, slug, ws, term, monkeypatch):
    chat(ws, term, term="bbbbbbbbbbbb")


def close_busy(client, app, slug, ws, term, monkeypatch):
    chat(ws, term, busy=True)


def close_attention(client, app, slug, ws, term, monkeypatch):
    chat(ws, term, attention={"kind": "permission"})


def close_approval(client, app, slug, ws, term, monkeypatch):
    monkeypatch.setattr(approvals, "pending", lambda hm: [{"id": "x"}])


def close_paused(client, app, slug, ws, term, monkeypatch):
    (ws / ".hivemind" / "state.json").write_text('{"paused": true}', encoding="utf-8")


def close_autopilot(client, app, slug, ws, term, monkeypatch):
    autopilot.save(ws, {**autopilot.load(ws), "on": True})


def close_typed(client, app, slug, ws, term, monkeypatch):
    term.last_hm_write = time.monotonic() - 1


def close_quiet(client, app, slug, ws, term, monkeypatch):
    term.last_output = time.monotonic()


GATES = [
    (close_off, gs.OFF), (close_manager, gs.NO_MANAGER), (close_started, gs.NOT_STARTED), (close_busy, gs.BUSY),
    (close_attention, gs.ATTENTION), (close_approval, gs.APPROVAL), (close_paused, gs.PAUSED), (close_autopilot, gs.AUTOPILOT),
    (close_typed, gs.HM_TYPED), (close_quiet, gs.NOT_QUIET),
]


@pytest.mark.parametrize("close, reason", GATES)
def test_each_gate_reason_refuses_confirm_and_writes_nothing(client, app, slug, ws, term, monkeypatch, close, reason):
    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)
    close(client, app, slug, ws, term, monkeypatch)
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    assert r.status_code == 409 and r.json()["detail"] == reason
    assert term.sent == [] and not decision_file(ws, CANCEL).exists()


@pytest.mark.parametrize("close, reason", GATES)
@pytest.mark.parametrize("path, body", [("/refresh", {"areas": ["orders"]}), ("/ask", {"text": "hi"}),
                                        ("/session", {"action": "status"}), ("/setup", None)])
def test_each_gate_reason_refuses_every_typing_route(client, app, slug, ws, term, monkeypatch, close, reason, path, body):
    close(client, app, slug, ws, term, monkeypatch)
    r = client.post(url(slug, path), json=body)
    assert r.status_code == 409 and r.json()["detail"] == reason
    assert term.sent == [] and term.raw == []


def flip_gate(monkeypatch, at: int) -> list[int]:
    real = gelato_api._gate_inputs
    calls = [0]

    def inputs(root, term):
        calls[0] += 1
        found = real(root, term)
        return {**found, "chat": {**found["chat"], "busy": True}} if calls[0] >= at else found

    monkeypatch.setattr(gelato_api, "_gate_inputs", inputs)
    return calls


def test_a_gate_closing_before_the_decision_writes_nothing(client, slug, ws, term, monkeypatch):
    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)
    flip_gate(monkeypatch, 2)
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    assert r.status_code == 409 and r.json()["detail"] == gs.BUSY
    assert term.sent == [] and not decision_file(ws, CANCEL).exists()


def test_a_gate_closing_at_the_submit_keeps_the_decision_and_allows_resend(client, slug, ws, term, monkeypatch):
    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)
    real = gelato_api._gate_inputs
    flip_gate(monkeypatch, 3)
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    assert r.status_code == 409 and r.json()["detail"] == gs.BUSY + SAVED
    assert term.sent == [] and term.last_hm_write == 0.0 and decision_file(ws, CANCEL).exists()
    monkeypatch.setattr(gelato_api, "_gate_inputs", real)
    row = client.get(url(slug, f"/drafts/{CANCEL}")).json()["row"]
    assert row["state"] == "confirmed" and row["ours"] is True and row["sent"] is False
    r = client.post(url(slug, f"/drafts/{CANCEL}/resend"))
    assert r.status_code == 200, r.text
    assert len(term.sent) == 1 and f"I confirmed draft {CANCEL} in Hivemind." in term.sent[0]
    assert r.json()["row"]["sent"] is True


def test_confirm_writes_the_decision_and_types_the_run_prompt_once(client, slug, ws, term):
    update_draft(ws)
    sha = sha_of(client, slug, UPDATE)
    r = client.post(url(slug, f"/drafts/{UPDATE}/confirm"), json={"sha": sha})
    assert r.status_code == 200, r.text
    record = json.loads(decision_file(ws, UPDATE).read_text(encoding="utf-8"))
    body_path = gelato_dir(ws) / "decisions" / f"{UPDATE}.body.json"
    assert record["decision"] == "confirm" and record["sha"] == sha
    assert record["body_sha"] == hashlib.sha256(body_path.read_bytes()).hexdigest()
    assert len(term.sent) == 1
    typed = term.sent[0]
    rid = typed.split("request ", 1)[1].split(".", 1)[0]
    decision, _ = gs.read_decision(ws, UPDATE)
    root = resolve(slug)
    assert typed == gs.run_prompt(rid, decision, root)
    assert "--inventory-item-id 123456789012" in typed and f'--body-file "{root.as_posix()}/.hivemind/gelato/decisions/{UPDATE}.body.json"' in typed
    assert "Set stock" not in typed and "Set it to 5" not in typed
    body = r.json()
    assert body["row"]["state"] == "confirmed" and body["row"]["ours"] is True and body["row"]["sent"] is True
    assert body["decision"]["decision"] == "confirm" and body["decision"]["sha"] == sha
    assert body["args"] == {"inventory-item-id": 123456789012} and body["body"] == {"quantity": 5}


def test_confirm_with_a_wrong_sha_is_refused(client, slug, ws, term):
    cancel_draft(ws)
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": "0" * 64})
    assert r.status_code == 409 and r.json()["detail"] == CHANGED
    assert term.sent == [] and not decision_file(ws, CANCEL).exists()
    for bad in ({"sha": "x"}, {"sha": "A" * 64}, {}, {"sha": "0" * 64, "more": 1}):
        assert client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json=bad).status_code == 422


def test_confirm_of_an_invalid_draft_is_refused(client, slug, ws, term):
    cancel_draft(ws, args={"order-id": "-x"})
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": "0" * 64})
    assert r.status_code == 409 and r.json()["detail"].startswith(gs.CANT_CONFIRM)
    assert term.sent == [] and not decision_file(ws, CANCEL).exists()


def test_confirm_of_a_missing_draft_is_404(client, slug, ws, term):
    assert client.post(url(slug, "/drafts/no-such-draft/confirm"), json={"sha": "0" * 64}).status_code == 404
    assert client.post(url(slug, "/drafts/BAD/confirm"), json={"sha": "0" * 64}).status_code == 422


def test_a_second_confirm_is_already_decided_with_one_typed_prompt(client, slug, ws, term):
    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)
    assert client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha}).status_code == 200
    ready(term)
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    assert r.status_code == 409 and r.json()["detail"] == "Already decided."
    assert len(term.sent) == 1


def test_a_decision_written_by_another_process_wins(client, slug, ws, term, monkeypatch):
    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)
    real = gs.write_decision

    def racing(root, draft_id, decision, draft, digest):
        real(root, draft_id, decision, draft, digest)
        return real(root, draft_id, decision, draft, digest)

    monkeypatch.setattr(gs, "write_decision", racing)
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    assert r.status_code == 409 and r.json()["detail"] == "Already decided." and term.sent == []


def test_terminal_exit_at_the_submit_keeps_the_decision(client, slug, ws, term):
    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)

    async def gone(text: str, **kw) -> None:
        term.closed = True

    term.send = gone
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    assert r.status_code == 409 and r.json()["detail"] == EXITED
    assert decision_file(ws, CANCEL).exists()


def test_a_refused_chat_at_the_submit_gives_exited_and_keeps_the_decision(client, slug, ws, term):
    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)

    async def refuse(text: str, **kw) -> None:
        raise ChatRefused("Remove the key and press Retry.")

    term.send = refuse
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    assert r.status_code == 409 and r.json()["detail"] == EXITED
    assert decision_file(ws, CANCEL).exists() and term.sent == []


def test_a_chat_error_after_hand_off_gives_exited_and_keeps_the_decision(client, slug, ws, term):
    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)

    async def fail(text: str, **kw) -> None:
        raise ChatError("Too many terminals open (8). Close one first.")

    term.send = fail
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    assert r.status_code == 409 and r.json()["detail"] == EXITED
    assert decision_file(ws, CANCEL).exists() and term.sent == []


def test_a_send_still_running_after_the_wait_counts_as_sent(client, slug, ws, term, monkeypatch):
    import asyncio

    from hivemind.server import gelato_api

    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)
    monkeypatch.setattr(gelato_api, "SEND_WAIT_S", 0.05)

    async def slow(text: str, **kw) -> None:
        await asyncio.sleep(0.5)

    term.send = slow
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    assert r.status_code == 200, r.text


def test_a_workspace_path_with_a_dollar_writes_nothing(client, app, tmp_path, fx):
    root = tmp_path / "pay$ws"
    init_workspace(root, template="software", name="Dollar")
    slug = find_entry(root).slug
    session = manager(app, root, slug)
    cancel_draft(root)
    sha = sha_of(client, slug, CANCEL)
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    assert r.status_code == 409 and r.json()["detail"] == gs.ROOT_UNSAFE
    assert session.sent == [] and not decision_file(root, CANCEL).exists()
    assert client.post(url(slug, "/refresh"), json={"areas": ["orders"]}).status_code == 200


def test_a_body_changed_after_the_decision_types_nothing(client, slug, ws, term, monkeypatch):
    update_draft(ws)
    sha = sha_of(client, slug, UPDATE)
    real = gs.write_decision

    def tamper(root, draft_id, decision, draft, digest):
        done = real(root, draft_id, decision, draft, digest)
        (gelato_dir(root) / "decisions" / f"{draft_id}.body.json").write_bytes(b'{"quantity":500}')
        return done

    monkeypatch.setattr(gs, "write_decision", tamper)
    r = client.post(url(slug, f"/drafts/{UPDATE}/confirm"), json={"sha": sha})
    assert r.status_code == 409 and r.json()["detail"] == BODY_CHANGED
    assert term.sent == [] and term.last_hm_write == 0.0
    r = client.post(url(slug, f"/drafts/{UPDATE}/resend"))
    assert r.status_code == 409 and r.json()["detail"] == BODY_CHANGED and term.sent == []


def test_resend_rules(client, slug, ws, term):
    cancel_draft(ws)
    r = client.post(url(slug, f"/drafts/{CANCEL}/resend"))
    assert r.status_code == 409 and r.json()["detail"] == gelato_api.NOT_OURS
    sha = sha_of(client, slug, CANCEL)
    assert client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha}).status_code == 200
    ready(term)
    r = client.post(url(slug, f"/drafts/{CANCEL}/resend"))
    assert r.status_code == 409 and r.json()["detail"] == gelato_api.TOO_SOON
    assert len(term.sent) == 1


def test_resend_after_a_minute_types_again_and_refuses_with_an_outcome(client, app, slug, ws, term):
    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)
    client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    app.state.gelato_confirmed[slug][CANCEL] = time.time() - 61
    ready(term)
    r = client.post(url(slug, f"/drafts/{CANCEL}/resend"))
    step3 = "3. Run: delete gcw-orders cancel-order --facility ABC --session-id <the session id from step 1> --order-id c1d2e3f4"
    assert r.status_code == 200 and len(term.sent) == 2 and all(step3 in typed.split("\n") for typed in term.sent)
    assert term.sent[0].split("\n", 1)[0] != term.sent[1].split("\n", 1)[0]
    app.state.gelato_confirmed[slug][CANCEL] = time.time() - 61
    ready(term)
    write_json(gelato_dir(ws) / "outcomes" / f"{CANCEL}.json", {"v": 1, "id": CANCEL, "status": "done", "message": "ok"})
    r = client.post(url(slug, f"/drafts/{CANCEL}/resend"))
    assert r.status_code == 409 and r.json()["detail"] == gelato_api.HAS_OUTCOME and len(term.sent) == 2


def test_resend_still_types_after_the_command_ran_once(client, app, slug, ws, term):
    from hivemind.policy import GelatoWrite, Policy

    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)
    client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    cmd = {"tool_name": "Bash", "tool_input": {"command": "python gelato.py delete gcw-orders cancel-order --facility ABC --session-id s1 "
                                                          "--order-id c1d2e3f4"}, "cwd": str(ws)}
    assert Policy(ws).check(cmd) is None
    (gelato_dir(ws) / "decisions" / f"{CANCEL}.used").write_bytes(b"")
    app.state.gelato_confirmed[slug][CANCEL] = time.time() - 61
    ready(term)
    r = client.post(url(slug, f"/drafts/{CANCEL}/resend"))
    assert r.status_code == 200 and len(term.sent) == 2
    assert isinstance(Policy(ws).check(cmd), GelatoWrite)


def test_resend_of_a_no_longer_valid_decision_types_nothing(client, app, slug, ws, term):
    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)
    client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    app.state.gelato_confirmed[slug][CANCEL] = 0.0
    ready(term)
    path = decision_file(ws, CANCEL)
    record = json.loads(path.read_text(encoding="utf-8"))
    record["draft"]["args"] = {"order-id": "-x"}
    record["sha"] = gs.draft_sha(record["draft"])
    path.write_text(json.dumps(record), encoding="utf-8")
    r = client.post(url(slug, f"/drafts/{CANCEL}/resend"))
    assert r.status_code == 409 and r.json()["detail"] == gs.DECISION_INVALID and len(term.sent) == 1


def test_resend_refuses_a_decision_swapped_after_the_confirm(client, app, slug, ws, term):
    cancel_draft(ws)
    sha = sha_of(client, slug, CANCEL)
    client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    app.state.gelato_confirmed[slug][CANCEL] = 0.0
    ready(term)
    path = decision_file(ws, CANCEL)
    record = json.loads(path.read_text(encoding="utf-8"))
    record["draft"]["args"] = {"order-id": "victim99"}
    record["sha"] = gs.draft_sha(record["draft"])
    path.write_text(json.dumps(record), encoding="utf-8")
    assert gs.read_decision(ws, CANCEL)[0] is not None
    r = client.post(url(slug, f"/drafts/{CANCEL}/resend"))
    assert r.status_code == 409 and r.json()["detail"] == gs.DECISION_INVALID and len(term.sent) == 1


def test_a_planted_decision_cannot_be_resent(client, slug, ws, term):
    data = cancel_draft(ws)
    ops = gelato_skills.catalog(fx_home())["ops"]
    draft, problem = gs.validate_draft(data, CANCEL, ops)
    assert draft is not None, problem
    assert gs.write_decision(ws, CANCEL, "confirm", draft, gs.draft_sha(draft))
    r = client.post(url(slug, f"/drafts/{CANCEL}/resend"))
    assert r.status_code == 409 and r.json()["detail"] == gelato_api.NOT_OURS and term.sent == []
    row = client.get(url(slug, f"/drafts/{CANCEL}")).json()["row"]
    assert row["state"] == "confirmed" and row["ours"] is False and row["sent"] is False


def fx_home() -> Path:
    import os

    return Path(os.environ["CLAUDE_CONFIG_DIR"])


def test_discard(client, slug, ws, term):
    cancel_draft(ws)
    r = client.post(url(slug, f"/drafts/{CANCEL}/discard"))
    assert r.status_code == 200 and r.json()["row"]["state"] == "discarded" and r.json()["decision"]["decision"] == "discard"
    r = client.post(url(slug, f"/drafts/{CANCEL}/discard"))
    assert r.status_code == 409 and r.json()["detail"] == "Already decided."
    r = client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": "0" * 64})
    assert r.status_code == 409 and r.json()["detail"] == "Already decided." and term.sent == []
    assert client.post(url(slug, "/drafts/no-such-draft/discard")).status_code == 404


def test_station_lists_drafts_with_ours_and_sent(client, slug, ws, term):
    cancel_draft(ws)
    update_draft(ws)
    sha = sha_of(client, slug, CANCEL)
    client.post(url(slug, f"/drafts/{CANCEL}/confirm"), json={"sha": sha})
    rows = {r["id"]: r for r in client.get(url(slug)).json()["drafts"]}
    assert rows[CANCEL]["ours"] is True and rows[CANCEL]["sent"] is True and rows[CANCEL]["state"] == "confirmed"
    assert rows[UPDATE]["ours"] is False and rows[UPDATE]["sent"] is False and rows[UPDATE]["state"] == "pending"


def test_ask_types_cleaned_text(client, slug, ws, term):
    r = client.post(url(slug, "/ask"), json={"text": "show \x1b[201~orders\x1b now\r", "area": "orders", "skill": "gcw-orders"})
    assert r.status_code == 200 and r.json()["ok"] is True
    rid = r.json()["request_id"]
    assert gs.REQUEST_ID_RE.fullmatch(rid)
    typed = term.sent[0]
    assert "\x1b" not in typed and "show orders now" in typed and "This is about Orders and print jobs." in typed
    assert "Use the gcw-orders skill." in typed and rid in typed


def test_ask_validation(client, slug, ws, term):
    assert client.post(url(slug, "/ask"), json={"text": "\x1b[201~\x1b\r"}).json()["detail"] == gs.ASK_EMPTY
    for body in ({"text": ""}, {"text": "x" * 4001}, {"text": "hi", "skill": "Bad Skill"}, {"text": "hi", "area": "nope"},
                 {"text": "hi", "extra": 1}, {"text": 5}):
        assert client.post(url(slug, "/ask"), json=body).status_code == 422, body
    r = client.post(url(slug, "/ask"), json={"text": "hi", "skill": "gcw-not-installed"})
    assert r.status_code == 422 and r.json()["detail"] == gelato_api.NO_SKILL
    assert term.sent == []
    r = client.post(url(slug, "/ask"), json={"text": "hi", "skill": "gelato-connect-setup:setup"})
    assert r.status_code == 200


def test_session_sign_in_facility_rules(client, slug, ws, term):
    for facility in ("ABC", "c1d2e3f4-0000-4000-8000-000000000001"):
        ready(term)
        r = client.post(url(slug, "/session"), json={"action": "sign-in", "facility": facility})
        assert r.status_code == 200 and f"read-only for facility {facility} with" in term.sent[-1]
    count = len(term.sent)
    for facility in ("Acme Print", "ABC --access delete", "-x", "a;b", "A" * 65, ""):
        ready(term)
        r = client.post(url(slug, "/session"), json={"action": "sign-in", "facility": facility})
        assert r.status_code == 422, facility
    r = client.post(url(slug, "/session"), json={"action": "status", "facility": "ABC"})
    assert r.status_code == 422
    assert client.post(url(slug, "/session"), json={"action": "nope"}).status_code == 422
    assert len(term.sent) == count
    for action, words in (("status", "Run auth status"), ("sign-out", "Log out of every")):
        ready(term)
        assert client.post(url(slug, "/session"), json={"action": action}).status_code == 200 and words in term.sent[-1]


def test_setup_needs_the_setup_plugin(client, slug, ws, term, fx):
    r = client.post(url(slug, "/setup"))
    assert r.status_code == 200 and "gelato-connect-setup:setup" in term.sent[0]
    path = fx.home / "plugins" / "installed_plugins.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["plugins"].pop("gelato-connect-setup@gelato-connect-skills")
    path.write_text(json.dumps(data), encoding="utf-8")
    ready(term)
    r = client.post(url(slug, "/setup"))
    assert r.status_code == 409 and r.json()["detail"] == gelato_api.NO_SETUP and len(term.sent) == 1


def test_skills_route_uses_the_manager_account_home(client, slug, ws, term):
    body = client.get(url(slug, "/skills")).json()
    assert {p["key"] for p in body["plugins"]} >= {APIS_KEY}
    assert any(s["name"] == "gcw-orders" for s in body["skills"]) and body["catalog"]["operations"] == 6 and body["problem"] == ""


def test_settings_values_never_reach_an_answer(client, slug, ws, term, fx, caplog):
    planted = {"env": {"GELATO_CONNECT_HOME": "PLANT-HOME", "ANTHROPIC_API_KEY": "sk-ant-PLANT-KEY"}, "apiKeyHelper": "PLANT-HELPER",
               "hooks": {"Stop": [{"command": "PLANT-HOOK"}]}, "note": "eyJPLANTPLANT.PLANTPLANTPLANT",
               "enabledPlugins": {APIS_KEY: True, "other@x": "PLANT-STRING"}}
    (ws / ".claude").mkdir(exist_ok=True)
    for path in (fx.home / "settings.json", ws / ".claude" / "settings.json"):
        path.write_text(json.dumps(planted), encoding="utf-8")
    text = client.get(url(slug)).text + client.get(url(slug, "/skills")).text
    assert "PLANT" not in text and "PLANT" not in caplog.text


def test_gelato_session_file_is_never_opened(client, slug, ws, term, fx, monkeypatch):
    import builtins

    seen: list[str] = []
    real_open = builtins.open

    def spy(file, *a, **k):
        seen.append(str(file))
        return real_open(file, *a, **k)

    monkeypatch.setattr(builtins, "open", spy)
    client.get(url(slug))
    client.get(url(slug, "/skills"))
    assert not [p for p in seen if Path(p).name == "session.json" and Path(p).parent == fx.ghome]
    assert not [p for p in seen if ".gelato-connect-apis" in p]


def test_resume_and_station_never_both_type(app, slug, ws, fx):
    with TestClient(app):
        race(app, slug, ws)


def race(app, slug, ws):
    for _ in range(30):
        term = manager(app, ws, slug)
        barrier = threading.Barrier(2)

        def station(barrier=barrier) -> None:
            barrier.wait()
            gelato_api._gate_and_submit(app, slug, ws, "station")

        def resumer(barrier=barrier, term=term) -> None:
            barrier.wait()
            if term.claim(resume.QUIET_S):
                asyncio.run_coroutine_threadsafe(term.send_or_queue("resume"), app.state.loop).result(5)

        threads = [threading.Thread(target=station), threading.Thread(target=resumer)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert len(term.sent) == 1, term.sent
