from __future__ import annotations

import copy
import os
import time
from pathlib import Path

import pytest
from claude_agent_sdk._internal.message_parser import parse_message
from fixtures.fake_sdk import SKIP_OUT, load

from hivemind import resume
from hivemind.agent.coalesce import Coalescer
from hivemind.agent.normalize import Normalizer

CHAT = "a1b2c3d4e5f6"


def messages(name: str, edit=None) -> list:
    out = []
    for row in load(name):
        raw = row["raw"] if row["dir"] == "out" else None
        if raw is None or raw.get("type") in SKIP_OUT or raw.get("sdk_host_only"):
            continue
        if edit is not None:
            raw = edit(copy.deepcopy(raw))
        msg = parse_message(raw)
        if msg is not None:
            out.append(msg)
    return out


def kinds(msgs) -> list[str]:
    return [type(m).__name__ for m in msgs]


class Model:
    def __init__(self):
        self.items: dict[str, dict] = {}
        self.order: list[str] = []
        self.state: dict = {}
        self.events: list[dict] = []

    def apply(self, ev: dict) -> None:
        self.events.append(ev)
        if ev["type"] == "upsert":
            item = copy.deepcopy(ev["item"])
            if item["id"] not in self.items:
                self.order.append(item["id"])
            self.items[item["id"]] = item
        elif ev["type"] == "delta":
            self.items[ev["id"]]["text"] += ev["text"]
        elif ev["type"] == "state":
            self.state.update(ev["state"])


def make() -> tuple[Normalizer, Model, Coalescer]:
    model = Model()
    co = Coalescer(lambda i, t: model.apply({"type": "delta", "id": i, "text": t}))
    return Normalizer(CHAT, co), model, co


def replay(msgs) -> Model:
    norm, model, co = make()
    for m in msgs:
        for ev in norm.feed(m):
            model.apply(ev)
    co.flush_all()
    return model


def texts(model: Model) -> dict[str, str]:
    return {i: it["text"] for i, it in model.items.items() if it["kind"] in ("assistant", "reasoning")}


async def test_basic_replay_builds_stable_items():
    msgs = messages("basic")
    first = replay(msgs)
    second = replay(msgs)
    assert first.order == second.order
    assert texts(first) == texts(second)
    assert first.order
    assert [it["kind"] for it in first.items.values()].count("turn") == 1
    assert not any(it.get("streaming") for it in first.items.values())
    tools = [it for it in first.items.values() if it["kind"] == "tool"]
    assert tools and all(it["tool"]["status"] in ("done", "error") for it in tools)
    assert {t["tool"]["name"] for t in tools} >= {"Read", "Edit", "Bash"}
    read = next(t for t in tools if t["tool"]["name"] == "Read")
    assert read["id"] == "toolu_0001" and read["tool"]["detail"].endswith("README.md") and "Demo" in read["tool"]["output"]
    assistants = [it for it in first.items.values() if it["kind"] == "assistant"]
    assert assistants and all(it["text"] and it["id"].startswith("msg_") and it["id"].count(":") == 2 for it in assistants)


async def test_basic_state_has_slash_commands_and_context():
    model = replay(messages("basic"))
    assert "model" not in model.state and "session_id" not in model.state
    assert "docs" in model.state["slash_commands"]
    ctx = model.state["context"]
    assert ctx["output_tokens"] > 0 and ctx["used"] == sum(ctx[k] for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))


async def test_turn_item_carries_meta():
    model = replay(messages("basic"))
    turn = next(it for it in model.items.values() if it["kind"] == "turn")
    assert turn["id"].startswith("turn:")
    assert turn["meta"]["terminal_reason"] == "completed"
    assert turn["meta"]["num_turns"] >= 1 and turn["meta"]["output_tokens"] > 0 and turn["meta"]["cost_usd"] > 0


