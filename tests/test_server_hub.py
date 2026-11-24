from __future__ import annotations

import asyncio

from hivemind.paths import global_home
from hivemind.server.hub import Hub, keep, topics_for


def test_new_topics():
    assert topics_for({"C:/w/.hivemind/autopilot.json"}) == {"autopilot"}
    assert topics_for({"C:\\w\\.hivemind\\toolkit.json"}) == {"toolkit"}
    assert topics_for({"C:/w/.hivemind/mcp.json"}) == {"toolkit"}
    assert keep("C:/w/.hivemind/autopilot.json") and keep("C:/w/.hivemind/mcp.json")
    assert topics_for({"C:/w/.hivemind/resume.json"}) == {"resume"}
    assert topics_for({"C:\\w\\.hivemind\\resume.json"}) == {"resume"}
    assert keep("C:/w/.hivemind/resume.json")


def test_chat_state_files_map_to_chat():
    assert topics_for({"C:/w/.hivemind/chat/a1b2c3d4e5f6.json"}) == {"chat"}
    assert topics_for({"C:\\w\\.hivemind\\chat\\a1b2c3d4e5f6.json"}) == {"chat"}
    assert keep("C:/w/.hivemind/chat/a1b2c3d4e5f6.json")


def test_ambient_files_are_ignored():
    for p in ("C:/w/.hivemind/ambient.json", "C:\\w\\.hivemind\\ambient-last.txt", "C:/w/.hivemind/locks/ambient.lock"):
        assert not keep(p), p
    changed = {p for p in ("C:/w/.hivemind/ambient.json", "C:/w/.hivemind/ambient-last.txt") if keep(p)}
    assert topics_for(changed) == set()


def test_review_comment_files_map_to_reviews():
    assert topics_for({"C:/w/.hivemind/reviews/0012-x.json"}) == {"reviews"}
    assert topics_for({"C:\\w\\.hivemind\\reviews\\0012-x.json"}) == {"reviews"}
    assert keep("C:/w/.hivemind/reviews/0012-x.json")
    assert not keep("C:/w/.hivemind/locks/reviews.lock")
    assert not keep("C:/w/.hivemind/reviews/.0012-x.json.abc.tmp")


def test_plan_files_map_to_tasks():
    assert topics_for({"C:/w/.hivemind/plans/0014-x.md"}) == {"tasks"}
    assert topics_for({"C:\\w\\.hivemind\\plans\\0014-x.md"}) == {"tasks"}
    assert keep("C:/w/.hivemind/plans/0014-x.md")
    assert keep("C:\\w\\.hivemind\\plans\\0014-x.md")


def test_gelato_station_files_map_to_gelato():
    assert topics_for({"C:/w/.hivemind/gelato/results/orders.json"}) == {"gelato"}
    assert topics_for({"C:\\w\\.hivemind\\gelato\\drafts\\cancel-order-1.json"}) == {"gelato"}
    assert topics_for({"C:/w/.hivemind/gelato/contract.md"}) == {"gelato"}
    assert "gelato" in topics_for({"C:/w/.hivemind/gelato/session.json"})
    assert keep("C:/w/.hivemind/gelato/results/orders.json")
    assert not keep("C:/w/.hivemind/gelato/results/.orders.json.abc.tmp")
    assert "gelato" not in topics_for({"C:/w/.hivemind/session.json", "C:/w/src/gelato/x.py"})


def test_listeners_get_broadcasts():
    hub = Hub()
    seen: list[tuple] = []

    def listener(slug, topics):
        seen.append((slug, topics))

    def broken(slug, topics):
        raise RuntimeError("boom")

    hub.add_listener(broken)
    hub.add_listener(listener)
    hub.add_listener(listener)
    hub.broadcast("ws", topics_for({"C:/w/.hivemind/autopilot.json"}))
    hub.broadcast("ws", set())
    assert seen == [("ws", {"autopilot"})]
    hub.remove_listener(listener)
    hub.remove_listener(listener)
    hub.broadcast("ws", {"events"})
    assert len(seen) == 1


def test_account_files_map_to_accounts():
    assert topics_for({"C:/h/accounts.json"}) == {"accounts"}
    assert topics_for({"C:\\h\\ui.yaml"}) == {"accounts"}
    for p in ("C:/h/account-usage.json", "C:/h/accounts.lock", "C:/h/update.json"):
        assert topics_for({p} if keep(p) else set()) == set(), p
        assert topics_for({p}) == set(), p


def test_global_watcher_broadcasts_account_and_workspace_changes():
    async def run() -> list:
        hub = Hub()
        seen: list[tuple] = []
        hub.add_listener(lambda slug, topics: seen.append((slug, topics)))
        task = asyncio.create_task(hub._watch_global())
        home = global_home()
        await asyncio.sleep(0.5)

        async def wait_for(count: int) -> None:
            for _ in range(60):
                if len(seen) >= count:
                    return
                await asyncio.sleep(0.1)

        (home / "account-usage.json").write_text("{}", encoding="utf-8")
        (home / "accounts.lock").write_text("", encoding="utf-8")
        await asyncio.sleep(0.6)
        assert seen == []
        (home / "accounts.json").write_text("{}", encoding="utf-8")
        await wait_for(1)
        (home / "workspaces.yaml").write_text("{}", encoding="utf-8")
        await wait_for(2)
        hub._global_stop.set()
        await task
        return seen

    seen = asyncio.run(run())
    assert seen[0] == (None, {"accounts"})
    assert (None, {"workspaces"}) in seen
