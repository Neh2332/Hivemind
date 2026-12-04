import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatView } from "@/chat/ChatView";
import { useDrafts } from "@/chat/drafts";
import { usePicked } from "@/chat/pick";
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
  localStorage.clear();
  useDrafts.setState({ drafts: {} });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ChatView", () => {
  it("shows Connecting until the socket is synced", () => {
    render(<ChatView slug="demo" visible />);
    expect(screen.getByText("Chat with Claude")).toBeTruthy();
  });

  it("drops a picked subagent when another chat loads, and keeps it on first load", () => {
    usePicked.setState({ ids: { demo: "a1" } });
    render(<ChatView slug="demo" visible />);
    snapshot([item("u1", "user", "go")]);
    expect(usePicked.getState().ids.demo).toBe("a1");
    act(() => sock().deliver({ t: "snapshot", epoch: "e2", seq: 1, items: [], order: [], state: {} }));
    expect(usePicked.getState().ids.demo ?? null).toBeNull();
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

  it("shows the live status and a Stop button while running", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([item("u1", "user", "go")]);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(document.querySelector(".chat-live")).toBeNull();
    live([{ seq: 2, type: "state", state: { state: "running", connected: true } }]);
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(document.querySelector(".chat-live")?.textContent).toContain("Thinking…");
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

  it("Stop interrupts and announces Stopped", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([item("u1", "user", "go")], { state: "running", connected: true });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    });
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/interrupt", body: {} });
    live([{ seq: 2, type: "state", state: { state: "idle", connected: false } }]);
    expect(screen.getByRole("status", { hidden: true }).textContent).toBe("Stopped");
  });

  it("lists the queued messages above the composer and drops them once sent", async () => {
    render(<ChatView slug="demo" visible />);
    await snapshot([], { state: "running", connected: true, queued: [{ id: "user:1", text: "first follow-up" }, { id: "user:2", text: "second follow-up" }] });
    const queue = screen.getByRole("region", { name: "Queued messages" });
    expect([...queue.querySelectorAll(".chat-queue-text")].map((li) => li.textContent)).toEqual(["first follow-up", "second follow-up"]);
    expect(queue.compareDocumentPosition(document.querySelector(".composer")!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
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
    expect(screen.getByText("Error:")).toBeTruthy();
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

  describe("live region", () => {
    const watch = () => {
      const node = document.querySelector('.sr-only[role="status"]') as HTMLElement;
      const heard: string[] = [];
      const observer = new MutationObserver(() => {
        const text = (node.textContent ?? "").trim();
        if (text) heard.push(text);
      });
      observer.observe(node, { childList: true, characterData: true, subtree: true });
      return { heard, observer };
    };
    const flush = () => act(async () => void (await Promise.resolve()));
    const question = (state: "pending" | "answered"): ChatItem => ({
      id: "q1",
      kind: "request",
      request: { kind: "question", rid: "rq1", questions: [{ question: "Which?", multiSelect: false, options: [{ label: "A" }] }], state },
    });
    const approval: ChatItem = { id: "p1", kind: "request", request: { kind: "ask", rid: "ra1", tool: "Bash", detail: "ls", state: "pending" } };

    it("is polite and silent while tokens stream", async () => {
      render(<ChatView slug="demo" visible />);
      await snapshot([item("u1", "user", "go"), item("a1", "assistant", "He")], { state: "running", connected: true });
      const status = document.querySelector('.sr-only[role="status"]')!;
      expect(status.getAttribute("aria-live")).toBe("polite");
      expect(screen.getByRole("log").getAttribute("aria-live")).toBe("off");
      const { heard, observer } = watch();
      for (let i = 0; i < 6; i++) live([{ seq: 2 + i, type: "delta", id: "a1", text: `x${i}` }]);
      live([{ seq: 9, type: "upsert", item: { id: "t1", kind: "tool", tool: { name: "Read", status: "running" } } }]);
      await flush();
      observer.disconnect();
      expect(heard).toEqual([]);
      expect(status.textContent).toBe("");
    });

    it("announces the end of a turn once", async () => {
      render(<ChatView slug="demo" visible />);
      await snapshot([item("u1", "user", "go"), item("a1", "assistant", "He")], { state: "running", connected: true });
      const { heard, observer } = watch();
      live([{ seq: 2, type: "delta", id: "a1", text: "llo" }]);
      live([{ seq: 3, type: "state", state: { state: "idle" } }]);
      live([{ seq: 4, type: "state", state: { model: "opus" } }]);
      live([{ seq: 5, type: "delta", id: "a1", text: "!" }]);
      await flush();
      observer.disconnect();
      expect(heard).toEqual(["Claude replied"]);
    });

    it("announces Stop once and not a reply", async () => {
      render(<ChatView slug="demo" visible />);
      await snapshot([item("u1", "user", "go")], { state: "running", connected: true });
      const { heard, observer } = watch();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      });
      live([{ seq: 2, type: "state", state: { state: "idle", connected: false } }]);
      await flush();
      observer.disconnect();
      expect(heard).toEqual(["Stopped"]);
    });

    it("announces each question and approval once", async () => {
      render(<ChatView slug="demo" visible />);
      await snapshot([item("u1", "user", "go")], { state: "running", connected: true });
      const { heard, observer } = watch();
      const send = async (event: ChatEvent) => {
        live([event]);
        await flush();
      };
      await send({ seq: 2, type: "upsert", item: question("pending") });
      await send({ seq: 3, type: "upsert", item: question("pending") });
      await send({ seq: 4, type: "upsert", item: approval });
      await send({ seq: 5, type: "upsert", item: approval });
      await send({ seq: 6, type: "upsert", item: question("answered") });
      observer.disconnect();
      expect(heard).toEqual(["Claude needs your answer", "Approval needed: Bash"]);
    });

    it("stays silent while the chat is hidden", async () => {
      render(<ChatView slug="demo" visible={false} />);
      await snapshot([item("u1", "user", "go")], { state: "running", connected: true });
      const { heard, observer } = watch();
      live([{ seq: 2, type: "upsert", item: question("pending") }]);
      live([{ seq: 3, type: "state", state: { state: "idle" } }]);
      await flush();
      observer.disconnect();
      expect(heard).toEqual([]);
    });
  });

  it("has no axe violations", async () => {
    const { container } = render(<ChatView slug="demo" visible />);
    await snapshot([item("u1", "user", "Fix it"), item("a1", "assistant", "Done.\n\n- one\n- two")], { state: "error", error: "Boom", force_stop: true });
    expect(await axeViolations(container)).toEqual([]);
  });
});