def text_positions(msgs) -> tuple[int, int]:
    final = next(i for i, m in enumerate(msgs) if kinds([m]) == ["AssistantMessage"] and type(m.content[0]).__name__ == "TextBlock")
    stop = next(i for i in range(final + 1, len(msgs)) if kinds([msgs[i]]) == ["StreamEvent"] and msgs[i].event.get("type") == "content_block_stop")
    return final, stop


async def test_final_before_stop_and_stop_before_final_give_the_same_text():
    msgs = messages("basic")
    final, stop = text_positions(msgs)
    swapped = list(msgs)
    swapped.insert(final, swapped.pop(stop))
    assert swapped != msgs
    a, b = replay(msgs), replay(swapped)
    assert texts(a) == texts(b)
    streamed = msgs[final].content[0].text
    assert streamed in texts(a).values()


async def test_a_flush_at_block_stop_delivers_the_streamed_text_as_deltas():
    msgs = messages("basic")
    final, stop = text_positions(msgs)
    norm, model, co = make()
    for m in msgs[:final]:
        for ev in norm.feed(m):
            model.apply(ev)
    for ev in norm.feed(msgs[stop]):
        model.apply(ev)
    live = [it for it in model.items.values() if it["kind"] == "assistant" and it.get("streaming")]
    assert live
    assert live[-1]["text"] == msgs[final].content[0].text
    for ev in norm.feed(msgs[final]):
        model.apply(ev)
    assert model.items[live[-1]["id"]]["text"] == msgs[final].content[0].text
    assert model.items[live[-1]["id"]]["streaming"] is False


async def test_a_final_that_arrives_first_does_not_double_the_tail():
    msgs = messages("basic")
    final, stop = text_positions(msgs)
    norm, model, co = make()
    for m in msgs[: final + 1]:
        for ev in norm.feed(m):
            model.apply(ev)
    for ev in norm.feed(msgs[stop]):
        model.apply(ev)
    co.flush_all()
    item_id = next(i for i, it in model.items.items() if it["kind"] == "assistant" and it["text"] == msgs[final].content[0].text)
    assert model.items[item_id]["text"].count(msgs[final].content[0].text) == 1


async def test_unknown_message_types_are_skipped():
    norm, model, co = make()

    class Whatever:
        pass

    assert norm.feed(Whatever()) == []
    assert norm.feed("text") == []
    assert norm.feed(None) == []


async def test_a_broken_message_does_not_stop_later_ones():
    class AssistantMessage:
        @property
        def error(self):
            raise RuntimeError("broken frame")

    norm, model, co = make()
    assert norm.feed(AssistantMessage()) == []
    log = Path(os.environ["HIVEMIND_HOME"]) / "hook-errors.log"
    assert "broken frame" in log.read_text(encoding="utf-8")
    for m in messages("basic"):
        for ev in norm.feed(m):
            model.apply(ev)
    assert any(it["kind"] == "turn" for it in model.items.values())


async def test_interrupt_replay_leaves_no_running_tool():
    msgs = messages("interrupt")
    model = replay(msgs)
    assert model.order == replay(msgs).order
    assert not any(it.get("streaming") for it in model.items.values())
    turns = [it for it in model.items.values() if it["kind"] == "turn"]
    assert len(turns) == kinds(msgs).count("ResultMessage")
    assert {t["meta"]["terminal_reason"] for t in turns} == {"aborted_tools"}
    assert not any(it["kind"] == "tool" and it["tool"]["status"] == "running" for it in model.items.values())
    stopped = [it for it in model.items.values() if it["kind"] == "notice"]
    assert len(stopped) == len(turns) and {(n["level"], n["text"]) for n in stopped} == {("info", "Stopped.")}


async def test_tools_still_running_at_an_aborted_result_become_interrupted():
    msgs = [m for m in messages("interrupt") if kinds([m]) != ["UserMessage"]]
    model = replay(msgs)
    tools = [it for it in model.items.values() if it["kind"] == "tool"]
    assert tools and {t["tool"]["status"] for t in tools} == {"interrupted"}


