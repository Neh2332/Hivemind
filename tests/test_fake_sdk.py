from __future__ import annotations

import pytest
from claude_agent_sdk import PermissionResultAllow
from claude_agent_sdk._errors import ProcessError
from claude_agent_sdk._internal.message_parser import parse_message
from fixtures.fake_sdk import SKIP_OUT, FakeSdkMismatch, load, prompts


async def allow(tool, tin, ctx):
    if tool == "AskUserQuestion":
        answers = {q["question"]: q["options"][0]["label"] for q in tin["questions"]}
        return PermissionResultAllow(updated_input={**tin, "answers": answers})
    return PermissionResultAllow()


class Opts:
    can_use_tool = staticmethod(allow)


def expected_types(rows):
    out = []
    for r in rows:
        raw = r["raw"] if r["dir"] == "out" else None
        if raw is None or raw.get("type") in SKIP_OUT or raw.get("sdk_host_only"):
            continue
        msg = parse_message(raw)
        if msg is not None:
            out.append(type(msg).__name__)
    return out


async def receive(client, until_result=True, limit=10_000):
    got = []
    async for msg in client.receive_messages():
        got.append(msg)
        if (until_result and type(msg).__name__ == "ResultMessage") or len(got) >= limit:
            break
    return got


async def test_replays_basic_in_order(fake_sdk):
    rows = load("basic")
    client = fake_sdk.use("basic")(Opts())
    await client.connect()
    await client.query(prompts(rows)[0])
    got = await receive(client)
    assert [type(m).__name__ for m in got] == expected_types(rows)
    assert type(got[-1]).__name__ == "ResultMessage"
    assert len(client.answers) == 3
    assert fake_sdk.clients == [client] and fake_sdk.options == [client.options]
    await client.disconnect()
    assert client._transport._process.returncode == 0


async def test_unexpected_prompt_raises(fake_sdk):
    client = fake_sdk.use("basic")(Opts())
    await client.connect()
    await client.query("not the recorded prompt")
    with pytest.raises(FakeSdkMismatch):
        await receive(client)


async def test_die_after_raises_process_error(fake_sdk):
    rows = load("basic")
    client = fake_sdk.use("basic", die_after=3)(Opts())
    await client.connect()
    await client.query(prompts(rows)[0])
    with pytest.raises(ProcessError):
        await receive(client)
    assert client._transport._process.returncode == 1


async def test_exit_on_disconnect_false_keeps_the_process_alive(fake_sdk):
    client = fake_sdk.use("basic", exit_on_disconnect=False)(Opts())
    await client.connect()
    await client.disconnect()
    assert client._transport._process.returncode is None


async def test_disconnect_ends_receive_messages(fake_sdk):
    client = fake_sdk.use("basic")(Opts())
    await client.connect()
    await client.disconnect()
    assert await receive(client, until_result=False) == []


async def test_each_client_gets_its_own_pid_and_options(fake_sdk):
    fake_sdk.use("basic")
    a, b = fake_sdk("first"), fake_sdk("second")
    assert a._transport._process.pid != b._transport._process.pid
    assert fake_sdk.options == ["first", "second"]
