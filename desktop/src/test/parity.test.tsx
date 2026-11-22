import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalWatcher } from "@/components/ApprovalWatcher";
import { ApiClient, setApi } from "@/lib/api";
import type { ChatItem, PatchHunk } from "@/lib/chat";
import { useChatClaims } from "@/lib/chat";
import { queryClient } from "@/lib/queries";
import type { Approval, ClaudeUsage, TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { ChatView } from "@/terminal/ChatView";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { UsageBar } from "@/terminal/UsageBar";
import { isAlt, SCREEN_NAMES, screenRows, screenText } from "./screenFixtures";

const mocks = vi.hoisted(() => ({
  exits: new Map<string, (code: number) => void>(),
  term: { handler: null as null | ((e: unknown) => boolean), selection: "", written: [] as string[] },
}));

vi.mock("@/lib/chime", () => ({ playApproval: vi.fn(), playPromptFinished: vi.fn(), unlockAudio: vi.fn() }));
vi.mock("@/lib/notify", () => ({ notify: vi.fn() }));
vi.mock("@/terminal/XTermView", () => ({
  XTermView: (p: { sessionId: string; onExit: (code: number) => void }) => {
    mocks.exits.set(p.sessionId, p.onExit);
    return null;
  },
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    options: Record<string, unknown> = {};
    unicode = { activeVersion: "" };
    loadAddon() {}
    open() {}
    write() {}
    reset() {}
    onData() {
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    attachCustomKeyEventHandler(h: (e: unknown) => boolean) {
      mocks.term.handler = h;
    }
    hasSelection() {
      return mocks.term.selection !== "";
    }
    getSelection() {
      return mocks.term.selection;
    }
    clearSelection() {
      mocks.term.selection = "";
    }
    paste() {}
    clear() {}
    focus() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }));
vi.mock("@xterm/addon-unicode11", () => ({ Unicode11Addon: class {} }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));

const SESSION = "3c6d66d1-531d-4b1e-8117-a9001c12c568";
const PREFIX = "3c6d66d1";
const NOW = Date.UTC(2026, 10, 13, 12, 0, 0);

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

const command = (name: string, description: string, source = "built-in", hint = "") => ({ name, description, hint, source });

const info = (id: string, alive = true): TerminalInfo => ({
  id,
  workspace: "demo",
  kind: "manager",
  title: "Claude",
  argv: ["claude"],
  rows: 24,
  cols: 80,
  created: 0,
  alive,
  exit_code: alive ? null : 1,
  error: "",
  remote_control: false,
});

const approval = (n: number, extra: Partial<Approval> = {}): Approval => ({
  id: `20260101T00000${n}-aaaaa${n}`,
  agent: "manager",
  tool: "Bash",
  detail: `rm -rf build${n}`,
  reason: "Claude Code is asking for permission.",
  summary: "Deletes files or folders.",
  risk: "high",
  task: null,
  session: PREFIX,
  ...extra,
});

const usage = (fiveHour: number): ClaudeUsage => ({
  v: 1,
  term: "mgr",
  received_at: NOW / 1000 - 5,
  session_id: "abc",
  version: "2.1.330",
  model: { id: "claude-opus-5-5", display_name: "Opus" },
  effort: { level: "high" },
  context_window: { used_percentage: 8, context_window_size: 200000, total_input_tokens: 15500, total_output_tokens: 1200 },
  cost: { total_cost_usd: 0.01, total_duration_ms: 45000, total_api_duration_ms: 2300, total_lines_added: 1, total_lines_removed: 0 },
  exceeds_200k_tokens: false,
  rate_limits: { five_hour: { used_percentage: fiveHour, resets_at: NOW / 1000 + 2 * 3600 } },
});

class FakeApi extends ApiClient {
  posts: { path: string; body: unknown }[] = [];
  commands = [command("clear", "Clear the conversation"), command("compact", "Summarize the conversation"), command("config", "Open settings"), command("deploy-check", "Check the release", "project", "[env]")];
  findReply = ["src/app.py", "src/main.py"];
  served: Approval[] = [];
  terminals: TerminalInfo[] = [info("mgr")];
  creates: Record<string, unknown>[] = [];
  usage: ClaudeUsage | null = null;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET") {
      if (path.endsWith("/commands")) return { commands: this.commands, truncated: false } as T;
      if (path.includes("/files/find")) return { paths: this.findReply, truncated: false } as T;
      if (path.includes("/approvals")) return structuredClone(this.served) as T;
      if (path.endsWith("/terminals")) return this.terminals as T;
      if (path.includes("/statusline")) return { usage: this.usage } as T;
      return {} as T;
    }
    if (path.endsWith("/terminals")) {
      this.creates.push(body as Record<string, unknown>);
      return info("new") as T;
    }
    this.posts.push({ path, body });
    if (path.includes("/approvals/")) this.served = this.served.filter((a) => a.id !== path.split("/").pop());
    return { message: "Done." } as T;
  }
}

let fake: FakeApi;

