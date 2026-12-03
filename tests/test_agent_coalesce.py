from __future__ import annotations

import asyncio

from hivemind.agent.coalesce import Coalescer


class Handle:
    def __init__(self, loop, at, fn):
        self.loop, self.at, self.fn, self.cancelled = loop, at, fn, False

    def cancel(self):
        self.cancelled = True


class FakeLoop:
    def __init__(self):
        self.now = 0.0
        self.timers: list[Handle] = []

    def call_later(self, delay, fn):
        handle = Handle(self, self.now + delay, fn)
        self.timers.append(handle)
        return handle

    def advance(self, seconds):
        self.now += seconds
        for t in sorted(self.timers, key=lambda h: h.at):
            if not t.cancelled and t.at <= self.now:
                t.cancelled = True
                t.fn()

    def pending(self):
        return [t for t in self.timers if not t.cancelled]


def make():
    loop = FakeLoop()
    out: list[tuple[str, str]] = []
    return loop, out, Coalescer(lambda i, t: out.append((i, t)), delay=0.05, loop=loop)


def test_many_deltas_within_the_delay_flush_once():
    loop, out, co = make()
    for ch in "hello":
        co.add("a", ch)
        loop.advance(0.005)
    assert out == []
    loop.advance(0.05)
    assert out == [("a", "hello")]
    assert loop.pending() == []


def test_one_timer_per_batch():
    loop, out, co = make()
    for ch in "abc":
        co.add("a", ch)
    assert len(loop.pending()) == 1


def test_a_new_batch_after_a_flush_starts_a_new_timer():
    loop, out, co = make()
    co.add("a", "x")
    loop.advance(0.06)
    co.add("a", "y")
    assert len(loop.pending()) == 1
    loop.advance(0.06)
    assert out == [("a", "x"), ("a", "y")]


def test_block_stop_flushes_at_once():
    loop, out, co = make()
    co.add("a", "one")
    co.add("a", "two")
    co.flush_item("a")
    assert out == [("a", "onetwo")]
    assert loop.pending() == []
    co.flush_item("a")
    assert out == [("a", "onetwo")]


def test_flush_item_keeps_the_timer_for_other_items():
    loop, out, co = make()
    co.add("a", "1")
    co.add("b", "2")
    co.flush_item("a")
    assert len(loop.pending()) == 1
    loop.advance(0.06)
    assert out == [("a", "1"), ("b", "2")]


def test_flush_all_on_turn_end():
    loop, out, co = make()
    co.add("a", "1")
    co.add("b", "2")
    co.flush_all()
    assert out == [("a", "1"), ("b", "2")]
    assert loop.pending() == []


def test_two_items_keep_arrival_order():
    loop, out, co = make()
    co.add("b", "1")
    co.add("a", "2")
    co.add("b", "3")
    loop.advance(0.06)
    assert out == [("b", "13"), ("a", "2")]


def test_discard_drops_pending_text_and_leaves_no_timer():
    loop, out, co = make()
    co.add("a", "lost")
    co.discard("a")
    assert loop.pending() == []
    loop.advance(1)
    co.flush_all()
    assert out == []


def test_discard_one_item_keeps_the_other():
    loop, out, co = make()
    co.add("a", "lost")
    co.add("b", "kept")
    co.discard("a")
    assert len(loop.pending()) == 1
    loop.advance(0.06)
    assert out == [("b", "kept")]


def test_no_timer_left_after_flush_all():
    loop, out, co = make()
    co.add("a", "1")
    co.flush_all()
    co.flush_all()
    assert loop.pending() == []
    assert out == [("a", "1")]


def test_empty_text_is_ignored():
    loop, out, co = make()
    co.add("a", "")
    assert loop.pending() == []


async def test_default_loop_flushes_after_the_delay():
    out = []
    co = Coalescer(lambda i, t: out.append((i, t)), delay=0.01)
    co.add("a", "x")
    co.add("a", "y")
    await asyncio.sleep(0.1)
    assert out == [("a", "xy")]
