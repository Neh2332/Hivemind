from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from claude_agent_sdk import PermissionResultAllow, SystemMessage
from fixtures.fake_sdk import load, prompts

from hivemind import resume, statusline
from hivemind.agent import chatfile, history, session
from hivemind.agent.session import ChatBusy, ChatEnvError, ChatError, ChatListener, ChatManager, ChatRefused, ChatSession
from hivemind.registry import find_entry
from hivemind.server import autopilot_api, terms, terms_api


async def allow(tool, tin, ctx):
    if tool == "AskUserQuestion":
        answers = {q["question"]: q["options"][0]["label"] for q in tin["questions"]}
        return PermissionResultAllow(updated_input={**tin, "answers": answers})
    return PermissionResultAllow()


async def until(cond, timeout: float = 5.0):
    end = time.monotonic() + timeout
    while not cond():
        if time.monotonic() > end:
            raise AssertionError("timed out")
        await asyncio.sleep(0.01)


def drain(listener: ChatListener) -> list[dict]:
    out = []
    while not listener.queue.empty():
        out.append(listener.queue.get_nowait())
    return out


def raw_lines(root, chat_id) -> list[dict]:
    return [json.loads(line) for line in chatfile.items_path(root, chat_id).read_text(encoding="utf-8").splitlines() if line.strip()]


def events_of(root, kind) -> list[dict]:
    path = root / ".hivemind" / "events.jsonl"
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()] if path.exists() else []
    return [e for e in rows if e.get("type") == kind]


@pytest.fixture
def env(ws, fake_sdk, monkeypatch):
    ns = SimpleNamespace(ws=ws, slug=find_entry(ws).slug, fake=fake_sdk, bg=[], provisioned=[], jobs=[], killed=[], alive=set(), at_connect=[])
    monkeypatch.setattr(terms, "free_background_chat", lambda argv, root, config_dir="": ns.bg.append(argv))
    monkeypatch.setattr(terms_api, "_provision", lambda root: ns.provisioned.append(root))
    monkeypatch.setattr(session, "EVENT_WAIT_S", 0)
    monkeypatch.setattr(session, "USAGE_EVERY_S", 0)
    monkeypatch.setattr(session, "STOP_WAIT_S", 0.4)
    monkeypatch.setattr(session, "DROP_WAIT_S", 0.4)
    monkeypatch.setattr(session, "KILL_WAIT_S", 0.2)
    monkeypatch.setattr(session, "_job_assign", lambda pid: ns.jobs.append(pid))
    monkeypatch.setattr(session, "pid_alive", lambda pid: pid in ns.alive)
    monkeypatch.setattr(session.shells, "kill", lambda procs: ns.killed.extend(p["pid"] for p in procs) or [p["pid"] for p in procs])

    def factory(options):
        client = fake_sdk(options)
        real = client.connect
        chat = ns.chat

        async def connect(prompt=None):
            path = chat.record_path()
            ns.at_connect.append(json.loads(path.read_text(encoding="utf-8")) if path.exists() else None)
            await real(prompt)

        client.connect = connect
        return client

    ns.manager = ChatManager(client_factory=factory, can_use_tool=allow)
    ns.chat = ns.manager.get_or_create(ns.slug, ws)
    ns.listener = ChatListener(asyncio.Queue())
    ns.chat.attach(ns.listener)
    return ns


async def test_a_new_chat_starts_lazily_and_runs_a_full_turn(env):
    rows = load("basic")
    env.fake.use("basic")
    chat = env.chat
    assert env.fake.clients == [] and chat.state == "idle" and not chat.connected
    await chat.send(prompts(rows)[0])
    await until(lambda: chat.state == "idle" and chat.items.get(next((i for i in chat.order if i.startswith("turn:")), ""), None))
    assert len(env.fake.clients) == 1 and chat.connected is True
    first = drain(env.listener)[0]
    assert first["type"] == "upsert" and first["item"]["kind"] == "user"
    options = env.fake.options[0]
    assert options.session_id == chat.session_id and not options.resume
    assert options.permission_mode == "auto" and options.include_partial_messages is True
    assert options.setting_sources == ["user", "project", "local"]
    assert options.system_prompt == {"type": "preset", "preset": "claude_code"}
    assert options.max_buffer_size == session.MAX_MESSAGE_BYTES >= 32 * 1024 * 1024
    assert options.env["HIVEMIND_CHAT_ID"] == chat.chat_id and callable(options.stderr)
    assert env.at_connect[0]["session_id"] == chat.session_id and env.at_connect[0]["connected"] is False
    record = json.loads(chat.record_path().read_text(encoding="utf-8"))
    assert record["connected"] is True and record["busy"] is False and record["pid"] == env.fake.clients[0]._transport._process.pid
    assert env.jobs == [record["pid"]]
    usage_file = env.ws / ".hivemind" / "usage" / f"{chat.chat_id}.json"
    await until(lambda: "cost" in (statusline.read(usage_file) or {}))
    usage = statusline.read(usage_file)
    assert usage["term"] == chat.chat_id and usage["model"]["id"] == "claude-sonnet-5-5" and usage["rate_limits"]["five_hour"]["used_percentage"] > 0
    kinds = {i["kind"] for i in chat.items.values()}
    assert {"user", "assistant", "tool", "turn"} <= kinds
    assert not any(i.get("streaming") for i in chat.items.values())


def read_usage(env) -> dict:
    return json.loads((env.ws / ".hivemind" / "usage" / f"{env.chat.chat_id}.json").read_text(encoding="utf-8"))


async def test_the_usage_file_is_the_trimmed_status_line_shape_and_survives_a_stop_and_reconnect(env):
    first = prompts(load("basic"))[0]
    env.fake.use("basic")
    chat = env.chat
    await chat.send(first)
    await until(lambda: chat.state == "idle" and (env.ws / ".hivemind" / "usage" / f"{chat.chat_id}.json").exists() and "cost" in read_usage(env))
    usage = read_usage(env)
    assert usage == statusline.trim(usage, chat.chat_id, usage["received_at"])
    assert {"v", "term", "received_at", "session_id", "version", "model", "context_window", "cost", "rate_limits"} <= usage.keys()
    assert usage["context_window"]["context_window_size"] == 1_000_000 and usage["context_window"]["total_input_tokens"] > 0
    assert usage["cost"]["total_duration_ms"] >= 12168 and usage["cost"]["total_api_duration_ms"] > 0
    assert usage["rate_limits"]["five_hour"]["used_percentage"] == 19 and usage["rate_limits"]["seven_day"]["resets_at"] == 1796695200
    spent = usage["cost"]
    await chat.stop(force=True)
    assert chat.connected is False
    assert read_usage(env)["cost"] == spent and read_usage(env)["model"]["id"] == "claude-sonnet-5-5"
    await chat.send(first)
    await until(lambda: chat.state == "idle" and read_usage(env)["cost"]["total_duration_ms"] >= 2 * spent["total_duration_ms"])
    again = read_usage(env)
    assert len(env.fake.clients) == 2 and again["cost"]["total_cost_usd"] == spent["total_cost_usd"]
    assert again["rate_limits"] == usage["rate_limits"] and again["context_window"]["context_window_size"] == 1_000_000


async def test_a_new_session_for_the_same_chat_id_carries_the_saved_cost_and_durations(env):
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and "cost" in read_usage(env))
    saved = read_usage(env)["cost"]
    reborn = ChatSession(env.manager, env.slug, env.ws, chat={"chat_id": env.chat.chat_id})
    assert reborn.chat_id == env.chat.chat_id and reborn.norm.usage["cost"] == saved
    assert reborn.norm._durations == [saved["total_duration_ms"], saved["total_api_duration_ms"]]


async def test_the_usage_file_is_written_at_most_once_per_interval_and_ends_with_the_last_data(env, monkeypatch):
    monkeypatch.setattr(session, "USAGE_EVERY_S", 0.3)
    times = []
    real = statusline.save
    monkeypatch.setattr(statusline, "save", lambda *a, **k: (times.append(time.monotonic()), real(*a, **k))[1])
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle")
    task = env.chat._usage_task
    await until(lambda: task is not None and task.done() and env.chat._usage_next is None)
    assert len(times) >= 2
    assert all(b - a >= 0.28 for a, b in zip(times, times[1:], strict=False))
    final = read_usage(env)
    assert final["cost"]["total_cost_usd"] > 0 and final["context_window"]["context_window_size"] == 1_000_000 and "rate_limits" in final


async def test_closing_a_chat_flushes_a_usage_update_that_was_waiting_for_its_interval(env, monkeypatch):
    monkeypatch.setattr(session, "USAGE_EVERY_S", 30)
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and env.chat._usage_next is not None)
    await env.chat.close()
    assert env.chat._usage_next is None and read_usage(env)["cost"]["total_cost_usd"] > 0


