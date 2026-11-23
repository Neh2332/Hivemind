import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import type { ChatItem } from "@/lib/chat";
import { useToasts } from "@/lib/toast";
import { useAnswering } from "@/terminal/answering";
import { ChatView } from "@/terminal/ChatView";

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = 1;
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
    this.readyState = 3;
  }
  deliver(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

class FakeApi extends ApiClient {
  posts: { path: string; body: unknown }[] = [];
  fail = false;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "POST") {
      if (this.fail) throw new Error("boom");
      this.posts.push({ path, body });
    }
    return {} as T;
  }
}

let fake: FakeApi;
const showTerminal = vi.fn();

const item = (id: string, kind: ChatItem["kind"], text: string, extra: Partial<ChatItem> = {}): ChatItem => ({
  id,
  kind,
  ts: new Date().toISOString(),
  text,
  ...extra,
});

const tool = (id: string, status: "running" | "done", extra: Partial<NonNullable<ChatItem["tool"]>> = {}): ChatItem =>
  item(id, "tool", "", {
    tool: { name: "Bash", detail: "npm test", input: '{"command":"npm test"}', status, output: status === "done" ? "all green" : "", path: "", created: false, hunks: [], test: null, command: "npm test", ...extra },
  });

const sock = () => FakeSocket.instances[0];
const deliver = (msg: unknown) => act(() => sock().deliver(msg));
const live = (extra: Record<string, unknown> = {}) => ({ t: "state", state: "live", session_id: "s", busy: false, attention: null, reason: "", ...extra });
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const box = () => screen.getByRole("textbox", { name: "Message Claude" }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const enter = (init: KeyboardEventInit = {}) => fireEvent.keyDown(box(), { key: "Enter", ...init });
const inputs = () => fake.posts.filter((p) => p.path === "/api/terminals/s1/input").map((p) => p.body);

beforeEach(() => {
  vi.useFakeTimers();
  fake = new FakeApi();
  setApi(fake);
  FakeSocket.instances = [];
  showTerminal.mockReset();
  useToasts.setState({ toasts: [] });
  vi.stubGlobal("WebSocket", FakeSocket);
  render(<ChatView sid="s1" slug="demo" onShowTerminal={showTerminal} />);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("chat view", () => {
  it("opens the chat socket for the session", () => {
    expect(sock().url).toContain("/api/terminals/s1/chat");
  });

  it("shows the waiting text, then the slow text with Show terminal after 15 seconds", async () => {
    expect(screen.getByText("Waiting for Claude to start…")).toBeTruthy();
    expect(screen.queryByText(/has not heard from this Claude session/)).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    expect(screen.getByText(/has not heard from this Claude session yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show terminal" }));
    expect(showTerminal).toHaveBeenCalledTimes(1);
  });

  it("renders the reason when the chat is unavailable", async () => {
    await deliver({ t: "state", state: "unavailable", reason: "The transcript file is missing." });
    expect(screen.getByText("The transcript file is missing.")).toBeTruthy();
    expect(screen.queryByText("Waiting for Claude to start…")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show terminal" }));
    expect(showTerminal).toHaveBeenCalledTimes(1);
  });

  it("renders every unavailable reason from the contract", async () => {
    for (const reason of ["The transcript is outside Claude's projects folder, so Hivemind will not read it.", "This tab is not a Claude session."]) {
      await deliver({ t: "state", state: "unavailable", reason });
      expect(screen.getByText(reason)).toBeTruthy();
    }
  });

  it("renders user and Claude bubbles and notices from a reset", async () => {
    await deliver(live());
    await deliver({
      t: "reset",
      items: [item("u1", "user", "fix the bug", { origin: "typed" }), item("a1", "assistant", "Done, **fixed**."), item("n1", "notice", "Conversation compacted."), item("n2", "notice", "Stopped.", { level: "error" })],
      more: false,
      before: 0,
    });
    expect(screen.getByText("fix the bug").closest(".chat-bubble")?.className).toContain("user");
    expect(screen.getByText("fixed").closest(".chat-bubble")?.className).toContain("assistant");
    expect(screen.getByText("Conversation compacted.").className).toContain("chat-notice");
    expect(screen.getByText("✕ Stopped.")).toBeTruthy();
    expect(screen.queryByText("Waiting for Claude to start…")).toBeNull();
  });

  it("renders a tagged background task or recap notice as a plain info notice", async () => {
    await deliver(live());
    const tagged = (id: string, text: string, tag: string) => ({ ...item(id, "notice", text, { level: "info" }), tag }) as ChatItem;
    await deliver({
      t: "reset",
      items: [tagged("n1", 'Background command "npm run build" completed (exit code 0)', "task"), tagged("n2", "While you were away, Claude finished the helper.", "recap")],
      more: false,
      before: 0,
    });
    const task = screen.getByText('Background command "npm run build" completed (exit code 0)');
    expect(task.className).toContain("chat-notice");
    expect(task.className).toContain("info");
    expect(screen.getByText("While you were away, Claude finished the helper.").className).toContain("chat-notice");
    expect(document.body.textContent).not.toContain("undefined");
  });

  it("shows a slash command result as preformatted output under its Ran notice", async () => {
    await deliver(live());
    const result = "Set model to `Opus 5.5`\nsaved as your default";
    await deliver({
      t: "reset",
      items: [item("n1", "notice", "Ran /model"), item("n2", "notice", result, { level: "output" })],
      more: false,
      before: 0,
    });
    expect(screen.getByText("Ran /model").className).toContain("chat-notice");
    const pre = screen.getByText((_, el) => el?.tagName === "PRE" && el.textContent === result);
    expect(pre.className).toContain("chat-output-pre");
    expect(pre.closest(".chat-output")?.textContent).toContain("Output");
    expect(pre.closest(".chat-bubble")).toBeNull();
    expect(document.body.textContent).not.toContain("<command-");
    expect(document.body.textContent).not.toContain("<local-command-");
  });

  it("adds a Copy button to code blocks in Claude bubbles", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [item("a1", "assistant", "```py\nprint(1)\n```")] });
    expect(screen.getAllByRole("button", { name: "Copy code" })).toHaveLength(1);
  });

  it("appends and upserts items and flips a tool row from running to done", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [item("u1", "user", "run tests", { origin: "typed" }), tool("t1", "running")] });
    expect(screen.getByText("… running")).toBeTruthy();
    expect(screen.queryByText("✓ done")).toBeNull();
    await deliver({ t: "items", items: [tool("t1", "done"), item("a1", "assistant", "All passed")] });
    expect(screen.getByText("✓ done")).toBeTruthy();
    expect(screen.queryByText("… running")).toBeNull();
    expect(screen.getAllByText("Bash")).toHaveLength(1);
    expect(screen.getByText("All passed")).toBeTruthy();
  });

  it("expands a tool row to show its output and the diff for edits", async () => {
    const hunk = { old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines: ["-old line", "+new line"] };
    await deliver(live());
    await deliver({ t: "reset", items: [tool("t1", "done", { name: "Edit", detail: "src/a.py", path: "src/a.py", hunks: [hunk], output: "edit ok" })] });
    expect(screen.queryByText("edit ok")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    expect(screen.getByText("edit ok")).toBeTruthy();
    expect(screen.getByText("new line")).toBeTruthy();
    expect(screen.getByText("old line")).toBeTruthy();
  });

  it("shows a word and a symbol for every tool status", async () => {
    const statuses = ["error", "denied", "interrupted"] as const;
    await deliver(live());
    await deliver({ t: "reset", items: statuses.map((s, i) => ({ ...tool(`t${i}`, "done"), tool: { ...tool(`t${i}`, "done").tool!, status: s } })) });
    expect(screen.getByText("✕ error")).toBeTruthy();
    expect(screen.getByText("⊘ denied")).toBeTruthy();
    expect(screen.getByText("■ stopped")).toBeTruthy();
  });

  it("sends on Enter with submit true and clears the box", async () => {
    type("hello Claude");
    enter();
    await flush();
    expect(inputs()).toEqual([{ data: "hello Claude", submit: true }]);
    expect(box().value).toBe("");
    expect(document.activeElement).toBe(box());
  });

  it("does not send on Shift+Enter or while composing", async () => {
    type("line one");
    enter({ shiftKey: true });
    enter({ isComposing: true });
    await flush();
    expect(inputs()).toEqual([]);
    expect(box().value).toBe("line one");
  });

  it("sends nothing for empty text and disables Send", async () => {
    type("   ");
    enter();
    await flush();
    expect(inputs()).toEqual([]);
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends with the Send button", async () => {
    type("via button");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await flush();
    expect(inputs()).toEqual([{ data: "via button", submit: true }]);
  });

  it("sends a one-line slash command as raw keystrokes then Enter", async () => {
    type("/compact");
    enter();
    await flush();
    expect(inputs()).toEqual([{ data: "/compact" }, { data: "\r" }]);
  });

  it("sends a multi-line message starting with a slash as a paste", async () => {
    type("/not a command\nsecond line");
    enter();
    await flush();
    expect(inputs()).toEqual([{ data: "/not a command\nsecond line", submit: true }]);
  });

  it("refuses text over 1,000,000 characters and keeps it", async () => {
    type("x".repeat(1_000_001));
    enter();
    await flush();
    expect(inputs()).toEqual([]);
    expect(screen.getByRole("alert").textContent).toContain("1,000,000");
    expect(box().value.length).toBe(1_000_001);
  });

  it("keeps the text and shows a toast when the send fails", async () => {
    fake.fail = true;
    type("will fail");
    enter();
    await flush();
    expect(box().value).toBe("will fail");
    expect(useToasts.getState().toasts.some((t) => t.title === "Couldn't send to Claude")).toBe(true);
    expect(screen.queryByText("Sending…")).toBeNull();
  });

  it("shows Stop only while busy and posts Escape", async () => {
    await deliver(live());
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    await deliver(live({ busy: true }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await flush();
    expect(inputs()).toEqual([{ data: "\x1b" }]);
    await deliver(live({ busy: false }));
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("shows the working row with the running tool and runs its timer only while busy", async () => {
    await deliver(live());
    expect(vi.getTimerCount()).toBe(0);
    await deliver({ t: "reset", items: [item("u1", "user", "go", { origin: "typed" }), tool("t1", "running", { detail: "pytest -q" })] });
    await deliver(live({ busy: true }));
    expect(screen.getByText(/^● Working · pytest -q · \d+s$/)).toBeTruthy();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await act(async () => void (await vi.advanceTimersByTimeAsync(5000)));
    expect(screen.getByText(/^● Working · pytest -q · [5-9]s$/)).toBeTruthy();
    await deliver(live({ busy: false }));
    expect(screen.queryByText(/● Working/)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows a pending bubble that disappears when a typed user item arrives", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [item("u0", "user", "earlier", { origin: "typed" })] });
    type("first");
    enter();
    await flush();
    type("second");
    enter();
    await flush();
    expect(screen.getAllByText("Sending…")).toHaveLength(2);
    await deliver({ t: "items", items: [item("u1", "user", "[Pasted text #1]", { origin: "typed" })] });
    expect(screen.getAllByText("Sending…")).toHaveLength(1);
    expect(screen.queryByText("first")).toBeNull();
    expect(screen.getByText("second")).toBeTruthy();
    await deliver({ t: "items", items: [item("u2", "user", "injected", { origin: "other" })] });
    expect(screen.getAllByText("Sending…")).toHaveLength(1);
    await deliver({ t: "items", items: [item("u3", "user", "second", { origin: "typed" })] });
    expect(screen.queryByText("Sending…")).toBeNull();
  });

  it("keeps the pending bubble when a reset replays old typed items", async () => {
    type("waiting message");
    enter();
    await flush();
    await deliver(live());
    await deliver({ t: "reset", items: [item("u0", "user", "history", { origin: "typed" })] });
    expect(screen.getByText("Sending…")).toBeTruthy();
  });

  it("shows no pending bubble for a one-line slash command", async () => {
    await deliver(live());
    type("/compact");
    enter();
    await flush();
    expect(inputs()).toEqual([{ data: "/compact" }, { data: "\r" }]);
    expect(screen.queryByText("Sending…")).toBeNull();
    expect(screen.queryByText("/compact")).toBeNull();
  });

  it("drops a pending bubble when a reset already holds that typed message", async () => {
    await deliver(live());
    type("hello there");
    enter();
    await flush();
    type("still going");
    enter();
    await flush();
    expect(screen.getAllByText("Sending…")).toHaveLength(2);
    await deliver({ t: "reset", items: [item("u1", "user", "  hello there\n", { origin: "typed" }), item("u2", "user", "still going", { origin: "other" })] });
    expect(screen.getAllByText("Sending…")).toHaveLength(1);
    expect(screen.getByText("still going", { selector: ".chat-pending-text" })).toBeTruthy();
  });

  it("counts the working time from the newest notice after a slash command", async () => {
    const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
    await deliver(live());
    await deliver({ t: "reset", items: [item("u1", "user", "old", { origin: "typed", ts: ago(300) }), item("n1", "notice", "Ran /review", { ts: ago(7) })] });
    await deliver(live({ busy: true }));
    expect(screen.getByText(/^● Working · [7-9]s$/)).toBeTruthy();
  });

  it("handles an empty reset and a waiting state that has a session id", async () => {
    await deliver({ t: "state", state: "waiting", session_id: "s", busy: false, attention: null, reason: "" });
    await deliver({ t: "reset", items: [], more: false, before: 0 });
    expect(screen.getByText("Waiting for Claude to start…")).toBeTruthy();
    expect(screen.queryByText(/● Working/)).toBeNull();
    await deliver(live());
    await deliver({ t: "reset", items: [item("u1", "user", "hi", { origin: "typed" })] });
    await deliver({ t: "reset", items: [] });
    expect(screen.queryByText("hi")).toBeNull();
  });

  it("warns after 30 seconds without a match", async () => {
    type("slow one");
    enter();
    await flush();
    expect(screen.getByText("Sending…")).toBeTruthy();
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    expect(screen.getByText("Not in the transcript yet. Check the Terminal tab.")).toBeTruthy();
    expect(screen.queryByText("Sending…")).toBeNull();
  });

  it("shows the attention banner and its button opens the terminal", async () => {
    await deliver(live({ attention: { type: "permission_prompt", message: "needs you", ts: "2026-11-17T10:00:00Z" } }));
    expect(screen.getByText("⚠ Claude is asking something in the terminal.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));
    expect(showTerminal).toHaveBeenCalledTimes(1);
    await deliver(live({ attention: null }));
    expect(screen.queryByText("⚠ Claude is asking something in the terminal.")).toBeNull();
  });

  it("publishes the lock for the MiniComposer and clears it when attention ends or the chat unmounts", async () => {
    const lock = renderHook(() => useAnswering("demo"));
    expect(lock.result.current).toBe(false);
    await deliver(live({ attention: { type: "permission_prompt", message: "needs you", ts: "2026-11-17T10:00:00Z" } }));
    expect(lock.result.current).toBe(true);
    await deliver(live({ attention: null }));
    expect(lock.result.current).toBe(false);
    await deliver(live({ attention: { type: "permission_prompt", message: "needs you", ts: "2026-11-17T10:05:00Z" } }));
    expect(lock.result.current).toBe(true);
    cleanup();
    expect(renderHook(() => useAnswering("demo")).result.current).toBe(false);
  });

  it("locks the composer while Claude asks something, keeps the text, and leaves Stop", async () => {
    await deliver(live({ busy: true }));
    type("my answer");
    await deliver(live({ busy: true, attention: { type: "permission_prompt", message: "needs you", ts: "2026-11-17T10:00:00Z" } }));
    expect(screen.getByText(/Answer it there: use Open terminal above/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    enter();
    await flush();
    expect(inputs()).toEqual([]);
    expect(box().value).toBe("my answer");
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await flush();
    expect(inputs()).toEqual([{ data: "\x1b" }]);
    await deliver(live({ busy: true, attention: null }));
    expect(screen.queryByText(/Answer it there/)).toBeNull();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
    enter();
    await flush();
    expect(inputs().at(-1)).toEqual({ data: "my answer", submit: true });
  });

  it("adds a dropped text file as a fenced block", async () => {
    const file = new File(["print(1)\n"], "run.py");
    Object.defineProperty(file, "text", { value: async () => "print(1)\n" });
    type("look at this");
    const zone = box().closest(".composer")!;
    fireEvent.dragOver(zone, { dataTransfer: { types: ["Files"], items: [], files: [file] } });
    expect(screen.getByText("Drop files to add them to your message.")).toBeTruthy();
    await act(async () => {
      fireEvent.drop(zone, { dataTransfer: { types: ["Files"], items: [], files: [file] } });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(box().value).toBe("look at this\nrun.py\n```py\nprint(1)\n```\n");
    expect(screen.queryByText("Drop files to add them to your message.")).toBeNull();
    expect(useToasts.getState().toasts).toHaveLength(0);
  });

  it("fences content that already holds backticks with a longer fence", async () => {
    const body = "```\ninner\n```\n";
    const file = new File([body], "notes.md");
    Object.defineProperty(file, "text", { value: async () => body });
    const zone = box().closest(".composer")!;
    await act(async () => {
      fireEvent.drop(zone, { dataTransfer: { types: ["Files"], items: [], files: [file] } });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(box().value.startsWith("notes.md\n````md\n```\ninner\n```\n````")).toBe(true);
  });

  it("refuses a dropped file that is not an image, PDF or text with the toast", async () => {
    const exe = new File([new Uint8Array(4)], "tool.exe", { type: "application/octet-stream" });
    const zone = box().closest(".composer")!;
    await act(async () => {
      fireEvent.drop(zone, { dataTransfer: { types: ["Files"], items: [], files: [exe] } });
      await vi.advanceTimersByTimeAsync(0);
    });
    const toasts = useToasts.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].title).toBe("Only images, PDFs and text files can be added.");
    expect(toasts[0].body).toContain("tool.exe");
    expect(box().value).toBe("");
  });

  it("ignores drags that are not files", () => {
    const zone = box().closest(".composer")!;
    fireEvent.dragOver(zone, { dataTransfer: { types: ["text/plain"], items: [], files: [] } });
    expect(screen.queryByText("Drop files to add them to your message.")).toBeNull();
  });

  it("shows Jump to latest after scrolling up and jumps back", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [item("a1", "assistant", "one")] });
    const list = screen.getByRole("log");
    Object.defineProperty(list, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(list, "clientHeight", { configurable: true, value: 100 });
    list.scrollTop = 0;
    fireEvent.scroll(list);
    const jump = screen.getByRole("button", { name: "Jump to latest" });
    fireEvent.click(jump);
    expect(list.scrollTop).toBe(1000);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });

  it("reconnects after the socket drops and closes on unmount", async () => {
    await deliver(live());
    act(() => sock().onclose?.({ code: 1006 }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(FakeSocket.instances).toHaveLength(2);
    cleanup();
    expect(FakeSocket.instances[1].readyState).toBe(3);
  });

  it("shows the not-a-Claude-session reason when the server closes with 4409", () => {
    act(() => sock().onclose?.({ code: 4409 }));
    expect(screen.getByText("This tab is not a Claude session.")).toBeTruthy();
    expect(FakeSocket.instances).toHaveLength(1);
  });
});

describe("test card", () => {
  const summary = (extra: Partial<NonNullable<NonNullable<ChatItem["tool"]>["test"]>> = {}) => ({ framework: "pytest", passed: 3, failed: 0, skipped: 0, errors: 0, line: "3 passed in 0.1s", failures: [], ...extra });
  const testTool = (id: string, test: ReturnType<typeof summary>, command = "pytest -q") => tool(id, "done", { name: "Bash", detail: command, command, test });
  const rerun = () => screen.getByRole("button", { name: "Rerun" }) as HTMLButtonElement;

  it("shows passed with its word and symbol", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [testTool("t1", summary())] });
    expect(screen.getByText("✓ Tests passed: 3 passed in 0.1s")).toBeTruthy();
    expect(screen.getByText("3 passed · 0 failed")).toBeTruthy();
  });

  it("shows failed with counts and only the first five failures", async () => {
    const failures = Array.from({ length: 7 }, (_, i) => ({ name: `test_${i}`, path: `tests/t${i}.py`, line: i + 1 }));
    await deliver(live());
    await deliver({ t: "reset", items: [testTool("t1", summary({ passed: 1, failed: 7, skipped: 2, line: "7 failed, 1 passed", failures }))] });
    expect(screen.getByText("✕ Tests failed: 7 failed, 1 passed")).toBeTruthy();
    expect(screen.getByText("1 passed · 7 failed · 2 skipped")).toBeTruthy();
    expect(screen.getByText("tests/t0.py:1 test_0")).toBeTruthy();
    expect(screen.getByText("tests/t4.py:5 test_4")).toBeTruthy();
    expect(screen.queryByText("tests/t5.py:6 test_5")).toBeNull();
    expect(screen.getByText("+2 more")).toBeTruthy();
  });

  it("counts errors with no failures as failed", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [testTool("t1", summary({ passed: 2, failed: 0, errors: 1, line: "2 passed, 1 error" }))] });
    expect(screen.getByText("✕ Tests failed: 2 passed, 1 error")).toBeTruthy();
    expect(screen.queryByText(/Tests passed/)).toBeNull();
  });

  it("has no card for a tool without a test summary", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [tool("t1", "done")] });
    expect(screen.queryByRole("button", { name: "Rerun" })).toBeNull();
  });

  it("sends Rerun through the chat's tracked submit path and shows a pending bubble", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [testTool("t1", summary())] });
    fireEvent.click(rerun());
    await flush();
    expect(inputs()).toEqual([{ data: "Run the tests again with: pytest -q", submit: true }]);
    expect(screen.getByText("Run the tests again with: pytest -q", { selector: ".chat-pending-text" })).toBeTruthy();
    expect(screen.getByText("Sending…")).toBeTruthy();
  });

  it("adds a second pending bubble when a composer message is already pending and keeps the first until its own item arrives", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [testTool("t1", summary()), item("u0", "user", "earlier", { origin: "typed" })] });
    type("my note");
    enter();
    await flush();
    fireEvent.click(rerun());
    await flush();
    expect(screen.getAllByText("Sending…")).toHaveLength(2);
    await deliver({ t: "items", items: [item("u1", "user", "my note", { origin: "typed" })] });
    expect(screen.getAllByText("Sending…")).toHaveLength(1);
    expect(screen.queryByText("my note", { selector: ".chat-pending-text" })).toBeNull();
    expect(screen.getByText("Run the tests again with: pytest -q", { selector: ".chat-pending-text" })).toBeTruthy();
    await deliver({ t: "items", items: [item("u2", "user", "Run the tests again with: pytest -q", { origin: "typed" })] });
    expect(screen.queryByText("Sending…")).toBeNull();
  });

  it("cuts the rerun command to 1,000 characters", async () => {
    const command = `pytest ${"x".repeat(1500)}`;
    await deliver(live());
    await deliver({ t: "reset", items: [testTool("t1", summary(), command)] });
    fireEvent.click(rerun());
    await flush();
    expect(inputs()).toEqual([{ data: `Run the tests again with: ${command.slice(0, 1000)}`, submit: true }]);
  });

  it("disables Rerun while attention is set and enables it again after", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [testTool("t1", summary())] });
    await deliver(live({ attention: { type: "permission_prompt", message: "needs you", ts: "2026-11-17T10:00:00Z" } }));
    expect(rerun().disabled).toBe(true);
    fireEvent.click(rerun());
    await flush();
    expect(inputs()).toEqual([]);
    await deliver(live({ attention: null }));
    expect(rerun().disabled).toBe(false);
  });
});

