import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatView } from "@/chat/ChatView";
import { useChat, useChatText } from "@/chat/store";
import type { ChatEvent, ChatItem, ChatState } from "@/chat/types";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { axeViolations } from "./a11y";

class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send() {}
  close() {}
  deliver(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

class FakeApi extends ApiClient {
  posts: { path: string; body: unknown }[] = [];
  failSend: string | null = null;
  gets: string[] = [];
  usage: unknown = null;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET") this.gets.push(path);
    if (method === "GET" && path.includes("/statusline?")) return { usage: this.usage } as T;
    if (method === "POST") {
      this.posts.push({ path, body });
      if (this.failSend && path.endsWith("/chat/send")) throw new ApiError(409, this.failSend);
    }
    return {} as T;
  }
}

let fake: FakeApi;
let frames: (() => void)[] = [];
const runFrame = () =>
  act(() => {
    const cbs = frames;
    frames = [];
    cbs.forEach((cb) => cb());
  });

const sock = () => FakeSocket.instances[FakeSocket.instances.length - 1];
const item = (id: string, kind: ChatItem["kind"], text: string): ChatItem => ({ id, kind, text });

const snapshot = (items: ChatItem[], state: Partial<ChatState> = {}) =>
  act(() => {
    sock().deliver({ t: "snapshot", epoch: "e1", seq: 1, items, order: items.map((i) => i.id), state });
    sock().deliver({ t: "synced" });
  });

const live = (events: ChatEvent[]) => {
  act(() => events.forEach((e) => sock().deliver({ t: "event", ...e })));
  runFrame();
};