async def test_account_usage_is_recorded_from_the_chat_usage_file(env):
    from hivemind import accounts
    from hivemind.server import accounts_api

    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and "rate_limits" in read_usage(env))
    await until(lambda: env.chat._usage_next is None and env.chat._usage_task.done())
    env.chat.account = "default"
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(chats=env.manager)))
    await asyncio.to_thread(accounts_api._record_usage, request)
    seen = accounts.usage_map()["default"]
    assert seen["five_hour"]["used_percentage"] == 19 and seen["seven_day"]["resets_at"] == 1796695200 and seen["received_at"] == read_usage(env)["received_at"]


async def test_persistence_saves_finished_items_and_never_streaming_or_running_ones(env):
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))
    lines = raw_lines(env.ws, env.chat.chat_id)
    assert lines
    assert not any(line.get("streaming") for line in lines)
    assert not any((line.get("tool") or {}).get("status") == "running" for line in lines)
    kinds = {line["kind"] for line in lines}
    assert {"user", "assistant", "tool", "turn"} <= kinds
    items, order = chatfile.load(env.ws, env.chat.chat_id)
    assert order == env.chat.order and items.keys() == env.chat.items.keys()


async def test_turn_events_are_written_when_no_hook_ran(env):
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))
    await until(lambda: events_of(env.ws, "stop"))
    sid8 = env.chat.session_id[:8]
    assert [e["session"] for e in events_of(env.ws, "prompt")] == [sid8]
    stop, idle = autopilot_api.read_turns(env.ws)
    assert idle is True and stop["session"] == sid8 and stop["agent"] == "manager"
    assert stop["tail"] and events_of(env.ws, "prompt")[0]["detail"].startswith("Spike test")


async def test_working_now_lists_the_manager_while_a_chat_turn_runs_and_idle_after_a_stop(env):
    from hivemind.mcpserver import working_lines
    from hivemind.state import WorkspaceState

    def listing() -> str:
        st = WorkspaceState(env.ws)
        st.reload()
        return working_lines(st)

    assert listing() == "Working now: nobody."
    env.fake.use("interrupt")
    await env.chat.send(prompts(load("interrupt"))[0])
    await until(lambda: any((i.get("tool") or {}).get("status") == "running" for i in env.chat.items.values()) and events_of(env.ws, "prompt"))
    assert listing().splitlines()[1].startswith("- Manager working")
    await env.chat.stop()
    await until(lambda: events_of(env.ws, "stop"))
    assert listing().splitlines()[1].startswith("- Manager idle")


async def test_a_hook_event_already_present_is_not_duplicated(env):
    env.chat.session_id = "11111111-2222-3333-4444-555555555555"
    path = env.ws / ".hivemind" / "events.jsonl"
    future = "2999-01-01T00:00:00Z"
    with open(path, "a", encoding="utf-8") as fh:
        for kind in ("prompt", "stop"):
            fh.write(json.dumps({"ts": future, "type": kind, "agent": "manager", "session": "11111111"}) + "\n")
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))
    await asyncio.sleep(0.1)
    assert len(events_of(env.ws, "prompt")) == 1 and len(events_of(env.ws, "stop")) == 1


async def test_a_known_chat_resumes_with_its_session_id(env):
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))
    sid, chat_id = env.chat.session_id, env.chat.chat_id
    await until(lambda: chatfile.index_get(env.ws))
    other = ChatManager(client_factory=env.fake, can_use_tool=allow)
    again = other.get_or_create(env.slug, env.ws)
    assert (again.chat_id, again.session_id, again.known) == (chat_id, sid, True)
    assert again.order == env.chat.order
    env.fake.use("basic")
    await again.send(prompts(load("basic"))[0])
    assert env.fake.options[-1].resume == sid and not env.fake.options[-1].session_id
    assert env.bg[-1][1:] == ["--resume", sid]


async def test_start_while_running_raises_busy_and_queue_drains_at_a_natural_end(env):
    first, second = prompts(load("memory"))
    env.fake.use("memory")
    chat = env.chat
    await chat.send(first)
    assert chat.state == "running"
    with pytest.raises(ChatBusy):
        await chat.send("not now", mode="start")
    await chat.send(second, mode="queue")
    assert [q["text"] for q in chat.queue] == [second]
    await until(lambda: chat.state == "idle" and not chat.queue and sum(i.startswith("turn:") for i in chat.order) == 2)
    assert len(env.fake.clients) == 1 and chat.connected is True
    texts = [i["text"] for i in chat.items.values() if i["kind"] == "user"]
    assert texts == [first, second]


async def test_stop_drops_the_process_keeps_the_queue_and_the_next_send_resumes(env):
    first = prompts(load("interrupt"))[0]
    env.fake.use("interrupt", "basic")
    chat = env.chat
    chat.model, chat.mode = "haiku", "acceptEdits"
    await chat.send(first)
    await until(lambda: any((i.get("tool") or {}).get("status") == "running" for i in chat.items.values()))
    await chat.send("later", mode="queue")
    sid = chat.session_id
    await chat.stop()
    client = env.fake.clients[0]
    assert [c[0] for c in client.calls] == ["connect", "query", "interrupt", "disconnect"]
    assert chat.state == "idle" and chat.connected is False and chat.pid is None
    assert env.killed == []
    assert [q["text"] for q in chat.queue] == ["later"]
    turn = next(i for i in chat.items.values() if i["kind"] == "turn")
    assert turn["meta"]["terminal_reason"] == "aborted_tools"
    assert all((i.get("tool") or {}).get("status") != "running" for i in chat.items.values())
    assert json.loads(chat.record_path().read_text(encoding="utf-8"))["connected"] is False
    await asyncio.sleep(0.05)
    assert len(env.fake.clients) == 1
    await chat.send(prompts(load("basic"))[0])
    options = env.fake.options[1]
    assert options.resume == sid and options.model == "haiku" and options.permission_mode == "acceptEdits"
    assert env.provisioned == [env.ws]


async def test_stop_timeout_marks_running_tools_interrupted(env):
    env.fake.use("interrupt", hang_on_interrupt=True)
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await until(lambda: any((i.get("tool") or {}).get("status") == "running" for i in chat.items.values()))
    await chat.stop()
    assert chat.state == "idle" and not chat.connected
    assert any((i.get("tool") or {}).get("status") == "interrupted" for i in chat.items.values())
    assert any(i["kind"] == "notice" and i["text"] == "Stopped." for i in chat.items.values())
    assert env.fake.clients[0].disconnected


async def test_a_process_that_will_not_die_sets_force_stop_and_force_stop_clears_it(env):
    env.fake.use("interrupt")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await until(lambda: any((i.get("tool") or {}).get("status") == "running" for i in chat.items.values()))
    pid = chat.pid
    env.alive.add(pid)
    await chat.stop()
    assert env.killed == [pid]
    assert chat.force_stop is True and chat.state == "error" and chat.pid == pid
    env.alive.clear()
    await chat.stop(force=True)
    assert chat.force_stop is False and chat.state == "idle" and chat.connected is False and chat.pid is None


async def test_a_crash_withdraws_marks_items_and_the_next_send_reconnects(env):
    env.fake.use("basic", die_after=12)
    chat = env.chat
    await chat.send(prompts(load("basic"))[0])
    await until(lambda: chat.state == "idle" and not chat.connected)
    assert any(i["kind"] == "notice" and i["level"] == "error" and "stopped unexpectedly" in i["text"] for i in chat.items.values())
    assert not any(i.get("streaming") for i in chat.items.values())
    assert not any((i.get("tool") or {}).get("status") == "running" for i in chat.items.values())
    assert env.fake.clients[0].disconnected
    await until(lambda: events_of(env.ws, "stop"))
    env.fake.use("basic")
    await chat.send(prompts(load("basic"))[0])
    assert len(env.fake.clients) == 2 and env.fake.options[1].resume == chat.session_id


async def test_steer_stops_then_resumes_and_sends_the_steer_text_first(env):
    env.fake.use("interrupt", "basic")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await until(lambda: any((i.get("tool") or {}).get("status") == "running" for i in chat.items.values()))
    await chat.send("queued note", mode="queue")
    steer = prompts(load("basic"))[0]
    sid = chat.session_id
    await chat.send(steer, mode="steer")
    first, second = env.fake.clients
    assert [c[0] for c in first.calls] == ["connect", "query", "interrupt", "disconnect"]
    assert env.fake.options[1].resume == sid
    queries = [c[1] for c in second.calls if c[0] == "query"]
    assert queries[0] == steer and all(isinstance(q, str) for q in queries)
    assert all(isinstance(c[1], str) for c in first.calls if c[0] == "query")


async def test_steer_while_idle_is_a_normal_start(env):
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0], mode="steer")
    assert len(env.fake.clients) == 1 and env.fake.clients[0].calls[0] == ("connect",)