const sock = () => FakeSocket.instances.find((s) => s.url.includes("/chat")) ?? FakeSocket.instances[0];
const deliver = (msg: unknown) => act(() => sock().deliver(msg));
const live = (extra: Record<string, unknown> = {}) => ({ t: "state", state: "live", session_id: SESSION, busy: false, attention: null, reason: "", ...extra });
const box = () => screen.getByRole("textbox", { name: "Message Claude" }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(box(), { key: k, ...init });
const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const inputs = () => fake.posts.filter((p) => p.path === "/api/terminals/s1/input").map((p) => p.body as { data: string; submit?: boolean });

function useFakes() {
  beforeEach(() => {
    vi.useFakeTimers();
    queryClient.clear();
    fake = new FakeApi();
    setApi(fake);
    FakeSocket.instances = [];
    mocks.exits.clear();
    mocks.term.handler = null;
    mocks.term.selection = "";
    useChatClaims.setState({ ids: {} });
    useApp.setState({ slug: "demo", panelMode: "right", claudeView: "chat", drafts: {}, promptHistory: {} });
    vi.stubGlobal("WebSocket", FakeSocket);
  });
  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
}

async function mountChat() {
  render(<ChatView sid="s1" slug="demo" onShowTerminal={() => {}} />);
  await deliver(live());
}

describe("screen fixtures", () => {
  const PLAN_NAMES = [
    "alt-fullscreen", "alt-transcript", "busy", "busy-compact", "dialog-generic", "dialog-model", "dialog-permission", "dialog-plan",
    "dialog-question", "dialog-resume", "dialog-rewind", "mode-accept", "mode-auto", "mode-bypass", "mode-plan", "prompt", "reply-quotes-hint",
    "subagents", "todo", "writing",
  ];

  it("loads every fixture the plan names", () => {
    expect(SCREEN_NAMES).toEqual(PLAN_NAMES);
    for (const name of SCREEN_NAMES) expect(screenText(name).trim().length).toBeGreaterThan(0);
  });

  it("only the alt fixtures use the alternate buffer", () => {
    expect(SCREEN_NAMES.filter(isAlt)).toEqual(["alt-fullscreen", "alt-transcript"]);
  });

  it("reply-quotes-hint quotes a dialog hint above a live input box", () => {
    const rows = screenRows("reply-quotes-hint");
    const box = rows.findIndex((r) => r.startsWith("╭"));
    expect(rows.findIndex((r) => r.includes("Enter to confirm"))).toBeLessThan(box);
    expect(rows.at(-1)).toContain("? for shortcuts");
  });

  it("each confirmed hint appears on the fixture that stands for it", () => {
    expect(screenText("busy")).toContain("esc to interrupt");
    expect(screenText("prompt")).toContain("? for shortcuts");
    expect(screenText("mode-accept")).toContain("accept edits on");
    expect(screenText("mode-plan")).toContain("plan mode on");
    expect(screenText("mode-auto")).toContain("auto mode on");
    expect(screenText("dialog-permission")).toContain("Do you want to proceed?");
    expect(screenText("dialog-plan")).toContain("Would you like to proceed?");
    expect(screenText("dialog-model")).toContain("Esc to cancel");
  });
});

describe("composer and picker parity", () => {
  useFakes();

  it("P04 a project command is listed and sent as raw keys", async () => {
    await mountChat();
    type("/dep");
    await settle();
    const option = screen.getByRole("option");
    expect(option.textContent).toContain("/deploy-check");
    expect(option.textContent).toContain("(project)");
    key("Enter");
    expect(box().value).toBe("/deploy-check ");
    type("/deploy-check");
    await settle();
    key("Enter");
    await settle();
    expect(inputs()).toEqual([{ data: "/deploy-check" }, { data: "\r" }]);
  });

  it("P30 a command counts only at the start of a message", async () => {
    await mountChat();
    type("see /help");
    await settle();
    expect(screen.queryByRole("listbox")).toBeNull();
    key("Enter");
    await settle();
    expect(inputs()).toEqual([{ data: "see /help", submit: true }]);
  });

  it("P31 Enter sends and Shift+Enter does not", async () => {
    await mountChat();
    type("hello");
    key("Enter", { shiftKey: true });
    await settle();
    expect(inputs()).toEqual([]);
    expect(box().value).toBe("hello");
    key("Enter");
    await settle();
    expect(inputs()).toEqual([{ data: "hello", submit: true }]);
    expect(box().value).toBe("");
  });

  it("P45 an unsent draft survives a remount", async () => {
    await mountChat();
    type("half written");
    await settle(400);
    cleanup();
    FakeSocket.instances = [];
    await mountChat();
    expect(box().value).toBe("half written");
  });

  it("P47 Up and Down walk the prompt history and Down returns to the draft", async () => {
    await mountChat();
    for (const text of ["first", "second"]) {
      type(text);
      key("Enter");
      await settle();
    }
    type("draft");
    box().setSelectionRange(0, 0);
    key("ArrowUp");
    expect(box().value).toBe("second");
    key("ArrowUp");
    expect(box().value).toBe("first");
    key("ArrowDown");
    expect(box().value).toBe("second");
    key("ArrowDown");
    expect(box().value).toBe("draft");
  });

  it("P48 Tab completes a command and a file", async () => {
    await mountChat();
    type("/co");
    await settle();
    key("Tab");
    expect(box().value).toBe("/compact ");
    type("open @sr");
    await settle(150);
    key("Tab");
    expect(box().value).toBe("open @src/app.py ");
  });

  it("P54 an @ mention lists workspace files and a click inserts the path", async () => {
    await mountChat();
    type("@sr");
    await settle(150);
    const list = screen.getByRole("listbox", { name: "Files in this workspace" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["src/app.py", "src/main.py"]);
    fireEvent.click(screen.getByRole("option", { name: "src/main.py" }));
    expect(box().value).toBe("@src/main.py ");
  });

  it("P60 @ completes mid-prompt and / does not", async () => {
    await mountChat();
    type("please read @sr");
    await settle(150);
    expect(screen.getByRole("listbox", { name: "Files in this workspace" })).toBeTruthy();
    type("please run /co");
    await settle(150);
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("chat output parity", () => {
  useFakes();

  const hunk: PatchHunk = { old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines: ["-old line", "+new line"] };
  const toolItem = (id: string, name: string, extra: Partial<NonNullable<ChatItem["tool"]>>): ChatItem => ({
    id,
    kind: "tool",
    ts: new Date().toISOString(),
    text: "",
    tool: { name, detail: "", input: "", status: "done", output: "", path: "", created: false, hunks: [], test: null, command: "", ...extra },
  });

  it("P81 a tool result shows its output and an edit shows its diff", async () => {
    await mountChat();
    await deliver({
      t: "reset",
      items: [toolItem("b1", "Bash", { detail: "ls", output: "README.md" }), toolItem("e1", "Edit", { detail: "src/a.py", path: "src/a.py", hunks: [hunk] })],
    });
    fireEvent.click(screen.getByRole("button", { name: /Bash/ }));
    expect(screen.getByText("README.md")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Changes loaded in this chat/ }));
    expect(screen.getByText("src/a.py", { selector: ".chat-change-path" })).toBeTruthy();
    expect(screen.getByText("new line")).toBeTruthy();
  });

  it("P62 a tool permission prompt shows as an approval card and Approve posts the decision", async () => {
    fake.served = [approval(1)];
    render(
      <QueryClientProvider client={queryClient}>
        <ApprovalWatcher />
        <ChatView sid="mgr" slug="demo" visible onShowTerminal={() => {}} />
      </QueryClientProvider>,
    );
    await settle(20);
    await deliver(live());
    await settle(20);
    await settle(1000);
    const card = document.querySelector(".chat-approval") as HTMLElement;
    expect(within(card).getByText("rm -rf build1")).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
    });
    await settle(10);
    expect(fake.posts).toEqual([{ path: `/api/ws/demo/approvals/${approval(1).id}`, body: { decision: "approve", always: false } }]);
  });
});

describe("usage and limit parity", () => {
  useFakes();

  it("P73 a full rate-limit window reads limit reached in words", async () => {
    vi.setSystemTime(NOW);
    fake.usage = usage(100);
    render(
      <QueryClientProvider client={queryClient}>
        <UsageBar slug="demo" term="mgr" />
      </QueryClientProvider>,
    );
    await settle(40);
    expect(screen.getByText(/5h 100%/).textContent).toContain("! limit reached");
  });
});

describe("session parity", () => {
  useFakes();

  async function exitedPanel() {
    render(<TerminalPanel slug="demo" visible />);
    await settle(20);
    await act(async () => mocks.exits.get("mgr")?.(1));
  }

  it("P85 the exit card names the exit code", async () => {
    await exitedPanel();
    expect(screen.getByText("Claude exited (code 1)")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Resume chat/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New chat" })).toBeTruthy();
  });

  it("P84 Resume chat restarts the last conversation and New chat starts a fresh one", async () => {
    await exitedPanel();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Resume chat/ }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fake.creates.at(-1)).toMatchObject({ kind: "manager", replace: true, fresh: false });
    await act(async () => mocks.exits.get("new")?.(0));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "New chat" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fake.creates.at(-1)).toMatchObject({ kind: "manager", replace: true, fresh: true });
  });
});

describe("terminal key parity", () => {
  useFakes();

  it("P34 Ctrl+C with a selection copies it and sends nothing to Claude", async () => {
    const { XTermView } = await vi.importActual<typeof import("@/terminal/XTermView")>("@/terminal/XTermView");
    const write = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: write, readText: async () => "" } });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => (cb(), 1));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    const handler = mocks.term.handler!;
    const press = () => handler({ type: "keydown", key: "c", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, preventDefault() {} });
    mocks.term.selection = "picked text";
    expect(press()).toBe(false);
    expect(write).toHaveBeenCalledWith("picked text");
    expect(FakeSocket.instances.flatMap((s) => s.sent)).toEqual([]);
    expect(fake.posts).toEqual([]);
    expect(press()).toBe(true);
  });
});