beforeEach(() => {
  FakeSocket.instances = [];
  frames = [];
  fake = new FakeApi();
  setApi(fake);
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {
    frames = [];
  });
  useChat.getState().reset("demo");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ChatView", () => {
  it("shows Connecting until the socket is synced", () => {
    render(<ChatView slug="demo" visible />);
    expect(screen.getByText("Connecting…")).toBeTruthy();
    expect(screen.getByText("Chat with Claude")).toBeTruthy();
  });

  it("renders user and assistant rows", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([item("u1", "user", "Fix the bug"), item("a1", "assistant", "Done, **fixed**.")]);
    const log = screen.getByRole("log", { name: "Claude conversation" });
    expect(log.textContent).toContain("Fix the bug");
    expect(log.textContent).toContain("Done, fixed.");
    expect(log.querySelector("strong")?.textContent).toBe("fixed");
    const mine = log.querySelector(".chat-user");
    expect(mine?.querySelector(".chat-user-text")?.textContent).toBe("Fix the bug");
    expect(mine?.textContent).toBe("You: Fix the bug");
    expect(screen.getByText("Idle")).toBeTruthy();
  });

  it("renders a notice with a word and a symbol", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([{ id: "n1", kind: "notice", level: "warn", text: "Rate limited" }]);
    expect(screen.getByText("Warning:")).toBeTruthy();
    expect(screen.getByText("Rate limited")).toBeTruthy();
  });

  it("streams assistant text into the existing row", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([item("a1", "assistant", "Hel")], { state: "running", connected: true });
    live([{ seq: 2, type: "delta", id: "a1", text: "lo" }]);
    expect(screen.getByRole("log").textContent).toContain("Hello");
    live([{ seq: 3, type: "delta", id: "a1", text: " world" }]);
    expect(screen.getByRole("log").textContent).toContain("Hello world");
    expect(useChatText.getState().text.demo.a1).toBe("Hello world");
  });

  it("shows Working and Stop while running, and Send otherwise", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([item("u1", "user", "go")]);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    live([{ seq: 2, type: "state", state: { state: "running", connected: true } }]);
    expect(screen.getByText("Working")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Enter sends with mode queue, Shift+Enter does not", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([]);
    const box = screen.getByLabelText("Message to Claude") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(fake.posts).toHaveLength(0);
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    expect(fake.posts).toEqual([{ path: "/api/ws/demo/chat/send", body: { text: "hello", mode: "queue" } }]);
    expect(box.value).toBe("");
  });

  it("queues a message while Claude is working", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([], { state: "running", connected: true });
    const box = screen.getByLabelText("Message to Claude");
    fireEvent.change(box, { target: { value: "next" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitemradio", { name: /^Queue/ }));
    });
    expect(fake.posts[0].body).toEqual({ text: "next", mode: "queue" });
  });

  it("keeps the draft and shows the reason when a send fails", async () => {
    fake.failSend = "Claude is running in the terminal";
    render(<ChatView slug="demo" visible />);
    await snapshot([]);
    const box = screen.getByLabelText("Message to Claude") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "hello" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    expect(screen.getByRole("alert").textContent).toContain("Claude is running in the terminal");
    expect(box.value).toBe("hello");
  });

  it("Stop interrupts and the state word becomes Stopped", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([item("u1", "user", "go")], { state: "running", connected: true });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    });
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/interrupt", body: {} });
    live([{ seq: 2, type: "state", state: { state: "idle", connected: false } }]);
    expect(document.querySelector(".hv-status")?.textContent).toContain("Stopped");
    expect(screen.getByRole("status", { hidden: true }).textContent).toBe("Stopped");
  });

  it("shows the usage bar for this chat under the composer once the chat has an id", async () => {
    fake.usage = { v: 1, term: "aaaabbbbcccc", received_at: Date.now() / 1000, model: { id: "claude-sonnet-5-5" }, rate_limits: { five_hour: { used_percentage: 42 } } };
    render(<ChatView slug="demo" visible />);
    await snapshot([], { state: "idle", connected: false });
    expect(document.querySelector(".usage-bar")).toBeNull();
    await snapshot([], { state: "idle", connected: false, chat_id: "aaaabbbbcccc" });
    expect(await screen.findByText("claude-sonnet-5-5")).toBeTruthy();
    expect(screen.getByText(/42%/)).toBeTruthy();
    expect(fake.gets).toContain("/api/ws/demo/statusline?term=aaaabbbbcccc");
    const bar = document.querySelector(".usage-bar");
    expect(bar && document.querySelector(".chat-composer")?.compareDocumentPosition(bar)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("shows Stopped after a server Stopped notice and not after a user message that starts with stopped", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([item("u1", "user", "stopped by the door again")], { state: "idle", connected: false });
    expect(document.querySelector(".hv-status")?.textContent).toContain("Idle");
    live([{ seq: 2, type: "upsert", item: { id: "n0", kind: "notice", level: "info", text: "Conversation compacted." } }]);
    expect(document.querySelector(".hv-status")?.textContent).toContain("Idle");
    live([{ seq: 3, type: "upsert", item: { id: "n1", kind: "notice", level: "info", text: "Stopped." } }]);
    expect(document.querySelector(".hv-status")?.textContent).toContain("Stopped");
  });

  it("lists the queued messages above the composer and drops them once sent", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([], { state: "running", connected: true, queued: [{ id: "user:1", text: "first follow-up" }, { id: "user:2", text: "second follow-up" }] });
    const queue = screen.getByRole("region", { name: "Queued messages" });
    expect([...queue.querySelectorAll(".chat-queue-text")].map((li) => li.textContent)).toEqual(["first follow-up", "second follow-up"]);
    expect(screen.getByText("2 queued")).toBeTruthy();
    expect(queue.compareDocumentPosition(document.querySelector(".chat-composer")!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    live([{ seq: 2, type: "state", state: { queued: [{ id: "user:2", text: "second follow-up" }] } }]);
    expect(screen.getByRole("region", { name: "Queued messages" }).textContent).not.toContain("first follow-up");
    live([{ seq: 3, type: "state", state: { queued: [] } }]);
    expect(screen.queryByRole("region", { name: "Queued messages" })).toBeNull();
  });

  it("Escape stops while working with an empty composer", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([], { state: "running", connected: true });
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText("Message to Claude"), { key: "Escape" });
    });
    expect(fake.posts.at(-1)?.path).toBe("/api/ws/demo/chat/interrupt");
  });

  it("announces a finished reply politely", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([], { state: "running", connected: true });
    live([{ seq: 2, type: "state", state: { state: "idle" } }]);
    expect(screen.getByRole("status", { hidden: true }).textContent).toBe("Claude replied");
  });

  it("shows the error with Retry and Force stop", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([], { state: "error", error: "Claude crashed", force_stop: true });
    expect(screen.getByText("Error")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Claude crashed");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(fake.posts.at(-1)?.path).toBe("/api/ws/demo/chat/retry");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Force stop" }));
    });
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/interrupt", body: { force: true } });
  });

  it("hides Force stop when the server does not offer it", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([], { state: "error", error: "Claude crashed" });
    expect(screen.queryByRole("button", { name: "Force stop" })).toBeNull();
  });

  it("has no axe violations", async () => {
    const { container } = render(<ChatView slug="demo" visible />);
    await snapshot([item("u1", "user", "Fix it"), item("a1", "assistant", "Done.\n\n- one\n- two")], { state: "error", error: "Boom", force_stop: true });
    expect(await axeViolations(container)).toEqual([]);
  });
});