async def test_send_or_queue_starts_then_queues(env):
    first, second = prompts(load("memory"))
    env.fake.use("memory")
    chat = env.chat
    await chat.send_or_queue(first)
    await until(lambda: chat.state == "running")
    await chat.send_or_queue(second)
    await until(lambda: chat.state == "idle" and sum(i.startswith("turn:") for i in chat.order) == 2)
    assert [i["text"] for i in chat.items.values() if i["kind"] == "user"] == [first, second]


async def test_send_or_queue_refuses_while_refused(env):
    env.chat.refuse("nope")
    with pytest.raises(ChatRefused):
        await env.chat.send_or_queue("hi")
    with pytest.raises(ChatRefused):
        await env.chat.send("hi")
    assert env.fake.clients == []


async def test_after_a_stop_the_state_is_idle_disconnected_and_after_a_natural_end_idle_connected(env):
    env.fake.use("basic", "interrupt")
    chat = env.chat
    await chat.send(prompts(load("basic"))[0])
    await until(lambda: chat.state == "idle" and any(i.startswith("turn:") for i in chat.order))
    assert chat.public_state()["connected"] is True
    await chat.stop(force=True)
    assert chat.public_state()["state"] == "idle" and chat.public_state()["connected"] is False


async def test_the_api_key_source_in_an_init_frame_stops_the_chat(env):
    rows = load("basic")
    for r in rows:
        if r["dir"] == "out" and r["raw"].get("subtype") == "init":
            r["raw"]["apiKeySource"] = "apiKeyHelper"
    env.fake.scripts = [rows]
    chat = env.chat
    await chat.send(prompts(rows)[0])
    await until(lambda: chat.state == "error" and not chat.connected)
    assert "apiKeyHelper" in chat.refused and env.fake.clients[0].disconnected
    await until(lambda: events_of(env.ws, "stop"))
    with pytest.raises(ChatRefused):
        await chat.send("again")
    with pytest.raises(ChatRefused):
        await chat.send_or_queue("again")
    assert len(env.fake.clients) == 1


async def test_a_bad_environment_is_an_error_not_a_connect(env, monkeypatch):
    monkeypatch.setenv("HIVEMIND_TERM_ID", "abc123abc123")
    with pytest.raises(ChatEnvError):
        await env.chat.send("hello")
    assert env.chat.state == "error" and "HIVEMIND_TERM_ID" in env.chat.error
    assert env.fake.clients == []


async def test_a_failed_connect_sets_error_and_the_next_send_tries_again(env, monkeypatch):
    env.fake.use("basic")
    real = env.manager.client_factory
    boom = {"on": True}

    def factory(options):
        client = real(options)

        async def connect(prompt=None):
            if boom["on"]:
                raise RuntimeError("no process")

        if boom["on"]:
            client.connect = connect
        return client

    env.manager.client_factory = factory
    with pytest.raises(ChatError) as exc:
        await env.chat.send(prompts(load("basic"))[0])
    assert "no process" in str(exc.value) and env.chat.state == "error" and not env.chat.connected
    boom["on"] = False
    await env.chat.send(prompts(load("basic"))[0])
    assert env.chat.state in ("running", "idle") and env.chat.connected


async def test_the_default_tool_callback_is_the_session_request_registry(env):
    other = ChatManager(client_factory=env.fake)
    assert other.can_use_tool is None
    chat = other.get_or_create(env.slug, env.ws)
    assert chat.options().can_use_tool == chat.requests.can_use_tool


async def test_snapshot_and_replay_follow_the_event_buffer(env):
    env.fake.use("basic")
    chat = env.chat
    await chat.send(prompts(load("basic"))[0])
    await until(lambda: chat.state == "idle" and any(i.startswith("turn:") for i in chat.order))
    snap = chat.snapshot()
    assert snap["seq"] == chat.seq and snap["epoch"] == chat.epoch and [i["id"] for i in snap["items"]] == snap["order"]
    assert snap["state"]["state"] == "idle" and snap["state"]["chat_id"] == chat.chat_id
    assert chat.replay(chat.seq) == []
    some = chat.replay(chat.seq - 3)
    assert [e["seq"] for e in some] == [chat.seq - 2, chat.seq - 1, chat.seq]
    assert chat.replay(chat.seq + 1) is None and chat.replay(None) is None
    chat.seq += 600
    assert chat.replay(chat.seq - 501) is None


async def test_a_delta_extends_the_stored_item_and_is_broadcast_once(env):
    chat = env.chat
    chat._put({"id": "assistant:x", "kind": "assistant", "ts": "t", "turn": 1, "text": "Hel", "streaming": True})
    drain(env.listener)
    chat.coalescer.add("assistant:x", "lo ")
    chat.coalescer.add("assistant:x", "there")
    chat.coalescer.flush_all()
    assert chat.items["assistant:x"]["text"] == "Hello there"
    got = drain(env.listener)
    assert [(m["type"], m["id"], m["text"]) for m in got] == [("delta", "assistant:x", "lo there")]
    chat._delta("missing", "x")
    assert drain(env.listener) == []
    assert not any(line["id"] == "assistant:x" for line in (raw_lines(env.ws, chat.chat_id) if chatfile.items_path(env.ws, chat.chat_id).exists() else []))


async def test_listener_overflow_sends_one_overflow_marker(env):
    chat = env.chat
    small = ChatListener(asyncio.Queue(maxsize=2))
    chat.attach(small)
    for i in range(5):
        chat._emit({"type": "state", "state": {"error": str(i)}})
    assert small not in chat.listeners
    assert drain(small) == [session.OVERFLOW]


def session_for(env, name: str) -> ChatSession:
    root = env.ws.parent / name
    root.mkdir(exist_ok=True)
    return env.manager.get_or_create(name, root)


async def test_close_all_closes_every_session_and_removes_the_state_files(env):
    env.fake.use("basic")
    other = session_for(env, "other-ws")
    await env.chat.send(prompts(load("basic"))[0])
    await other.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.connected and other.connected)
    paths = [env.chat.record_path(), other.record_path()]
    await env.manager.close_all()
    assert all(c.disconnected for c in env.fake.clients) and len(env.fake.clients) == 2
    assert env.chat.closed and other.closed and env.manager.sessions == {}
    assert not any(p.exists() for p in paths)


async def test_kill_all_sync_kills_recorded_pids(env):
    env.chat.pid = 4242
    env.manager.kill_all_sync()
    assert env.killed == [4242] and env.chat.pid is None


async def test_the_claim_quiet_window(env):
    assert env.chat.claim(60) is True
    assert env.chat.claim(60) is False


async def test_ensure_started_with_a_billing_finding_refuses_without_connecting(env, monkeypatch):
    monkeypatch.setenv("ANTHROPIC_FOO_KEY", "secret-value-123")
    with pytest.raises(ChatRefused) as exc:
        await env.chat.send("hello")
    text = str(exc.value)
    assert "ANTHROPIC_FOO_KEY" in text and "secret-value-123" not in text
    assert env.chat.state == "error" and env.chat.refused == text
    assert env.provisioned == [] and env.fake.clients == []
    with pytest.raises(ChatRefused):
        await env.manager.retry(env.slug)
    assert env.chat.state == "error" and env.chat.refused
    monkeypatch.delenv("ANTHROPIC_FOO_KEY")
    state = await env.manager.retry(env.slug)
    assert state["state"] == "idle" and state["refused"] is None and env.fake.clients == []
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    assert env.provisioned == [env.ws] and len(env.fake.clients) == 1


async def test_provision_runs_once_across_a_stop_and_again_after_new(env):
    env.fake.use("interrupt", "interrupt", "interrupt")
    chat = env.chat
    for _ in range(2):
        await chat.send(prompts(load("interrupt"))[0])
        await until(lambda: any((i.get("tool") or {}).get("status") == "running" for i in chat.items.values()))
        await chat.stop()
    assert len(env.provisioned) == 1
    old_chat, old_epoch = chat.chat_id, chat.epoch
    state = await env.manager.new(env.slug)
    assert state["chat_id"] != old_chat and chat.epoch != old_epoch and chat.order == [] and chat.session_id == ""
    await chat.send(prompts(load("interrupt"))[0])
    assert len(env.provisioned) == 2
    assert env.fake.options[-1].session_id == chat.session_id and not env.fake.options[-1].resume


async def test_new_tells_listeners_with_a_snapshot_of_the_new_epoch(env):
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))
    drain(env.listener)
    await env.manager.new(env.slug)
    got = drain(env.listener)
    snaps = [m for m in got if m["t"] == "snapshot"]
    assert len(snaps) == 1 and snaps[0]["epoch"] == env.chat.epoch and snaps[0]["items"] == [] and snaps[0]["seq"] == 0