async def test_model_fixture_separates_selected_and_answering_model():
    model = replay(messages("model"))
    assert "model" not in model.state
    assert model.state["answered_model"] == "claude-haiku-5-5"
    assert any(it.get("model") == "claude-haiku-5-5" for it in model.items.values() if it["kind"] == "assistant")


async def test_a_final_without_stream_events_makes_an_item():
    model = replay(messages("slash"))
    finals = [it for it in model.items.values() if it["kind"] == "assistant"]
    assert finals and all(it["text"] and it["streaming"] is False for it in finals)


async def test_limit_error_gives_one_notice_and_no_synthetic_row():
    model = replay(messages("ratelimit"))
    notices = [it for it in model.items.values() if it["kind"] == "notice"]
    assert len(notices) == 1 and notices[0]["level"] == "error" and "spend limit" in notices[0]["text"]
    assert not any(it.get("model") == "<synthetic>" for it in model.items.values())
    assert "answered_model" not in model.state
    assert not any(it["kind"] == "assistant" for it in model.items.values())


async def test_turn_counter_advances_per_result():
    norm, model, co = make()
    for m in messages("basic"):
        for ev in norm.feed(m):
            model.apply(ev)
    assert norm.turn == 1
    assert all(it["turn"] == 0 for it in model.items.values())
    for m in messages("model"):
        for ev in norm.feed(m):
            model.apply(ev)
    assert norm.turn == 1 + kinds(messages("model")).count("ResultMessage")


@pytest.mark.parametrize("name", ["basic", "interrupt", "model", "slash", "plan", "subagent", "ratelimit", "resume", "steer", "hooks"])
async def test_every_fixture_replays_without_errors(name):
    model = replay(messages(name))
    log = Path(os.environ["HIVEMIND_HOME"]) / "hook-errors.log"
    assert not log.exists()
    assert not any(it.get("streaming") for it in model.items.values())


def by_kind(model: Model, kind: str) -> list[dict]:
    return [it for it in model.items.values() if it["kind"] == kind]


def tools_of(model: Model) -> dict[str, dict]:
    return {it["id"]: it for it in by_kind(model, "tool")}


def pytest_banner(raw):
    def fix(v):
        if isinstance(v, str):
            return v.replace("1 failed, 1 passed in 0.19s", "=== 1 failed, 1 passed in 0.19s ===")
        if isinstance(v, list):
            return [fix(x) for x in v]
        if isinstance(v, dict):
            return {k: fix(x) for k, x in v.items()}
        return v

    return fix(raw) if raw.get("type") == "user" else raw


async def test_basic_tools_carry_input_hunks_command_and_the_test_summary():
    model = replay(messages("basic", pytest_banner))
    tools = tools_of(model)
    edit = next(t for t in tools.values() if t["tool"]["name"] == "Edit")["tool"]
    assert edit["status"] == "done" and edit["path"].endswith("notes.txt") and edit["created"] is False
    assert edit["hunks"] and edit["hunks"][0]["lines"] and set(edit["hunks"][0]) == {"old_start", "old_lines", "new_start", "new_lines", "lines"}
    assert isinstance(edit["input"], dict) and edit["input"]["file_path"].endswith("notes.txt")
    bash = next(t for t in tools.values() if t["tool"]["name"] == "Bash")["tool"]
    assert bash["command"] and bash["detail"].startswith(bash["command"][:20])
    assert bash["test"]["framework"] == "pytest" and (bash["test"]["passed"], bash["test"]["failed"]) == (1, 1)
    assert bash["test"]["line"] == "1 passed, 1 failed" and bash["test"]["failures"]
    assert "hunks" not in bash and "path" not in bash
    read = next(t for t in tools.values() if t["tool"]["name"] == "Read")["tool"]
    assert "hunks" not in read and "test" not in read and "command" not in read


