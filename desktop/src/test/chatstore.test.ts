import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { connectChat, reconnectDelay } from "@/chat/socket";
import { usePicked, useRoot } from "@/chat/pick";
import { useChat, useChatText } from "@/chat/store";
import type { ChatEvent, ChatItem } from "@/chat/types";

class FakeSocket {
  static instances: FakeSocket[] = [];
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close() {
    this.onclose?.({ code: 1000 });
  }
  deliver(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

let frames: (() => void)[] = [];
const runFrame = () => {
  const cbs = frames;
  frames = [];
  cbs.forEach((cb) => cb());
};

const assistant = (id: string, text = ""): ChatItem => ({ id, kind: "assistant", text });
const upsert = (seq: number, item: ChatItem): ChatEvent => ({ seq, type: "upsert", item });
const delta = (seq: number, id: string, text: string): ChatEvent => ({ seq, type: "delta", id, text });
const ev = (e: ChatEvent) => ({ t: "event", ...e });
const textOf = (id: string, slug = "demo") => useChatText.getState().text[slug]?.[id];

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.instances = [];
  frames = [];
  setApi(new ApiClient({ port: 1, token: "t" }));
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {
    frames = [];
  });
  useChat.getState().reset("demo");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("chat store", () => {
  it("applies a batch with one structural update and one text update", () => {
    let structural = 0;
    let streamed = 0;
    const offA = useChat.subscribe(() => structural++);
    const offB = useChatText.subscribe(() => streamed++);
    const events: ChatEvent[] = [upsert(1, assistant("a1"))];
    for (let i = 2; i <= 101; i++) events.push(delta(i, "a1", "x"));
    useChat.getState().applyBatch("demo", events);
    offA();
    offB();
    expect(structural).toBe(1);
    expect(streamed).toBe(1);
    expect(textOf("a1")).toBe("x".repeat(100));
    expect(useChat.getState().chats.demo.seq).toBe(101);
  });

  it("keeps the structural slice stable while only text streams", () => {
    useChat.getState().applyBatch("demo", [upsert(1, assistant("a1", "hi"))]);
    const before = useChat.getState().chats.demo;
    useChat.getState().applyBatch("demo", [delta(2, "a1", " there")]);
    const after = useChat.getState().chats.demo;
    expect(after.items).toBe(before.items);
    expect(after.order).toBe(before.order);
    expect(after.state).toBe(before.state);
    expect(textOf("a1")).toBe("hi there");
    expect(after.items.a1.text).toBeUndefined();
  });

  it("drops events at or below the cursor", () => {
    useChat.getState().applyBatch("demo", [upsert(5, assistant("a1", "one"))]);
    useChat.getState().applyBatch("demo", [delta(5, "a1", "dup"), delta(4, "a1", "old"), delta(6, "a1", "!")]);
    expect(textOf("a1")).toBe("one!");
    expect(useChat.getState().chats.demo.seq).toBe(6);
  });

  it("clears stopped when the state turns busy", () => {
    useChat.getState().markStopped("demo");
    expect(useChat.getState().chats.demo.stopped).toBe(true);
    useChat.getState().applyBatch("demo", [{ seq: 1, type: "state", state: { state: "running" } }]);
    expect(useChat.getState().chats.demo.stopped).toBe(false);
  });

  it("tracks pending requests", () => {
    const request: ChatItem = { id: "r1", kind: "request", request: { kind: "approval", state: "pending" } };
    useChat.getState().applyBatch("demo", [upsert(1, request)]);
    expect(useChat.getState().chats.demo.requests).toEqual(["r1"]);
    useChat.getState().applyBatch("demo", [upsert(2, { ...request, request: { kind: "approval", state: "answered" } })]);
    expect(useChat.getState().chats.demo.requests).toEqual([]);
  });

  it("a snapshot replaces items, text and implies synced", () => {
    useChat.getState().applyBatch("demo", [upsert(1, assistant("old", "gone"))]);
    useChat.getState().snapshot("demo", { epoch: "e1", seq: 9, items: [assistant("new", "fresh")], order: ["new"], state: { state: "idle" } });
    const slice = useChat.getState().chats.demo;
    expect(slice.order).toEqual(["new"]);
    expect(slice.items.old).toBeUndefined();
    expect(slice.synced).toBe(true);
    expect(slice.epoch).toBe("e1");
    expect(textOf("old")).toBeUndefined();
    expect(textOf("new")).toBe("fresh");
  });

  it("an epoch change resets the text of that workspace only", () => {
    useChat.getState().snapshot("demo", { epoch: "e1", seq: 1, items: [assistant("a", "text")], order: ["a"], state: {} });
    useChat.getState().snapshot("other", { epoch: "e1", seq: 1, items: [assistant("b", "keep")], order: ["b"], state: {} });
    useChat.getState().snapshot("demo", { epoch: "e2", seq: 1, items: [assistant("c", "next")], order: ["c"], state: {} });
    expect(textOf("a")).toBeUndefined();
    expect(textOf("c")).toBe("next");
    expect(textOf("b", "other")).toBe("keep");
    useChat.getState().reset("other");
  });
});

describe("reconnect delay", () => {
  it("is jittered between half and full and capped at 5 seconds", () => {
    expect(reconnectDelay(0, () => 0)).toBe(125);
    expect(reconnectDelay(0, () => 1)).toBe(250);
    expect(reconnectDelay(2, () => 1)).toBe(1000);
    expect(reconnectDelay(10, () => 1)).toBe(5000);
    expect(reconnectDelay(10, () => 0)).toBe(2500);
  });
});

describe("chat socket", () => {
  const connect = () => {
    const stop = connectChat("demo");
    const sock = FakeSocket.instances[FakeSocket.instances.length - 1];
    sock.onopen?.();
    return { stop, sock };
  };

  it("subscribes without a cursor on first connect and with one after", () => {
    const { stop, sock } = connect();
    expect(JSON.parse(sock.sent[0])).toEqual({ t: "subscribe" });
    sock.deliver({ t: "snapshot", epoch: "e1", seq: 3, items: [], order: [], state: {} });
    sock.onclose?.({ code: 1006 });
    vi.advanceTimersByTime(300);
    const again = FakeSocket.instances[1];
    again.onopen?.();
    expect(JSON.parse(again.sent[0])).toEqual({ t: "subscribe", epoch: "e1", after_seq: 3 });
    stop();
  });

  it("batches live events into one store update per animation frame", () => {
    const { stop, sock } = connect();
    sock.deliver({ t: "snapshot", epoch: "e1", seq: 0, items: [], order: [], state: {} });
    sock.deliver({ t: "synced" });
    let updates = 0;
    const off = useChatText.subscribe(() => updates++);
    sock.deliver(ev(upsert(1, assistant("a1"))));
    for (let i = 2; i <= 101; i++) sock.deliver(ev(delta(i, "a1", "y")));
    expect(updates).toBe(0);
    expect(frames).toHaveLength(1);
    runFrame();
    off();
    expect(updates).toBe(1);
    expect(textOf("a1")).toBe("y".repeat(100));
    stop();
  });

  it("holds replay events until synced, then applies them once", () => {
    const { stop, sock } = connect();
    let structural = 0;
    const off = useChat.subscribe(() => structural++);
    sock.deliver(ev(upsert(1, assistant("a1", "a"))));
    sock.deliver(ev(delta(2, "a1", "b")));
    expect(structural).toBe(0);
    expect(useChat.getState().chats.demo).toBeUndefined();
    sock.deliver({ t: "synced" });
    off();
    expect(structural).toBe(2);
    expect(textOf("a1")).toBe("ab");
    expect(useChat.getState().chats.demo.synced).toBe(true);
    stop();
  });

  it("drops a replayed duplicate sequence number", () => {
    const { stop, sock } = connect();
    sock.deliver({ t: "snapshot", epoch: "e1", seq: 2, items: [assistant("a1", "one")], order: ["a1"], state: {} });
    sock.deliver(ev(delta(2, "a1", "dup")));
    sock.deliver(ev(delta(3, "a1", "!")));
    sock.deliver({ t: "synced" });
    runFrame();
    expect(textOf("a1")).toBe("one!");
    stop();
  });

  it("a snapshot discards held events", () => {
    const { stop, sock } = connect();
    sock.deliver(ev(upsert(1, assistant("stale", "x"))));
    sock.deliver({ t: "snapshot", epoch: "e2", seq: 5, items: [assistant("fresh", "y")], order: ["fresh"], state: {} });
    sock.deliver({ t: "synced" });
    const slice = useChat.getState().chats.demo;
    expect(slice.order).toEqual(["fresh"]);
    expect(slice.seq).toBe(5);
    stop();
  });

  it("backs off and resets the retry count after synced", () => {
    const rand = vi.spyOn(Math, "random").mockReturnValue(1);
    const { stop, sock } = connect();
    sock.onclose?.({ code: 1006 });
    vi.advanceTimersByTime(249);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.instances[1].onclose?.({ code: 1006 });
    vi.advanceTimersByTime(499);
    expect(FakeSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(3);
    const third = FakeSocket.instances[2];
    third.onopen?.();
    third.deliver({ t: "synced" });
    third.onclose?.({ code: 1006 });
    vi.advanceTimersByTime(250);
    expect(FakeSocket.instances).toHaveLength(4);
    rand.mockRestore();
    stop();
  });

  it("does not retry on auth or missing workspace close codes", () => {
    const { stop, sock } = connect();
    sock.onclose?.({ code: 4401 });
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.instances).toHaveLength(1);
    stop();
  });

  it("marks the chat unsynced on close and stops retrying after cleanup", () => {
    const { stop, sock } = connect();
    sock.deliver({ t: "snapshot", epoch: "e1", seq: 0, items: [], order: [], state: {} });
    expect(useChat.getState().chats.demo.synced).toBe(true);
    sock.onclose?.({ code: 1006 });
    expect(useChat.getState().chats.demo.synced).toBe(false);
    stop();
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });
});

describe("agent pick", () => {
  const agent = (id: string): ChatItem => ({ id, kind: "tool", tool: { name: "Agent", status: "running" } });
  const bash = (id: string): ChatItem => ({ id, kind: "tool", tool: { name: "Bash", status: "done" } });

  afterEach(() => usePicked.setState({ ids: {} }));

  it("usePicked keeps one pick per slug and clears with null", () => {
    usePicked.getState().pick("demo", "a1");
    usePicked.getState().pick("demo", "a2");
    usePicked.getState().pick("other", "b1");
    expect(usePicked.getState().ids).toEqual({ demo: "a2", other: "b1" });
    usePicked.getState().pick("demo", null);
    expect(usePicked.getState().ids).toEqual({ other: "b1" });
  });

  it("useRoot falls back to null when the picked item is not an agent tool or is gone after a snapshot", () => {
    useChat.getState().applyBatch("demo", [upsert(1, agent("a1")), upsert(2, bash("t1"))]);
    const { result } = renderHook(() => useRoot("demo"));
    expect(result.current).toBeNull();
    act(() => usePicked.getState().pick("demo", "a1"));
    expect(result.current).toBe("a1");
    act(() => usePicked.getState().pick("demo", "t1"));
    expect(result.current).toBeNull();
    act(() => usePicked.getState().pick("demo", "a1"));
    expect(result.current).toBe("a1");
    act(() => useChat.getState().snapshot("demo", { epoch: "e2", seq: 1, items: [bash("t1")], order: ["t1"], state: {} }));
    expect(result.current).toBeNull();
  });
});