async def test_new_cancels_a_scheduled_continue_and_resume_of_the_same_session_keeps_it(env):
    armed = {**resume.default_state(), "state": "armed", "session_id": "sid-12345678"}
    resume.save(env.ws, armed)
    await env.manager.resume(env.slug, "sid-12345678")
    assert resume.load(env.ws)["state"] == "armed" and env.chat.session_id == "sid-12345678"
    await env.manager.resume(env.slug, "sid-87654321")
    assert resume.load(env.ws)["state"] == "skipped"
    resume.save(env.ws, armed)
    await env.manager.new(env.slug)
    assert resume.load(env.ws)["state"] == "skipped"


async def test_resume_of_another_session_reuses_a_known_chat(env):
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))
    sid, chat_id = env.chat.session_id, env.chat.chat_id
    await until(lambda: chatfile.index_get(env.ws))
    await env.manager.new(env.slug)
    assert env.chat.chat_id != chat_id
    await env.manager.resume(env.slug, sid)
    assert env.chat.chat_id == chat_id and env.chat.session_id == sid and env.chat.known and env.chat.order


async def test_switch_account_drops_the_process_and_reprovisions(env):
    env.fake.use("interrupt", "basic")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await until(lambda: any((i.get("tool") or {}).get("status") == "running" for i in chat.items.values()))
    from hivemind import accounts

    assert await env.manager.switch_account("no-such-slug", accounts.Account("default")) is False
    assert await env.manager.switch_account(env.slug, accounts.Account("default")) is True
    assert chat.state == "idle" and not chat.connected and chat.needs_provision is True
    await chat.send(prompts(load("basic"))[0])
    assert len(env.provisioned) == 2 and env.fake.options[1].resume == chat.session_id


async def test_a_send_during_an_account_switch_connects_with_the_new_account(env, tmp_path, monkeypatch):
    from hivemind import accounts

    alt = tmp_path / "alt-home"
    alt.mkdir()
    acc = accounts.Account("alt", alt)
    monkeypatch.setattr(accounts, "exists", lambda a: True)
    env.fake.use("basic")
    chat = env.chat
    release = asyncio.Event()
    chat._usage_task = asyncio.ensure_future(release.wait())
    switch = asyncio.create_task(env.manager.switch_account(env.slug, acc))
    await asyncio.sleep(0.05)
    sending = asyncio.create_task(chat.send(prompts(load("basic"))[0]))
    await asyncio.sleep(0.05)
    assert env.fake.clients == []
    release.set()
    assert await switch is True
    await sending
    assert chat.account == "alt" and chat.config_dir == str(alt)
    assert len(env.fake.options) == 1 and env.fake.options[0].env["CLAUDE_CONFIG_DIR"] == str(alt)
    await until(lambda: chat.state == "idle")


async def test_no_manager_pty_is_created(env):
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    assert terms.TermManager().manager_for(env.slug) is None


def fake_kernel(open_result=22):
    k = MagicMock()
    k.CreateJobObjectW.return_value = 11
    k.SetInformationJobObject.return_value = 1
    k.OpenProcess.return_value = open_result
    k.AssignProcessToJobObject.return_value = 1
    return k


def test_job_assign_builds_the_job_once_and_assigns_each_pid(monkeypatch):
    k = fake_kernel()
    monkeypatch.setattr(session, "IS_WINDOWS", True)
    monkeypatch.setattr(session, "_job", None)
    monkeypatch.setattr(session, "_kernel32", lambda: k)
    session._job_assign(101)
    session._job_assign(202)
    assert k.CreateJobObjectW.call_count == 1 and k.SetInformationJobObject.call_count == 1
    flags = k.SetInformationJobObject.call_args.args[2]._obj.Basic.LimitFlags
    assert flags == session.JOB_KILL_ON_CLOSE
    assert [c.args[0] for c in k.OpenProcess.call_args_list] == [session.PROCESS_JOB_RIGHTS] * 2
    assert k.AssignProcessToJobObject.call_count == 2 and k.CloseHandle.call_count == 2


def test_job_assign_failure_is_logged_and_not_raised(monkeypatch, tmp_path):
    k = fake_kernel(open_result=0)
    monkeypatch.setattr(session, "IS_WINDOWS", True)
    monkeypatch.setattr(session, "_job", None)
    monkeypatch.setattr(session, "_kernel32", lambda: k)
    session._job_assign(303)
    log = tmp_path / "hmhome" / "hook-errors.log"
    assert "OpenProcess failed for 303" in log.read_text(encoding="utf-8")


def test_job_assign_does_nothing_off_windows(monkeypatch):
    k = fake_kernel()
    monkeypatch.setattr(session, "IS_WINDOWS", False)
    monkeypatch.setattr(session, "_kernel32", lambda: k)
    session._job_assign(1)
    assert k.method_calls == []


def test_startup_sweep_kills_only_claude_images_and_deletes_stale_records(ws, monkeypatch):
    folder = ws / ".hivemind" / "chat"
    folder.mkdir(parents=True, exist_ok=True)
    records = {"aaaaaaaaaaaa": 111, "bbbbbbbbbbbb": 222, "cccccccccccc": 333, "dddddddddddd": None}
    for chat_id, pid in records.items():
        (folder / f"{chat_id}.json").write_text(json.dumps({"term": chat_id, "pid": pid}), encoding="utf-8")
    (folder / "index.json").write_text("{}", encoding="utf-8")
    killed = []
    monkeypatch.setattr(session, "pid_alive", lambda pid: pid in (111, 222))
    monkeypatch.setattr(session, "image_name", lambda pid: {111: "claude.exe", 222: "python.exe"}.get(pid, ""))
    monkeypatch.setattr(session.shells, "kill", lambda procs: killed.extend(p["pid"] for p in procs) or [])
    ChatManager()
    assert killed == [111]
    assert sorted(p.name for p in folder.glob("*.json")) == ["dddddddddddd.json", "index.json"]



@pytest.mark.parametrize("name", [
    "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD", "CLAUDE_CODE_USE_MANTLE", "CLAUDE_CODE_USE_GATEWAY",
])
def test_each_provider_flag_is_a_billing_risk(name, tmp_path, monkeypatch):
    monkeypatch.setenv(name, "1")
    assert session.billing_risks(tmp_path, tmp_path) == [f"{name} in Hivemind's environment"]
    monkeypatch.setenv(name, "0")
    assert session.billing_risks(tmp_path, tmp_path) == []


@pytest.mark.parametrize("name", ["CLAUDE_CODE_USE_POWERSHELL_TOOL", "CLAUDE_CODE_USE_NATIVE_FILE_SEARCH", "CLAUDE_CODE_USE_COWORK_PLUGINS"])
def test_other_use_flags_are_not_providers(name, tmp_path, monkeypatch):
    monkeypatch.setenv(name, "1")
    assert session.billing_risks(tmp_path, tmp_path) == []


def gated(env):
    gate = asyncio.Event()
    real = env.manager.client_factory

    def factory(options):
        client = real(options)
        inner = client.connect

        async def connect(prompt=None):
            await gate.wait()
            await inner(prompt)

        client.connect = connect
        return client

    env.manager.client_factory = factory
    return gate


async def test_stop_during_start_waits_for_the_connect_and_interrupts_the_turn(env):
    env.fake.use("interrupt")
    chat = env.chat
    gate = gated(env)
    send = asyncio.create_task(chat.send(prompts(load("interrupt"))[0]))
    await until(lambda: chat.state == "starting" and env.fake.clients)
    stop = asyncio.create_task(chat.stop())
    await asyncio.sleep(0.05)
    assert not stop.done()
    gate.set()
    await send
    await stop
    assert ("interrupt",) in env.fake.clients[0].calls
    assert chat.state == "idle" and chat.connected is False and env.fake.clients[0].disconnected


@pytest.mark.parametrize("how", ["reset", "close"])
async def test_new_and_close_during_start_leave_no_orphan_process(env, how):
    env.fake.use("interrupt")
    chat = env.chat
    gate = gated(env)
    send = asyncio.create_task(chat.send(prompts(load("interrupt"))[0]))
    await until(lambda: chat.state == "starting" and env.fake.clients)
    end = asyncio.create_task(chat.reset({}) if how == "reset" else chat.close())
    await asyncio.sleep(0.05)
    assert not end.done()
    gate.set()
    await end
    await asyncio.gather(send, return_exceptions=True)
    assert env.fake.clients[0].disconnected and chat.connected is False and chat.pid is None
    if how == "reset":
        assert chat.order == [] and chat.state == "idle"
        env.fake.use("basic")
        await chat.send(prompts(load("basic"))[0])
        assert chat.connected is True


