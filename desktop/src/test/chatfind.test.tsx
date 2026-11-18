import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { emit } from "@/lib/bus";
import type { ChatItem } from "@/lib/chat";
import { ChatView } from "@/terminal/ChatView";

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send() {}
  close() {
    this.readyState = 3;
  }
  deliver(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(): Promise<T> {
    return {} as T;
  }
}

const item = (id: string, kind: ChatItem["kind"], text: string): ChatItem => ({ id, kind, ts: new Date().toISOString(), text });

const items = [
  item("u1", "user", "first question about apples"),
  item("a1", "assistant", "Apples are red."),
  item("u2", "user", "second question"),
  item("a2", "assistant", "More on APPLES here."),
  item("u3", "user", "a third prompt that is deliberately very long so that it gets cut at eighty characters in the menu label"),
  item("a3", "assistant", "Nothing relevant."),
  item("n1", "notice", "Something else."),
];

const deliver = (msg: unknown) => act(() => FakeSocket.instances[0].deliver(msg));
const finder = () => screen.getByRole("textbox", { name: "Find in chat" });
const scroll = vi.fn();

beforeEach(async () => {
  setApi(new FakeApi());
  FakeSocket.instances = [];
  scroll.mockReset();
  Element.prototype.scrollIntoView = scroll;
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mount(visible = false) {
  const view = render(<ChatView sid="s1" slug="demo" visible={visible} onShowTerminal={() => {}} />);
  await deliver({ t: "state", state: "live", session_id: "", busy: false, attention: null, reason: "" });
  await deliver({ t: "reset", items, more: false, before: 0 });
  return view;
}

const hit = () => document.querySelector(".chat-hit")?.getAttribute("data-item");

describe("find in chat", () => {
  it("counts matches, steps with Enter and Shift+Enter, and clears on Esc", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    fireEvent.change(finder(), { target: { value: "apples" } });
    expect(screen.getByText("1 of 3")).toBeTruthy();
    expect(hit()).toBe("u1");
    fireEvent.keyDown(finder(), { key: "Enter" });
    expect(screen.getByText("2 of 3")).toBeTruthy();
    expect(hit()).toBe("a1");
    fireEvent.keyDown(finder(), { key: "Enter", shiftKey: true });
    fireEvent.keyDown(finder(), { key: "Enter", shiftKey: true });
    expect(screen.getByText("3 of 3")).toBeTruthy();
    expect(scroll).toHaveBeenCalled();
    fireEvent.keyDown(finder(), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Find in chat" })).toBeNull();
    expect(screen.queryByText(/ of 3/)).toBeNull();
    expect(hit()).toBeUndefined();
  });

  it("shows No matches", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    fireEvent.change(finder(), { target: { value: "zzz" } });
    expect(screen.getByText("No matches")).toBeTruthy();
    expect(hit()).toBeUndefined();
  });

  it("matches tool names and details", async () => {
    await mount();
    await deliver({
      t: "items",
      items: [{ ...item("t1", "tool", ""), tool: { name: "Grep", detail: "needle.ts", input: "", status: "done", output: "", path: "", created: false, hunks: [], test: null, command: "" } }],
    });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    fireEvent.change(finder(), { target: { value: "NEEDLE" } });
    expect(screen.getByText("1 of 1")).toBeTruthy();
    expect(hit()).toBe("t1");
  });

  it("expands a collapsed tool group when a hit lands inside it, then scrolls to the row", async () => {
    await mount();
    const read = (id: string, detail: string) => ({
      ...item(id, "tool", ""),
      tool: { name: "Read", detail, input: "", status: "done" as const, output: "", path: "", created: false, hunks: [], test: null, command: "" },
    });
    await deliver({ t: "items", items: [read("t1", "a.ts"), read("t2", "needle.ts"), read("t3", "c.ts")] });
    expect(document.querySelector('[data-item="t2"]')).toBeNull();
    scroll.mockReset();
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    fireEvent.change(finder(), { target: { value: "needle" } });
    expect(screen.getByText("1 of 1")).toBeTruthy();
    expect(hit()).toBe("t2");
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.instances[0]).toBe(document.querySelector('[data-item="t2"]'));
  });

  it("Ctrl+F inside the chat opens find", async () => {
    await mount();
    expect(screen.queryByRole("textbox", { name: "Find in chat" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("log"), { key: "f", ctrlKey: true });
    expect(finder()).toBeTruthy();
  });

  it("Ctrl+F outside the chat does nothing", async () => {
    await mount();
    fireEvent.keyDown(document.body, { key: "f", ctrlKey: true });
    expect(screen.queryByRole("textbox", { name: "Find in chat" })).toBeNull();
  });

  it("opens from the chat:find bus event only while visible", async () => {
    await mount(false);
    act(() => emit("chat:find"));
    expect(screen.queryByRole("textbox", { name: "Find in chat" })).toBeNull();
    cleanup();
    await mount(true);
    act(() => emit("chat:find"));
    expect(finder()).toBeTruthy();
  });
});

describe("prompts menu", () => {
  it("lists user prompts newest first, cut to 80 characters, and scrolls to the chosen one", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Prompts" }));
    const rows = screen.getAllByRole("menuitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      "a third prompt that is deliberately very long so that it gets cut at eighty char".slice(0, 80),
      "second question",
      "first question about apples",
    ]);
    scroll.mockReset();
    fireEvent.click(rows[2]);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.instances[0]).toBe(document.querySelector('[data-item="u1"]'));
  });
});