async def test_a_tool_result_without_a_structured_patch_gets_no_hunks():
    def plain(raw):
        if raw.get("type") == "user" and isinstance(raw.get("tool_use_result"), dict) and "structuredPatch" in raw["tool_use_result"]:
            raw["tool_use_result"] = "Error: edit failed"
        return raw

    edit = next(t for t in tools_of(replay(messages("basic", plain))).values() if t["tool"]["name"] == "Edit")["tool"]
    assert "hunks" not in edit and "path" not in edit


async def test_tool_input_over_the_cap_is_cut_and_the_item_is_flagged():
    def big(raw):
        msg = raw.get("message") or {}
        for block in msg.get("content") or []:
            if isinstance(block, dict) and block.get("type") == "tool_use" and block.get("name") == "Bash":
                block["input"] = {"command": "echo " + "q" * 30_000}
        return raw

    item = next(t for t in by_kind(replay(messages("basic", big)), "tool") if t["tool"]["name"] == "Bash")
    assert isinstance(item["tool"]["input"], str) and len(item["tool"]["input"]) == 20_000 and item["truncated"] is True


async def test_subagent_tools_are_nested_and_named_from_the_agent_input():
    model = replay(messages("subagent"))
    tools = tools_of(model)
    agent = next(t for t in tools.values() if t["tool"]["name"] == "Agent")
    assert "parent" not in agent and agent["tool"]["detail"].startswith(agent["tool"]["input"]["subagent_type"])
    nested = [t for t in tools.values() if t.get("parent")]
    assert nested and all(t["parent"] == agent["id"] for t in nested) and nested[0]["tool"]["name"] == "Bash"
    assert nested[0]["tool"]["status"] == "done" and nested[0]["tool"]["output"] == "ask-rule-sub"
    assert agent["tool"]["status"] == "done" and agent["tool"]["progress"]


async def test_task_messages_update_the_parent_tool_and_ignore_unknown_ids():
    msgs = messages("subagent")
    norm, model, co = make()
    seen = []
    for m in msgs:
        for ev in norm.feed(m):
            model.apply(ev)
        if type(m).__name__ == "TaskProgressMessage":
            seen.append(model.items[m.tool_use_id]["tool"]["progress"])
    assert seen and seen[0]
    ghost = copy.copy(next(m for m in msgs if type(m).__name__ == "TaskProgressMessage"))
    ghost.tool_use_id = "nope"
    assert Normalizer(CHAT, co).feed(ghost) == []


async def test_compact_boundary_gives_one_info_notice():
    model = replay(messages("slash"))
    notices = [n for n in by_kind(model, "notice") if n["text"] == "Conversation compacted"]
    assert len(notices) == 1 and notices[0]["level"] == "info"


async def test_api_retry_and_mirror_errors_are_notices_and_other_errors_come_from_the_result():
    from claude_agent_sdk.types import MirrorErrorMessage, SystemMessage

    norm, model, co = make()
    for attempt in (2, 3):
        for ev in norm.feed(SystemMessage(subtype="api_retry", data={"attempt": attempt, "max_retries": 10, "error": "overloaded"})):
            model.apply(ev)
    for ev in norm.feed(MirrorErrorMessage(subtype="mirror_error", data={}, key="k", error="disk full")):
        model.apply(ev)
    assert [(n["level"], n["text"]) for n in by_kind(model, "notice")] == [
        ("warn", "Claude is retrying (attempt 3 of 10) after overloaded."),
        ("error", "Claude could not save the session transcript: disk full"),
    ]

    def failed(raw):
        if raw.get("type") == "result":
            raw.update(is_error=True, subtype="error_during_execution", result=None, errors=["tool crashed"], terminal_reason="completed")
        return raw

    model = replay(messages("basic", failed))
    assert [(n["level"], n["text"]) for n in by_kind(model, "notice")] == [("error", "tool crashed")]