async def test_after_a_failed_kill_a_send_raises_instead_of_hanging_and_retry_keeps_force_stop(env):
    env.fake.use("interrupt")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await until(lambda: any((i.get("tool") or {}).get("status") == "running" for i in chat.items.values()))
    env.alive.add(chat.pid)
    await chat.stop()
    assert chat.force_stop is True
    with pytest.raises(ChatError, match="Force stop"):
        await asyncio.wait_for(chat.send("again", mode="queue"), 1)
    with pytest.raises(ChatError, match="not running"):
        await asyncio.wait_for(chat._cmd("query", "x"), 1)
    state = await env.manager.retry(env.slug)
    assert state["force_stop"] is True and state["state"] == "error" and chat.error
    env.alive.clear()
    await chat.stop(force=True)
    assert chat.force_stop is False and chat.state == "idle" and chat.error == ""


async def test_a_crash_report_before_connected_is_not_ignored(env):
    chat = env.chat
    chat._task = asyncio.ensure_future(asyncio.sleep(10))
    chat._inbox = asyncio.Queue()
    chat.connected = False
    await chat._crashed("early death")
    assert chat._task is None and any(i["kind"] == "notice" and "early death" in i["text"] for i in chat.items.values())


async def test_the_job_is_assigned_while_connect_is_still_running(env):
    env.fake.use("basic")
    chat = env.chat
    gate = asyncio.Event()
    real = env.manager.client_factory

    def factory(options):
        client = real(options)
        inner = client.connect
        process = client._transport._process
        client._transport._process = None

        async def connect(prompt=None):
            await asyncio.sleep(0.05)
            client._transport._process = process
            await gate.wait()
            await inner(prompt)

        client.connect = connect
        return client

    env.manager.client_factory = factory
    send = asyncio.create_task(chat.send(prompts(load("basic"))[0]))
    await until(lambda: env.jobs)
    assert chat.connected is False and chat.pid == env.jobs[0]
    gate.set()
    await send
    await until(lambda: chat.connected)
    assert env.jobs == [chat.pid]


async def test_get_or_create_builds_outside_the_lock_and_keeps_the_first_session(env, monkeypatch):
    manager = env.manager
    root = env.ws.parent / "racy-ws"
    root.mkdir(exist_ok=True)
    real = chatfile.load
    seen = {}

    def load_items(*args, **kw):
        if "locked" not in seen:
            seen["locked"] = manager._lock.locked()
            seen["inner"] = manager.get_or_create("racy", root)
        return real(*args, **kw)

    monkeypatch.setattr(chatfile, "load", load_items)
    outer = manager.get_or_create("racy", root)
    assert seen["locked"] is False
    assert outer is seen["inner"] and manager.sessions["racy"] is outer


async def test_the_index_is_written_off_the_event_loop(env, monkeypatch):
    import threading

    threads = []
    real = chatfile.index_put

    def spy(*args, **kw):
        threads.append(threading.current_thread())
        return real(*args, **kw)

    monkeypatch.setattr(chatfile, "index_put", spy)
    env.fake.use("basic")
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))
    await until(lambda: len(threads) >= 1 and chatfile.index_get(env.ws))
    assert threading.main_thread() not in threads
    assert chatfile.index_get(env.ws)[0]["session_id"] == env.chat.session_id


async def test_close_all_kills_off_the_loop_and_survives_a_kill_timeout(env, monkeypatch):
    import subprocess
    import threading

    env.chat.pid = 4242
    seen = []

    def boom(procs):
        seen.append(threading.current_thread())
        raise subprocess.TimeoutExpired("taskkill", 15)

    monkeypatch.setattr(session.shells, "kill", boom)
    await env.manager.close_all()
    assert seen and seen[0] is not threading.main_thread()


def test_sweep_survives_a_kill_timeout_and_skips_a_reused_pid(ws, monkeypatch):
    import subprocess

    folder = ws / ".hivemind" / "chat"
    folder.mkdir(parents=True, exist_ok=True)
    stamp = "2026-12-02T10:00:00Z"
    written = session._record_time(stamp)
    for chat_id, pid in {"aaaaaaaaaaaa": 111, "bbbbbbbbbbbb": 222}.items():
        (folder / f"{chat_id}.json").write_text(json.dumps({"term": chat_id, "pid": pid, "ts": stamp}), encoding="utf-8")
    killed = []

    def kill(procs):
        killed.extend(p["pid"] for p in procs)
        raise subprocess.TimeoutExpired("taskkill", 15)

    monkeypatch.setattr(session, "pid_alive", lambda pid: True)
    monkeypatch.setattr(session, "image_name", lambda pid: "claude.exe")
    monkeypatch.setattr(session, "process_started", lambda pid: written - 60 if pid == 111 else written + 3600)
    monkeypatch.setattr(session.shells, "kill", kill)
    ChatManager()
    assert killed == [111]
    assert list(folder.glob("*.json")) == []


async def run_fixture(env, name: str) -> None:
    env.fake.use(name)
    await env.chat.send(prompts(load(name))[0])
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))


def record_limit(env):
    return json.loads(env.chat.record_path().read_text(encoding="utf-8"))["limit"]


async def test_a_spend_limit_turn_records_the_limit_sets_billing_and_never_schedules_a_continue(env):
    await run_fixture(env, "ratelimit")
    limit = record_limit(env)
    assert limit["error"] == "rate_limit" and "spend limit" in limit["text"] and resume.classify(limit) is None
    assert env.chat.billing["kind"] == "spend_limit" and env.chat.public_state()["billing"]["kind"] == "spend_limit"
    assert resume.load(env.ws)["state"] != "armed"
    notices = [i for i in env.chat.items.values() if i["kind"] == "notice"]
    assert [n["level"] for n in notices] == ["error"] and notices[0]["text"].startswith("Spend limit reached.")


async def test_the_limit_record_clears_on_a_normal_turn_but_billing_stays_until_dismissed(env):
    env.fake.use("ratelimit", "basic")
    await env.chat.send(prompts(load("ratelimit"))[0])
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))
    assert record_limit(env)
    await env.chat._drop_process()
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and sum(i.startswith("turn:") for i in env.chat.order) == 2)
    await until(lambda: record_limit(env) is None)
    assert env.chat.billing["kind"] == "spend_limit"
    env.chat.dismiss_billing()
    assert env.chat.billing is None and env.chat.public_state()["billing"] is None


async def test_an_extra_usage_notice_never_replaces_a_spend_limit_billing(env):
    await run_fixture(env, "ratelimit")
    env.chat._apply([{"type": "billing", "billing": {"kind": "extra_usage", "text": "x", "ts": "t"}}])
    assert env.chat.billing["kind"] == "spend_limit"
    env.chat.dismiss_billing()
    env.chat._apply([{"type": "billing", "billing": {"kind": "extra_usage", "text": "x", "ts": "t"}}])
    assert env.chat.billing["kind"] == "extra_usage"


async def test_new_clears_billing_and_the_limit(env):
    await run_fixture(env, "ratelimit")
    assert env.chat.billing and env.chat.limit
    await env.manager.new(env.slug)
    assert env.chat.billing is None and env.chat.limit is None


TRANSCRIPT = Path(__file__).parent / "fixtures" / "chat_transcript.jsonl"
SID = "6b1d2a40-1c7e-4f55-9f3e-0a1b2c3d4e5f"


def stored_transcript(tmp_path, name="t.jsonl", mtime=None):
    path = tmp_path / name
    path.write_bytes(TRANSCRIPT.read_bytes())
    if mtime is not None:
        os.utime(path, (mtime, mtime))
    return path


