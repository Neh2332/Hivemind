import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { chatReducer, initialChat, isSlashCommand, type ChatItem } from "@/lib/chat";
import { useToasts } from "@/lib/toast";
import { ChatView } from "@/terminal/ChatView";

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = 1;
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
  posts: { path: string; body: unknown }[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "POST") this.posts.push({ path, body });
    return {} as T;
  }
}

let fake: FakeApi;

const item = (id: string, kind: ChatItem["kind"], text: string, extra: Partial<ChatItem> = {}): ChatItem => ({ id, kind, ts: new Date().toISOString(), text, ...extra });

const sock = () => FakeSocket.instances[0];
const deliver = (msg: unknown) => act(() => sock().deliver(msg));
const live = () => ({ t: "state", state: "live", session_id: "s", busy: false, attention: null, reason: "" });
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const box = () => screen.getByRole("textbox", { name: "Message Claude" }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const enter = () => fireEvent.keyDown(box(), { key: "Enter" });
const inputs = () => fake.posts.filter((p) => p.path === "/api/terminals/s1/input").map((p) => p.body);

beforeEach(async () => {
  vi.useFakeTimers();
  fake = new FakeApi();
  setApi(fake);
  FakeSocket.instances = [];
  useToasts.setState({ toasts: [] });
  vi.stubGlobal("WebSocket", FakeSocket);
  render(<ChatView sid="s1" slug="demo" onShowTerminal={vi.fn()} />);
  await deliver(live());
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("shell mode", () => {
  it("sends a one-line ! command as raw keystrokes then Enter", async () => {
    type("!ls");
    enter();
    await flush();
    expect(inputs()).toEqual([{ data: "!ls" }, { data: "\r" }]);
  });

  it("sends a ! command with a space the same way", async () => {
    type("! git status");
    enter();
    await flush();
    expect(inputs()).toEqual([{ data: "! git status" }, { data: "\r" }]);
  });

  it("pastes a two-line message that starts with !", async () => {
    type("!ls\nsecond line");
    enter();
    await flush();
    expect(inputs()).toEqual([{ data: "!ls\nsecond line", submit: true }]);
  });

  it("shows no pending bubble for a ! command", async () => {
    type("!ls");
    enter();
    await flush();
    expect(screen.queryByText("Sending…")).toBeNull();
    expect(screen.queryByText("!ls")).toBeNull();
  });

  it("leaves other pending bubbles alone when the ! command arrives as a user item", async () => {
    type("hello there");
    enter();
    await flush();
    type("!ls");
    enter();
    await flush();
    await deliver({ t: "items", items: [item("b1", "user", "! ls", { origin: "other" })] });
    expect(screen.getAllByText("Sending…")).toHaveLength(1);
    expect(screen.getByText("hello there", { selector: ".chat-pending-text" })).toBeTruthy();
  });

  it("keeps a normal message on the paste path and mentions shell mode in the placeholder", async () => {
    expect(box().placeholder).toContain("! for a shell command");
    type("run !ls please");
    enter();
    await flush();
    expect(inputs()).toEqual([{ data: "run !ls please", submit: true }]);
  });

  it("renders the command and its output from the transcript", async () => {
    await deliver({
      t: "reset",
      items: [item("b1", "user", "! ls", { origin: "other" }), item("b2", "notice", "README.md\nsrc", { level: "output" })],
    });
    expect(screen.getByText("! ls")).toBeTruthy();
    expect(screen.getByText(/README\.md/)).toBeTruthy();
  });
});

describe("shell mode helpers", () => {
  it("isSlashCommand covers one-line / and ! text only", () => {
    expect(isSlashCommand("!ls")).toBe(true);
    expect(isSlashCommand("/compact")).toBe(true);
    expect(isSlashCommand("!ls\nx")).toBe(false);
    expect(isSlashCommand("a !ls")).toBe(false);
  });

  it("an item with origin other does not count as a typed arrival", () => {
    const s = chatReducer(initialChat, { t: "items", items: [item("b1", "user", "! ls", { origin: "other" })] });
    expect(s.typedArrivals).toBe(0);
  });
});