def warning(raw):
    if raw.get("type") == "rate_limit_event":
        info = raw["rate_limit_info"]
        info.update(status="allowed_warning", rateLimitType="five_hour")
        info["unifiedWindows"] = {"five_hour": {"utilization": 0.87, "resetsAt": 1796254800, "status": "allowed_warning"}}
    return raw


async def test_an_allowed_warning_notice_takes_percent_and_reset_from_unified_windows():
    model = replay(messages("basic", warning))
    notices = by_kind(model, "notice")
    assert len(notices) == 1 and notices[0]["level"] == "warn"
    assert notices[0]["text"] == f"You've used 87% of your 5-hour limit. It resets at {time.strftime('%H:%M', time.localtime(1796254800))}."


def synthetic_usage_limit(raw):
    text = "You've hit your usage limit · your 5-hour limit resets 5:10pm (America/Toronto)"
    if raw.get("type") == "result":
        raw["result"] = text
    elif raw.get("type") == "assistant" and raw["message"].get("model") == "<synthetic>":
        raw["message"]["content"] = [{"type": "text", "text": text}]
    return raw


def overage(raw):
    if raw.get("type") == "rate_limit_event":
        raw["rate_limit_info"]["isUsingOverage"] = True
        raw["rate_limit_info"]["status"] = "rejected"
    return raw


def side_events(model: Model, kind: str) -> list[dict]:
    return [e for e in model.events if e["type"] == kind]


def feed_all(msgs) -> Model:
    norm, model, co = make()
    for m in msgs:
        for ev in norm.feed(m):
            model.apply(ev)
    co.flush_all()
    return model


async def test_the_real_spend_limit_gives_one_notice_a_billing_state_and_a_limit_classify_ignores():
    model = feed_all(messages("ratelimit"))
    notices = by_kind(model, "notice")
    assert len(notices) == 1 and notices[0]["level"] == "error"
    assert notices[0]["text"].startswith("Spend limit reached. You've hit your org's monthly spend limit")
    assert [e["billing"]["kind"] for e in side_events(model, "billing")] == ["spend_limit"]
    (limit,) = side_events(model, "limit")
    assert limit["limit"]["error"] == "rate_limit" and "spend limit" in limit["limit"]["text"] and limit["limit"]["ts"]
    assert resume.classify(limit["limit"]) is None
    assert not any(it.get("model") == "<synthetic>" or it["kind"] == "assistant" for it in model.items.values())


async def test_a_synthetic_usage_limit_text_gives_a_usage_notice_and_a_classified_limit():
    model = feed_all(messages("ratelimit", synthetic_usage_limit))
    (notice,) = by_kind(model, "notice")
    assert notice["text"].startswith("Usage limit reached. You've hit your usage limit")
    (limit,) = side_events(model, "limit")
    assert resume.classify(limit["limit"]) == "five_hour"
    assert side_events(model, "billing") == []


async def test_a_rejected_event_with_no_text_composes_one_from_the_event():
    def bare(raw):
        if raw.get("type") == "result":
            raw["result"] = ""
        return raw

    msgs = [m for m in messages("ratelimit", bare) if not (type(m).__name__ == "AssistantMessage" and m.error)]
    model = feed_all(msgs)
    (notice,) = by_kind(model, "notice")
    reset = time.strftime("%H:%M", time.localtime(1796249400))
    assert notice["text"] == f"Usage limit reached. You've hit your usage limit (5-hour). Resets at {reset}."
    assert resume.classify(side_events(model, "limit")[0]["limit"]) == "five_hour"


async def test_a_seven_day_rejection_with_no_text_classifies_as_seven_day():
    def weekly(raw):
        if raw.get("type") == "result":
            raw["result"] = ""
        if raw.get("type") == "rate_limit_event":
            raw["rate_limit_info"]["rateLimitType"] = "seven_day"
        return raw

    msgs = [m for m in messages("ratelimit", weekly) if not (type(m).__name__ == "AssistantMessage" and m.error)]
    (limit,) = side_events(feed_all(msgs), "limit")
    assert "(7-day)" in limit["limit"]["text"] and resume.classify(limit["limit"]) == "seven_day"