def index_chat(root, path="", chat_id="abc123def456", sid=SID):
    chatfile.index_put(root, chat_id, sid, "t", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z")
    if path:
        (root / ".hivemind" / "session.json").write_text(json.dumps({"session_id": sid, "transcript_path": str(path)}), encoding="utf-8")
    return chat_id


async def test_a_chat_with_only_a_transcript_gets_its_items_and_writes_the_jsonl_once(env, tmp_path):
    path = stored_transcript(tmp_path)
    chat_id = index_chat(env.ws, path)
    manager = ChatManager(client_factory=env.fake, can_use_tool=allow)
    chat = manager.get_or_create(env.slug, env.ws)
    expected = history.load_transcript(path)
    assert chat.chat_id == chat_id and expected and chat.order == [i["id"] for i in expected]
    assert [line["id"] for line in raw_lines(env.ws, chat_id)] == chat.order
    assert chat.norm.turn == max(i["turn"] for i in expected) + 1
    stamp = chatfile.items_path(env.ws, chat_id).stat().st_mtime_ns
    again = ChatManager(client_factory=env.fake, can_use_tool=allow).get_or_create(env.slug, env.ws)
    assert again.order == chat.order and chatfile.items_path(env.ws, chat_id).stat().st_mtime_ns == stamp


async def test_the_transcript_path_falls_back_to_the_account_project_folder(env, tmp_path):
    from hivemind import accounts, transcripts

    folder = transcripts.project_dir_for(env.ws, accounts.active().home)
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / f"{SID}.jsonl"
    target.write_bytes(TRANSCRIPT.read_bytes())
    try:
        index_chat(env.ws)
        chat = ChatManager(client_factory=env.fake, can_use_tool=allow).get_or_create(env.slug, env.ws)
        assert chat.order == [i["id"] for i in history.load_transcript(target)]
    finally:
        target.unlink()


async def test_a_missing_transcript_gives_an_empty_chat_with_one_info_notice(env, tmp_path):
    chat_id = index_chat(env.ws, tmp_path / "gone.jsonl")
    chat = ChatManager(client_factory=env.fake, can_use_tool=allow).get_or_create(env.slug, env.ws)
    assert chat.order == ["notice:history"] and chat.items["notice:history"]["level"] == "info"
    assert len(raw_lines(env.ws, chat_id)) == 1
    again = ChatManager(client_factory=env.fake, can_use_tool=allow).get_or_create(env.slug, env.ws)
    assert again.order == ["notice:history"]


async def test_resume_of_an_unknown_session_fills_the_chat_from_its_transcript(env, tmp_path):
    path = stored_transcript(tmp_path)
    chatfile.index_put(env.ws, "abc123def456", "other-session", "t", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z")
    session_json = env.ws / ".hivemind" / "session.json"
    session_json.write_text(json.dumps({"session_id": SID, "transcript_path": str(path)}), encoding="utf-8")
    drain(env.listener)
    await env.manager.resume(env.slug, SID)
    assert env.chat.session_id == SID and env.chat.order == [i["id"] for i in history.load_transcript(path)]
    snaps = [m for m in drain(env.listener) if m["t"] == "snapshot"]
    assert snaps and snaps[-1]["epoch"] == env.chat.epoch and snaps[-1]["order"] == env.chat.order


async def test_a_send_during_the_rebuild_check_is_busy_and_a_failed_check_restores_the_state(env, monkeypatch):
    env.fake.use("basic", "basic")
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))
    await env.chat._drop_process()
    gate = asyncio.Event()

    async def slow(chat):
        await gate.wait()

    monkeypatch.setattr(env.chat.manager, "rebuild_if_newer", slow)
    first = asyncio.ensure_future(env.chat.send("one"))
    await asyncio.sleep(0)
    assert env.chat.state == "starting"
    with pytest.raises(ChatBusy):
        await env.chat.send("two", mode="start")
    gate.set()
    await first
    await env.chat._drop_process()

    async def broken(chat):
        raise OSError("disk gone")

    monkeypatch.setattr(env.chat.manager, "rebuild_if_newer", broken)
    before = env.chat.state
    with pytest.raises(ChatError, match="disk gone"):
        await env.chat.send("three")
    assert env.chat.state == before and not any(env.chat.items[i].get("text") == "three" for i in env.chat.order)


def shell_transcript(env, tmp_path, name="shell.jsonl"):
    path = stored_transcript(tmp_path, name, mtime=time.time() - 3600)
    record = {"session_id": env.chat.session_id, "transcript_path": str(path)}
    (env.ws / ".hivemind" / "session.json").write_text(json.dumps(record), encoding="utf-8")
    return path


def shell_adds_a_turn(path):
    added = {"type": "user", "uuid": "u-shell", "timestamp": "t", "message": {"role": "user", "content": "added in a shell"}}
    path.write_bytes(path.read_bytes().rstrip(b"\n") + b"\n" + json.dumps(added).encode() + b"\n")
    stamp = time.time() - 30
    os.utime(path, (stamp, stamp))


async def first_turn(env):
    await env.chat.send(prompts(load("basic"))[0])
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))


async def test_a_changed_transcript_rebuilds_the_chat_even_with_a_past_mtime_and_an_unchanged_one_does_not(env, tmp_path):
    env.fake.use("basic", "basic", "basic", "basic")
    await first_turn(env)
    path = shell_transcript(env, tmp_path)
    await env.chat._drop_process()
    assert env.chat.transcript_stat == session._stat_of(path)
    assert chatfile.index_get(env.ws)[0]["transcript_stat"] == env.chat.transcript_stat
    before = list(env.chat.order)
    epoch = env.chat.epoch
    drain(env.listener)
    await env.chat.send("again")
    assert env.chat.epoch == epoch and all(i in env.chat.order for i in before)
    await env.chat._drop_process()
    shell_adds_a_turn(path)
    drain(env.listener)
    await env.chat.send("once more")
    expected = [i["id"] for i in history.load_transcript(path)]
    assert env.chat.epoch != epoch and "user:u-shell" in expected and set(expected) <= set(env.chat.order)
    sent = [i for i in env.chat.order if i.startswith("user:") and env.chat.items[i].get("text") == "once more"]
    assert len(sent) == 1 and env.chat.order.index(sent[0]) >= len(expected)
    snaps = [m for m in drain(env.listener) if m["t"] == "snapshot"]
    assert snaps and snaps[0]["epoch"] == env.chat.epoch and snaps[0]["order"][: len(expected)] == expected
    assert [line["id"] for line in raw_lines(env.ws, env.chat.chat_id)][: len(expected)] == expected
    epoch = env.chat.epoch
    await env.chat._drop_process()
    await env.chat.send("and again")
    assert env.chat.epoch == epoch


async def test_the_recorded_transcript_stat_survives_a_restart(env, tmp_path):
    env.fake.use("basic", "basic")
    await first_turn(env)
    path = shell_transcript(env, tmp_path)
    await env.chat._drop_process()
    stat = env.chat.transcript_stat
    assert stat is not None
    again = ChatManager(client_factory=env.fake, can_use_tool=allow).get_or_create(env.slug, env.ws)
    assert again.transcript_stat == stat
    epoch = again.epoch
    await again.manager.rebuild_if_newer(again)
    assert again.epoch == epoch
    shell_adds_a_turn(path)
    await again.manager.rebuild_if_newer(again)
    assert again.epoch != epoch and "user:u-shell" in again.order and again.transcript_stat == session._stat_of(path)


async def test_a_transcript_with_no_recorded_stat_never_replaces_the_native_items(env, tmp_path):
    env.fake.use("basic", "basic")
    await first_turn(env)
    await env.chat._drop_process()
    assert env.chat.transcript_stat is None
    shell_transcript(env, tmp_path)
    epoch, before = env.chat.epoch, list(env.chat.order)
    await env.chat.send("again")
    assert env.chat.epoch == epoch and all(i in env.chat.order for i in before)


async def test_new_and_resume_load_the_chat_files_off_the_event_loop(env, monkeypatch):
    import threading

    threads = []
    real = chatfile.load

    def spy(*args, **kw):
        threads.append(threading.current_thread())
        return real(*args, **kw)

    monkeypatch.setattr(chatfile, "load", spy)
    manager = ChatManager(client_factory=env.fake, can_use_tool=allow)
    await manager.new(env.slug, env.ws)
    await manager.resume(env.slug, SID)
    assert len(threads) >= 3 and threading.main_thread() not in threads


async def test_stopping_flushes_the_buffered_text_before_the_streaming_items_are_saved(env):
    chat = env.chat
    chat._turn_open = True
    chat._put({"id": "assistant:s", "kind": "assistant", "ts": "t", "turn": 0, "text": "Hel", "streaming": True})
    chat.coalescer.add("assistant:s", "lo there")
    chat._mark_interrupted()
    assert chat.items["assistant:s"]["text"] == "Hello there" and chat.items["assistant:s"]["streaming"] is False
    assert raw_lines(env.ws, chat.chat_id)[-1]["text"] == "Hello there"


async def idle_turn(env, name="basic"):
    await env.chat.send(prompts(load(name))[0])
    await until(lambda: env.chat.state == "idle" and any(i.startswith("turn:") for i in env.chat.order))


async def tool_running(chat):
    await until(lambda: any((i.get("tool") or {}).get("status") == "running" for i in chat.items.values()))


def info_texts(chat) -> list[str]:
    return [i["text"] for i in chat.items.values() if i["kind"] == "notice" and i["level"] == "info"]


BYPASS_NOTICE = "Bypass mode starts with your next message. Claude restarts to enter it."


async def test_model_and_mode_reach_the_live_client_and_survive_a_stop(env):
    env.fake.use("basic", "basic", strict=False)
    chat = env.chat
    await idle_turn(env)
    await chat.set_model("haiku")
    await chat.set_permission_mode("acceptEdits")
    calls = env.fake.clients[0].calls
    assert ("set_model", "haiku") in calls and ("set_permission_mode", "acceptEdits") in calls
    assert chat.connected and chat.model == "haiku" and chat.mode == "acceptEdits"
    state = chat.public_state()
    assert state["model"] == "haiku" and state["mode"] == "acceptEdits"
    await chat.stop(force=True)
    await chat.send(prompts(load("basic"))[0])
    options = env.fake.options[1]
    assert options.model == "haiku" and options.permission_mode == "acceptEdits" and options.resume == chat.session_id