describe("quote, fold and group", () => {
  const read = (id: string, detail = "a.ts") => tool(id, "done", { name: "Read", detail });
  const groupHead = () => screen.getByRole("button", { name: /tool calls/ });

  it("shows Quote for a selection inside an assistant bubble and inserts it with > prefixes", async () => {
    const inserted: string[] = [];
    const off = on("composer:insert", ({ text }) => inserted.push(text));
    await deliver(live());
    await deliver({ t: "reset", items: [item("a1", "assistant", "first line\nsecond line")] });
    const bubble = document.querySelector('[data-item="a1"]') as HTMLElement;
    const sel = { isCollapsed: false, toString: () => "first line\nsecond line", anchorNode: bubble, focusNode: bubble, rangeCount: 0, removeAllRanges: vi.fn() };
    vi.spyOn(window, "getSelection").mockReturnValue(sel as unknown as Selection);
    fireEvent.mouseUp(screen.getByRole("log"));
    fireEvent.click(screen.getByRole("button", { name: "Quote" }));
    expect(inserted).toEqual(["> first line\n> second line\n\n"]);
    expect(screen.queryByRole("button", { name: "Quote" })).toBeNull();
    off();
    vi.restoreAllMocks();
  });

  it("does not show Quote for a selection in a user bubble", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [item("u1", "user", "mine", { origin: "typed" })] });
    const bubble = document.querySelector('[data-item="u1"]') as HTMLElement;
    vi.spyOn(window, "getSelection").mockReturnValue({ isCollapsed: false, toString: () => "mine", anchorNode: bubble, focusNode: bubble, rangeCount: 0 } as unknown as Selection);
    fireEvent.mouseUp(screen.getByRole("log"));
    expect(screen.queryByRole("button", { name: "Quote" })).toBeNull();
    vi.restoreAllMocks();
  });

  it("hides Quote on scroll", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [item("a1", "assistant", "text")] });
    const bubble = document.querySelector('[data-item="a1"]') as HTMLElement;
    vi.spyOn(window, "getSelection").mockReturnValue({ isCollapsed: false, toString: () => "text", anchorNode: bubble, focusNode: bubble, rangeCount: 0 } as unknown as Selection);
    fireEvent.mouseUp(screen.getByRole("log"));
    expect(screen.getByRole("button", { name: "Quote" })).toBeTruthy();
    fireEvent.scroll(screen.getByRole("log"));
    expect(screen.queryByRole("button", { name: "Quote" })).toBeNull();
    vi.restoreAllMocks();
  });

  it("folds a user message over 12 lines behind Show more", async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
    await deliver(live());
    await deliver({ t: "reset", items: [item("u1", "user", lines, { origin: "typed" }), item("u2", "user", "short", { origin: "typed" })] });
    expect(document.querySelectorAll(".chat-fold")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(document.querySelector(".chat-fold")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(document.querySelectorAll(".chat-fold")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Show (more|less)$/ })).toHaveLength(1);
  });

  it("collapses four Read rows into one group row and expands it on click", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [read("t1"), read("t2"), read("t3"), tool("t4", "done", { name: "Grep" })] });
    expect(groupHead().textContent).toBe("✓ 4 tool calls (Read, Grep)");
    expect(document.querySelector('[data-item="t1"]')).toBeNull();
    fireEvent.click(groupHead());
    expect(document.querySelectorAll(".chat-tool")).toHaveLength(4);
    fireEvent.click(groupHead());
    expect(document.querySelectorAll(".chat-tool")).toHaveLength(0);
  });

  it("keeps two tool rows and a run broken by an Edit as separate rows", async () => {
    const hunk = { old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines: ["-a", "+b"] };
    await deliver(live());
    await deliver({
      t: "reset",
      items: [read("t1"), read("t2"), tool("t3", "done", { name: "Edit", path: "a.ts", hunks: [hunk] }), read("t4"), read("t5")],
    });
    expect(screen.queryByRole("button", { name: /tool calls/ })).toBeNull();
    expect(document.querySelectorAll(".chat-tool")).toHaveLength(5);
  });

  it("does not group running, created or test tools", async () => {
    await deliver(live());
    await deliver({ t: "reset", items: [read("t1"), read("t2"), tool("t3", "running"), read("t4"), tool("t5", "done", { created: true })] });
    expect(screen.queryByRole("button", { name: /tool calls/ })).toBeNull();
  });
});
