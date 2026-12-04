import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatView } from "@/chat/ChatView";
import { useChat } from "@/chat/store";
import type { ChatEvent, ChatItem, ChatState } from "@/chat/types";
import { chatSetup, fake, live, sock } from "./chatharness";
import { counts } from "./countrows";
import { chat2000 } from "./fixtures/chat2000";

vi.mock("@/chat/rows/AssistantRow", async (orig) => {
  const m = await orig<typeof import("@/chat/rows/AssistantRow")>();
  const { counted } = await import("./countrows");
  return { ...m, AssistantRow: counted(m.AssistantRow, (p) => `assistant:${p.item.id}`) };
});
vi.mock("@/chat/rows/UserRow", async (orig) => {
  const m = await orig<typeof import("@/chat/rows/UserRow")>();
  const { counted } = await import("./countrows");
  return { ...m, UserRow: counted(m.UserRow, (p) => `user:${p.item.id}`) };
});
vi.mock("@/chat/rows/NoticeRow", async (orig) => {
  const m = await orig<typeof import("@/chat/rows/NoticeRow")>();
  const { counted } = await import("./countrows");
  return { ...m, NoticeRow: counted(m.NoticeRow, (p) => `notice:${p.item.id}`) };
});
vi.mock("@/chat/rows/ReasoningRow", async (orig) => {
  const m = await orig<typeof import("@/chat/rows/ReasoningRow")>();
  const { counted } = await import("./countrows");
  return { ...m, ReasoningRow: counted(m.ReasoningRow, (p) => `reasoning:${p.item.id}`) };
});
vi.mock("@/chat/rows/WorkLog", async (orig) => {
  const m = await orig<typeof import("@/chat/rows/WorkLog")>();
  const { counted } = await import("./countrows");
  return { ...m, WorkLog: counted(m.WorkLog, (p) => `work:${p.steps[0].item.id}`) };
});
vi.mock("@/chat/rows/DiffRow", async (orig) => {
  const m = await orig<typeof import("@/chat/rows/DiffRow")>();
  const { counted } = await import("./countrows");
  return { ...m, DiffRow: counted(m.DiffRow, (p) => `diff:${p.item.id}`) };
});
vi.mock("@/chat/rows/TestResult", async (orig) => {
  const m = await orig<typeof import("@/chat/rows/TestResult")>();
  const { counted } = await import("./countrows");
  return { ...m, TestResult: counted(m.TestResult, (p) => `test:${p.item.id}`) };
});
vi.mock("@/chat/rows/TurnMeta", async (orig) => {
  const m = await orig<typeof import("@/chat/rows/TurnMeta")>();
  const { counted } = await import("./countrows");
  return { ...m, TurnMeta: counted(m.TurnMeta, (p) => `turn:${p.item.id}`) };
});
vi.mock("@/chat/rows/MarkdownBlock", async (orig) => {
  const m = await orig<typeof import("@/chat/rows/MarkdownBlock")>();
  const { counted } = await import("./countrows");
  return { ...m, MarkdownBlock: counted(m.MarkdownBlock, (p) => `md:${p.text}`) };
});

const RUNS = 5;
const BUDGET_MS = 300;
const TAIL = 150;
const FRAMES = 40;
const DELTAS = 200;
const ANSWER_BYTES = 20_000;
const STREAM_ID = "stream-1";

const load = (items: ChatItem[], state: Partial<ChatState> = { state: "idle" }) =>
  act(() => useChat.getState().snapshot("demo", { epoch: "e1", seq: 1, items, order: items.map((i) => i.id), state }));

const rowCount = () => document.querySelectorAll(".chat-timeline > .chat-row").length;
const timeline = () => document.querySelector(".chat-timeline") as HTMLElement;

function openOnce(): number {
  chatSetup();
  load(chat2000());
  const start = performance.now();
  render(<ChatView slug="demo" visible />);
  return performance.now() - start;
}

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

function answerChunks(): string[] {
  const paragraphs: string[] = [];
  let i = 0;
  let size = 0;
  while (size < ANSWER_BYTES) {
    const p = `Streamed paragraph ${i++}: ${"the parser reads each line and returns tokens to the caller. ".repeat(6)}`.trimEnd();
    paragraphs.push(p);
    size += p.length + 2;
  }
  const text = paragraphs.join("\n\n").slice(0, ANSWER_BYTES);
  const step = Math.ceil(text.length / DELTAS);
  return Array.from({ length: DELTAS }, (_, n) => text.slice(n * step, (n + 1) * step));
}

beforeEach(() => {
  chatSetup();
  counts.clear();
});
afterEach(cleanup);

describe("chat open time with 2,000 items", () => {
  it("opens in under 300 ms (median of 5 runs) and mounts at most 150 rows", () => {
    openOnce();
    cleanup();
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      times.push(openOnce());
      if (i < RUNS - 1) cleanup();
    }
    console.info(`chat open times (ms): ${times.map((t) => t.toFixed(0)).join(", ")}; median ${median(times).toFixed(0)}; rows ${rowCount()}`);
    if (import.meta.env.MODE === "perf") expect(median(times)).toBeLessThan(BUDGET_MS);
    expect(rowCount()).toBeGreaterThan(0);
    expect(rowCount()).toBeLessThanOrEqual(TAIL);
  }, 300_000);
});