async def test_model_and_mode_are_stored_when_nothing_is_connected(env):
    env.fake.use("basic")
    await env.chat.set_model("opus")
    await env.chat.set_permission_mode("plan")
    assert env.fake.clients == []
    await env.chat.send(prompts(load("basic"))[0])
    assert env.fake.options[0].model == "opus" and env.fake.options[0].permission_mode == "plan"


async def test_a_failing_runtime_model_call_stores_the_model_and_warns(env):
    env.fake.use("basic")
    await idle_turn(env)

    async def broken(model=None):
        raise Exception("no")

    env.fake.clients[0].set_model = broken
    await env.chat.set_model("haiku")
    assert env.chat.model == "haiku" and env.chat.connected
    assert any(i["kind"] == "notice" and i["level"] == "warn" and "haiku" in i["text"] for i in env.chat.items.values())


async def test_bypass_while_idle_makes_no_runtime_call_and_drops_the_process(env):
    env.fake.use("basic", "basic", strict=False)
    chat = env.chat
    await idle_turn(env)
    await chat.set_permission_mode("bypassPermissions")
    first = env.fake.clients[0]
    assert not any(c[0] == "set_permission_mode" for c in first.calls)
    assert first.disconnected and not chat.connected and chat.state == "idle" and chat.mode == "bypassPermissions"
    assert info_texts(chat)[-1] == BYPASS_NOTICE
    await chat.send(prompts(load("basic"))[0])
    assert env.fake.options[1].permission_mode == "bypassPermissions" and env.fake.options[1].resume == chat.session_id


async def test_bypass_while_running_keeps_the_turn_and_restarts_at_its_end_with_the_queue(env):
    first, second = prompts(load("memory"))
    env.fake.use("memory", "memory", strict=False)
    chat = env.chat
    await chat.send(first)
    assert chat.state == "running"
    await chat.set_permission_mode("bypassPermissions")
    assert chat.restart_after_turn is True and chat.connected and not env.fake.clients[0].disconnected
    await chat.send(second, mode="queue")
    await until(lambda: len(env.fake.clients) == 2 and ("query", second) in env.fake.clients[1].calls)
    old, new = env.fake.clients
    assert old.disconnected and not any(c[0] in ("interrupt", "set_permission_mode") for c in old.calls)
    assert any(i["kind"] == "turn" for i in chat.items.values())
    assert env.fake.options[1].permission_mode == "bypassPermissions"
    assert ("query", second) in new.calls
    assert chat.restart_after_turn is False
    assert info_texts(chat).count(BYPASS_NOTICE) == 1


async def test_the_published_state_shows_restart_after_turn_while_a_bypass_restart_waits(env):
    env.fake.use("basic", "basic", strict=False)
    chat = env.chat
    assert chat.public_state()["restart_after_turn"] is False
    await chat.send(prompts(load("basic"))[0])
    await chat.set_permission_mode("bypassPermissions")
    assert chat.public_state()["restart_after_turn"] is True
    assert any(e["type"] == "state" and e["state"].get("restart_after_turn") is True for e in chat.events)
    await until(lambda: chat.state == "idle" and not chat.connected)
    assert chat.public_state()["restart_after_turn"] is False
    assert any(e["type"] == "state" and e["state"].get("restart_after_turn") is False for e in chat.events)


async def test_bypass_while_running_with_an_empty_queue_leaves_the_chat_idle_and_disconnected(env):
    env.fake.use("basic", "basic", strict=False)
    chat = env.chat
    await chat.send(prompts(load("basic"))[0])
    await chat.set_permission_mode("bypassPermissions")
    await until(lambda: chat.state == "idle" and not chat.connected)
    assert env.fake.clients[0].disconnected and len(env.fake.clients) == 1 and chat.restart_after_turn is False
    await chat.send(prompts(load("basic"))[0])
    assert env.fake.options[1].permission_mode == "bypassPermissions"


async def test_a_runtime_mode_failure_takes_the_restart_path_and_names_the_mode(env):
    env.fake.use("basic", "basic", strict=False, reject_modes=("acceptEdits",))
    chat = env.chat
    await idle_turn(env)
    await chat.set_permission_mode("acceptEdits")
    first = env.fake.clients[0]
    assert ("set_permission_mode", "acceptEdits") in first.calls
    assert first.disconnected and not chat.connected and chat.mode == "acceptEdits"
    assert any("acceptEdits" in t for t in info_texts(chat))
    await chat.send(prompts(load("basic"))[0])
    assert env.fake.options[1].permission_mode == "acceptEdits"


async def test_a_runtime_mode_failure_while_running_restarts_at_the_turn_end(env):
    env.fake.use("basic", "basic", strict=False, reject_modes=("plan",))
    chat = env.chat
    await chat.send(prompts(load("basic"))[0])
    await chat.set_permission_mode("plan")
    await until(lambda: chat.state == "idle" and not chat.connected)
    assert env.fake.clients[0].disconnected and chat.mode == "plan" and chat.restart_after_turn is False
    await chat.send(prompts(load("basic"))[0])
    assert env.fake.options[1].permission_mode == "plan"


async def test_a_mode_change_clears_the_grants_and_the_same_mode_is_a_no_op(env):
    from hivemind.agent.requests import grants_dir

    env.fake.use("basic")
    await idle_turn(env)
    folder = grants_dir(env.ws)
    folder.mkdir(parents=True, exist_ok=True)
    grant = folder / f"{env.chat.chat_id}-{'a' * 32}"
    grant.write_bytes(b"")
    await env.chat.set_permission_mode("auto")
    assert grant.exists()
    await env.chat.set_permission_mode("default")
    assert not grant.exists()


async def test_no_info_notice_is_written_when_the_mode_needs_no_restart(env):
    env.fake.use("basic")
    await idle_turn(env)
    await env.chat.set_permission_mode("plan")
    assert info_texts(env.chat) == []


@pytest.mark.parametrize("reported", ["plan", "acceptEdits", "default"])
async def test_a_mode_reported_by_the_stream_is_adopted(env, reported):
    env.chat.set_mode("default" if reported != "default" else "plan")
    env.chat._on_message(SystemMessage(subtype="status", data={"permissionMode": reported}))
    assert env.chat.mode == reported and env.chat.public_state()["mode"] == reported


@pytest.mark.parametrize("reported", ["bypassPermissions", "auto"])
async def test_a_full_control_mode_reported_by_the_stream_is_never_adopted(env, reported):
    env.chat.set_mode("plan")
    env.chat._on_message(SystemMessage(subtype="status", data={"permissionMode": reported}))
    assert env.chat.mode == "plan"


async def test_a_stream_mode_never_replaces_a_full_control_mode(env):
    env.chat.set_mode("bypassPermissions")
    env.chat._on_message(SystemMessage(subtype="status", data={"permissionMode": "default"}))
    assert env.chat.mode == "bypassPermissions"


async def test_the_twenty_first_queued_message_raises_chat_busy(env):
    env.fake.use("interrupt")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await tool_running(chat)
    for n in range(session.SEND_QUEUE_MAX):
        await chat.send(f"q{n}", mode="queue")
    with pytest.raises(ChatBusy, match="Up to 20 messages can wait in the queue."):
        await chat.send("one more", mode="queue")
    assert len(chat.queue) == 20


async def test_steer_sends_its_text_before_the_queue_and_the_queue_drains_afterwards(env):
    env.fake.use("interrupt", "basic")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await tool_running(chat)
    await chat.send("queued note", mode="queue")
    steer = prompts(load("basic"))[0]
    await chat.send(steer, mode="steer")
    second = env.fake.clients[1]
    await until(lambda: [c[1] for c in second.calls if c[0] == "query"] == [steer, "queued note"])
    assert chat.queue == []
    for client in env.fake.clients:
        assert all(isinstance(c[1], str) for c in client.calls if c[0] == "query")


async def test_the_queue_keeps_its_order_with_stable_ids_and_unqueue_removes_one(env):
    env.fake.use("interrupt")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await tool_running(chat)
    for text in ("a", "b", "c"):
        await chat.send(text, mode="queue")
    queued = chat.public_state()["queued"]
    assert [q["text"] for q in queued] == ["a", "b", "c"] and len({q["id"] for q in queued}) == 3
    assert all(q["attachments"] == [] for q in queued)
    await chat.unqueue(queued[1]["id"])
    assert [q["text"] for q in chat.queue] == ["a", "c"]
    with pytest.raises(LookupError):
        await chat.unqueue(queued[1]["id"])
    with pytest.raises(LookupError):
        await chat.unqueue("user:missing", send=True)


async def test_unqueue_with_send_while_a_turn_runs_is_busy_and_keeps_the_message(env):
    env.fake.use("interrupt")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await tool_running(chat)
    await chat.send("later", mode="queue")
    with pytest.raises(ChatBusy):
        await chat.unqueue(chat.queue[0]["id"], send=True)
    assert [q["text"] for q in chat.queue] == ["later"]