async def test_the_usage_record_has_model_limits_context_and_session_cost_in_the_bar_format():
    from hivemind import statusline

    norm, model, co = make()
    seen = []
    for m in messages("basic"):
        norm.feed(m)
        u = norm.take_usage()
        if u is not None:
            seen.append(u)
    assert norm.take_usage() is None and len(seen) >= 3
    last = statusline.trim(seen[-1], "abc123def456", 1.0)
    assert last["model"] == {"id": "claude-sonnet-5-5"} and last["version"] == "2.1.334"
    assert last["rate_limits"]["five_hour"]["used_percentage"] == 19 and last["rate_limits"]["seven_day"]["resets_at"] == 1796695200
    ctx = last["context_window"]
    assert ctx["context_window_size"] == 1_000_000 and ctx["total_input_tokens"] > 0
    assert ctx["used_percentage"] == round(ctx["total_input_tokens"] / 1_000_000 * 100, 1)
    assert abs(last["cost"]["total_cost_usd"] - 0.1180824) < 1e-6 and last["cost"]["total_duration_ms"] >= 12168


async def test_the_usage_model_is_the_selected_one_from_init_never_the_routers_answer():
    norm, model, co = make()
    inits = []
    for m in messages("model"):
        norm.feed(m)
        if type(m).__name__ == "SystemMessage" and m.subtype == "init":
            inits.append(m.data["model"])
            assert norm.usage["model"] == {"id": m.data["model"]}
    assert inits[-1] == "claude-opus-5-5" and norm.usage["model"]["id"] == "claude-opus-5-5"
    assert norm.state["answered_model"] == "claude-haiku-5-5"


async def test_seeding_from_a_saved_record_keeps_the_cost_and_adds_the_next_turn_to_its_durations():
    norm, model, co = make()
    norm.seed({"cost": {"total_cost_usd": 1.5, "total_duration_ms": 1000, "total_api_duration_ms": 400}})
    assert norm.usage["cost"]["total_cost_usd"] == 1.5
    for m in messages("basic"):
        norm.feed(m)
    cost = norm.usage["cost"]
    assert abs(cost["total_cost_usd"] - 0.1180824) < 1e-6 and cost["total_duration_ms"] >= 13168 and cost["total_api_duration_ms"] > 400
    norm, model, co = make()
    norm.seed(None)
    norm.seed({"cost": "x"})
    assert norm.usage == {}


async def test_rate_limit_windows_without_a_number_leave_the_usage_record_alone():
    def bare(raw):
        if raw.get("type") == "rate_limit_event":
            raw["rate_limit_info"]["unifiedWindows"] = {"five_hour": {"status": "allowed"}}
        return raw

    norm, model, co = make()
    for m in messages("basic", bare):
        norm.feed(m)
    assert "rate_limits" not in norm.usage


async def test_a_rejected_status_paid_by_extra_usage_is_not_a_failed_turn():
    model = feed_all(messages("basic", overage))
    assert all(e["limit"] is None for e in side_events(model, "limit"))
    assert [n["level"] for n in by_kind(model, "notice")] == ["warn"]
    assert [e["billing"]["kind"] for e in side_events(model, "billing")] == ["extra_usage"]


async def test_extra_usage_warns_once_per_turn_and_a_clean_turn_has_no_billing():
    model = feed_all(messages("basic", overage))
    notices = by_kind(model, "notice")
    assert len(notices) == 1 and notices[0]["level"] == "warn" and "extra usage" in notices[0]["text"]
    assert [e["billing"]["kind"] for e in side_events(model, "billing")] == ["extra_usage"]
    clean = feed_all(messages("basic"))
    assert side_events(clean, "billing") == [] and by_kind(clean, "notice") == []
    assert [e["limit"] for e in side_events(clean, "limit")] == [None]