describe("timeline window", () => {
  it("mounts 150 older rows at the top and Jump to latest returns to the newest 150", () => {
    load(chat2000());
    render(<ChatView slug="demo" visible />);
    expect(rowCount()).toBe(TAIL);
    expect(screen.queryByRole("button", { name: /Jump to latest/ })).toBeNull();

    const el = timeline();
    Object.defineProperty(el, "scrollHeight", { configurable: true, value: 5000 });
    Object.defineProperty(el, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(el, "scrollTop", { configurable: true, writable: true, value: 0 });
    fireEvent.scroll(el);
    expect(rowCount()).toBe(TAIL * 2);

    fireEvent.click(screen.getByRole("button", { name: /Jump to latest/ }));
    expect(rowCount()).toBe(TAIL);
    expect(screen.queryByRole("button", { name: /Jump to latest/ })).toBeNull();
  });

  it("asks the server for earlier items when every loaded row is mounted", async () => {
    const all = chat2000();
    const loaded = all.slice(1900);
    const older = all.slice(1600, 1900);
    const calls: { path: string; body: unknown }[] = [];
    fake.request = (async (method: string, path: string, body?: unknown) => {
      if (method === "POST") calls.push({ path, body });
      return { items: older };
    }) as typeof fake.request;
    load(loaded);
    render(<ChatView slug="demo" visible />);
    const before = rowCount();
    expect(before).toBeLessThan(TAIL);

    const el = timeline();
    Object.defineProperty(el, "scrollTop", { configurable: true, writable: true, value: 0 });
    await act(async () => {
      fireEvent.scroll(el);
    });
    const asked = calls.find((c) => c.path.endsWith("/chat/earlier"));
    expect(asked?.body).toEqual({ before: loaded[0].id, limit: 300 });
    expect(rowCount()).toBeGreaterThan(before);
    expect(rowCount()).toBeLessThanOrEqual(TAIL * 2);
  });

  it("drops an earlier page that arrives after the chat was replaced by a new snapshot", async () => {
    const all = chat2000();
    const loaded = all.slice(1900);
    const older = all.slice(1600, 1900);
    let release: (v: { items: ChatItem[] }) => void = () => {};
    fake.request = (() => new Promise<{ items: ChatItem[] }>((resolve) => (release = resolve))) as unknown as typeof fake.request;
    load(loaded);
    render(<ChatView slug="demo" visible />);

    const el = timeline();
    Object.defineProperty(el, "scrollTop", { configurable: true, writable: true, value: 0 });
    await act(async () => {
      fireEvent.scroll(el);
    });

    const fresh: ChatItem[] = [{ id: "fresh-1", kind: "user", text: "new chat" }];
    act(() => useChat.getState().snapshot("demo", { epoch: "e2", seq: 1, items: fresh, order: ["fresh-1"], state: { state: "idle" } }));
    await act(async () => {
      release({ items: older });
    });

    const slice = useChat.getState().chats.demo;
    expect(slice.order).toEqual(["fresh-1"]);
    expect(older.some((i) => i.id in slice.items)).toBe(false);
  });
});

describe("streaming render counts", () => {
  const settled = (slugItems: ChatItem[]) => {
    load(slugItems, { state: "running" });
    render(<ChatView slug="demo" visible />);
    act(() => sock().deliver({ t: "synced" }));
  };

  const streaming: ChatItem = { id: STREAM_ID, kind: "assistant", streaming: true, model: "claude-opus-4-7", text: "" };

  it("renders every settled row once while a 20 KB answer streams in 40 frames", () => {
    settled(chat2000());
    live([{ seq: 2, type: "upsert", item: streaming }]);
    const chunks = answerChunks();
    expect(chunks.join("").length).toBeGreaterThanOrEqual(ANSWER_BYTES - DELTAS);
    const per = DELTAS / FRAMES;
    let seq = 3;
    for (let f = 0; f < FRAMES; f++) {
      const events: ChatEvent[] = chunks.slice(f * per, (f + 1) * per).map((text) => ({ seq: seq++, type: "delta", id: STREAM_ID, text }));
      live(events);
    }

    const rows = [...counts].filter(([k]) => !k.startsWith("md:") && k !== `assistant:${STREAM_ID}`);
    expect(rows.length).toBeGreaterThan(TAIL / 2);
    expect(rows.filter(([, n]) => n !== 1).map(([k]) => k)).toEqual([]);

    expect(counts.get(`assistant:${STREAM_ID}`) ?? 0).toBeLessThanOrEqual(FRAMES + 1);
    const blocks = [...counts].filter(([k]) => k.startsWith("md:Streamed"));
    expect(blocks.length).toBeGreaterThan(FRAMES / 2);
    expect(blocks.filter(([, n]) => n !== 1).map(([k]) => k)).toEqual([]);
    const paragraphs = new Set(blocks.map(([k]) => /paragraph (\d+)/.exec(k)?.[1]));
    console.info(`stream renders: settled rows ${rows.length} (max ${Math.max(...rows.map(([, n]) => n))}), streaming row ${counts.get(`assistant:${STREAM_ID}`)}, streamed markdown blocks ${blocks.length} (paragraphs ${paragraphs.size})`);
    expect(blocks.length).toBeLessThanOrEqual(paragraphs.size + FRAMES);
  });

  it("re-renders no earlier row when a new item arrives", () => {
    settled(chat2000());
    const before = new Map(counts);
    live([{ seq: 2, type: "upsert", item: { id: "tool-new", kind: "tool", tool: { name: "Read", detail: "notes.txt", status: "running" } } }]);
    const changed = [...before].filter(([k, n]) => counts.get(k) !== n).map(([k]) => k);
    expect(changed).toEqual([]);
  });
});