async def test_send_now_after_a_stop_starts_a_turn_with_the_queued_message(env):
    basic = prompts(load("basic"))[0]
    env.fake.use("interrupt", "basic")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await tool_running(chat)
    await chat.send(basic, mode="queue")
    entry_id = chat.queue[0]["id"]
    await chat.stop()
    assert chat.queue and not chat.connected
    await asyncio.sleep(0.05)
    assert len(env.fake.clients) == 1
    await chat.unqueue(entry_id, send=True)
    assert chat.queue == [] and len(env.fake.clients) == 2
    assert env.fake.options[1].resume == chat.session_id
    assert chat.items[entry_id]["kind"] == "user" and chat.items[entry_id]["text"] == basic
    assert [c[1] for c in env.fake.clients[1].calls if c[0] == "query"] == [basic]


async def test_unqueue_with_steer_while_running_stops_reconnects_once_and_sends_that_text_first(env):
    basic = prompts(load("basic"))[0]
    env.fake.use("interrupt", "basic")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await tool_running(chat)
    await chat.send(basic, mode="queue")
    await chat.send("after", mode="queue")
    await chat.unqueue(chat.queue[0]["id"], steer=True)
    first, second = env.fake.clients
    assert [c[0] for c in first.calls] == ["connect", "query", "interrupt", "disconnect"]
    assert env.fake.options[1].resume == chat.session_id and len(env.fake.clients) == 2
    queries = [c[1] for c in second.calls if c[0] == "query"]
    assert queries[0] == basic and all(isinstance(q, str) for q in queries)


async def test_unqueue_with_steer_while_idle_starts_a_turn(env):
    basic = prompts(load("basic"))[0]
    env.fake.use("interrupt", "basic")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await tool_running(chat)
    await chat.send(basic, mode="queue")
    await chat.stop()
    await chat.unqueue(chat.queue[0]["id"], steer=True)
    assert chat.queue == [] and len(env.fake.clients) == 2
    assert [c[1] for c in env.fake.clients[1].calls if c[0] == "query"] == [basic]


async def test_the_queue_is_not_drained_after_a_stop_and_a_new_chat_clears_it(env):
    env.fake.use("interrupt")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await tool_running(chat)
    await chat.send("later", mode="queue")
    await chat.stop()
    await asyncio.sleep(0.05)
    assert [q["text"] for q in chat.queue] == ["later"] and len(env.fake.clients) == 1
    await chat.reset({})
    assert chat.queue == [] and chat.public_state()["queued"] == []


async def test_a_natural_turn_end_refreshes_the_index_stat_so_a_restart_keeps_hivemind_only_items(env, tmp_path):
    env.fake.use("basic", "basic", strict=False)
    chat = env.chat
    chat.session_id = SID
    path = stored_transcript(tmp_path, mtime=time.time() - 3600)
    (env.ws / ".hivemind" / "session.json").write_text(json.dumps({"session_id": SID, "transcript_path": str(path)}), encoding="utf-8")
    await first_turn(env)
    await until(lambda: chatfile.index_get(env.ws) and chatfile.index_get(env.ws)[0].get("transcript_stat") == session._stat_of(path))
    chat._notice("info", "only in hivemind")
    kept = [i for i in chat.order if i.startswith("notice:")]
    reborn = ChatManager(client_factory=env.fake, can_use_tool=allow).get_or_create(env.slug, env.ws)
    epoch = reborn.epoch
    assert reborn.transcript_stat == session._stat_of(path)
    await reborn.send("next")
    assert reborn.epoch == epoch and all(i in reborn.order for i in kept)
    await until(lambda: reborn.state == "idle")


async def test_a_second_send_while_the_attachments_are_read_is_queued_and_only_one_query_starts(env, monkeypatch):
    import threading

    folder = env.ws / ".hivemind" / "attachments"
    folder.mkdir(parents=True, exist_ok=True)
    name = "20261203-100000-note.txt"
    (folder / name).write_text("hello", encoding="utf-8")
    release = threading.Event()
    real = session.att.content_for

    def slow(root, text, names):
        release.wait(5)
        return real(root, text, names)

    monkeypatch.setattr(session.att, "content_for", slow)
    env.fake.use("basic", "basic", strict=False)
    chat = env.chat
    first = asyncio.ensure_future(chat.send("with file", [name]))
    await until(lambda: chat.state == "starting")
    await chat.send("second", mode="queue")
    assert [q["text"] for q in chat.queue] == ["second"] and env.fake.clients == []
    release.set()
    await first
    assert len(env.fake.clients) == 1
    assert len([c for c in env.fake.clients[0].calls if c[0] == "query"]) == 1
    await until(lambda: [c[0] for c in env.fake.clients[0].calls].count("query") == 2)


async def test_a_failed_attachment_read_restores_the_state(env, monkeypatch):
    folder = env.ws / ".hivemind" / "attachments"
    folder.mkdir(parents=True, exist_ok=True)
    name = "20261203-100000-note.txt"
    (folder / name).write_text("hello", encoding="utf-8")

    def broken(root, text, names):
        raise session.att.AttachmentError("That attachment is gone.")

    monkeypatch.setattr(session.att, "content_for", broken)
    with pytest.raises(session.att.AttachmentError):
        await env.chat.send("with file", [name])
    assert env.chat.state == "idle" and env.fake.clients == []


async def test_a_message_queued_while_a_failing_attachment_is_read_is_sent_next(env, monkeypatch):
    import threading

    folder = env.ws / ".hivemind" / "attachments"
    folder.mkdir(parents=True, exist_ok=True)
    name = "20261203-100000-note.txt"
    (folder / name).write_text("hello", encoding="utf-8")
    release = threading.Event()

    def broken(root, text, names):
        release.wait(5)
        raise session.att.AttachmentError("That attachment is gone.")

    monkeypatch.setattr(session.att, "content_for", broken)
    env.fake.use("basic", strict=False)
    chat = env.chat
    first = asyncio.ensure_future(chat.send("with file", [name]))
    await until(lambda: chat.state == "starting")
    await chat.send("second", mode="queue")
    release.set()
    with pytest.raises(session.att.AttachmentError):
        await first
    await until(lambda: env.fake.clients and [c[0] for c in env.fake.clients[0].calls].count("query") == 1)
    assert chat.queue == []


async def test_a_forced_stop_keeps_the_usage_and_duration_totals_for_the_next_write(env):
    env.fake.use("basic")
    chat = env.chat
    await first_turn(env)
    await until(lambda: "rate_limits" in chat.norm.usage and chat.norm._durations[0] > 0)
    durations = list(chat.norm._durations)
    cost = dict(chat.norm.usage["cost"])
    chat._turn_open = True
    await chat.stop(force=True)
    assert chat.norm._durations == durations
    chat.norm._usage(model={"id": "claude-next-model"})
    usage = chat.norm.take_usage()
    assert usage["rate_limits"] and usage["cost"] == cost and usage["cost"]["total_duration_ms"] == durations[0]


async def test_reset_writes_the_last_usage_for_the_old_chat_and_nothing_for_the_new_one(env, monkeypatch):
    monkeypatch.setattr(session, "USAGE_EVERY_S", 30)
    env.fake.use("basic")
    chat = env.chat
    await chat.send(prompts(load("basic"))[0])
    await until(lambda: chat.state == "idle" and chat._usage_next is not None)
    old = chat.chat_id
    await chat.reset({})
    assert chat.chat_id != old and chat._usage_next is None
    folder = env.ws / ".hivemind" / "usage"
    assert statusline.read(folder / f"{old}.json")["cost"]["total_cost_usd"] > 0
    assert not (folder / f"{chat.chat_id}.json").exists()


async def test_reset_and_switch_account_refuse_while_the_process_will_not_die(env, monkeypatch):
    from hivemind import accounts

    monkeypatch.setattr(accounts, "exists", lambda a: True)
    env.fake.use("interrupt")
    chat = env.chat
    await chat.send(prompts(load("interrupt"))[0])
    await tool_running(chat)
    env.alive.add(chat.pid)
    await chat.stop()
    assert chat.force_stop is True
    chat_id = chat.chat_id
    with pytest.raises(ChatError, match="Force stop"):
        await chat.reset({})
    assert chat.chat_id == chat_id
    with pytest.raises(ChatError, match="Force stop"):
        await env.manager.switch_account(env.slug, accounts.Account("default"))
    dropped = []
    monkeypatch.setattr("hivemind.server.terms_api.drop_resume", lambda *a: dropped.append(a))
    with pytest.raises(ChatError, match="Force stop"):
        await env.manager.new(env.slug)
    with pytest.raises(ChatError, match="Force stop"):
        await env.manager.resume(env.slug, "0123abcd-0000-0000-0000-000000000000")
    assert dropped == []
    env.alive.clear()
    await chat.stop(force=True)
    assert chat.force_stop is False
