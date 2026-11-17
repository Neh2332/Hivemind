from __future__ import annotations

from hivemind.server.hub import Hub, keep, topics_for


def test_new_topics():
    assert topics_for({"C:/w/.hivemind/autopilot.json"}) == {"autopilot"}
    assert topics_for({"C:\\w\\.hivemind\\toolkit.json"}) == {"toolkit"}
    assert topics_for({"C:/w/.hivemind/mcp.json"}) == {"toolkit"}
    assert keep("C:/w/.hivemind/autopilot.json") and keep("C:/w/.hivemind/mcp.json")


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
