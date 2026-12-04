import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChanges } from "@/chat/changes";
import { ChatView } from "@/chat/ChatView";
import { usePicked } from "@/chat/pick";
import { EMPTY_SLICE, useChat } from "@/chat/store";
import type { ChatItem, ChatState } from "@/chat/types";
import { Workbench } from "@/components/Workbench";
import { setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import type { TerminalInfo } from "@/lib/types";
import { useApp, type ViewId } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { HomeColumn } from "@/views/HomeColumn";
import { VIEWS } from "@/views/registry";
import { axeViolations, installHarness, renderView } from "./a11y";
import { chatSetup, editNotes, FakeApi, live, pytestRun, snapshot, tool } from "./chatharness";

const a11yCss = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "styles", "a11y.css"), "utf8").replace(/\r/g, "");

vi.mock("@/terminal/XTermView", () => ({ XTermView: () => null }));

const KNOWN: Partial<Record<ViewId | "shell", string[]>> = {};

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

const unexpected = (key: ViewId | "shell", found: { id: string }[]) => found.map((v) => v.id).filter((id) => !(KNOWN[key] ?? []).includes(id));

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("axe harness", () => {
  it("axe reports a button without a name", async () => {
    const { container } = render(
      <div>
        <button type="button" />
        <button type="button">Save</button>
      </div>,
    );
    const found = await axeViolations(container);
    expect(found.map((v) => v.id)).toEqual(["button-name"]);
    expect(found[0].targets).toHaveLength(1);
  });

  it("runs one axe call at a time", async () => {
    const { container } = render(<button type="button" />);
    const both = await Promise.all([axeViolations(container), axeViolations(container)]);
    expect(both.map((r) => r.map((v) => v.id))).toEqual([["button-name"], ["button-name"]]);
  });

  it.each(VIEWS.map((v) => v.id))(
    "axe finds no new violations on %s",
    async (id) => {
      const { container } = renderView(id);
      await settle();
      expect(unexpected(id, await axeViolations(container))).toEqual([]);
    },
    30_000,
  );

  it(
    "axe finds no new violations in the shell",
    async () => {
      installHarness();
      useApp.setState({ slug: "demo", view: "chat", openTask: null, toolsOpen: false, palette: null });
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <Workbench />
        </QueryClientProvider>,
      );
      await settle();
      expect(unexpected("shell", await axeViolations(container))).toEqual([]);
    },
    30_000,
  );
});

const TS = "2026-12-02T19:08:10Z";
const RUNNING: Partial<ChatState> = { state: "running", connected: true };
const user: ChatItem = { id: "u1", kind: "user", text: "Fix the login bug", ts: TS };
const request = (id: string, info: NonNullable<ChatItem["request"]>): ChatItem => ({ id, kind: "request", ts: TS, request: info });
const todo = (content: string, status: string, activeForm: string) => ({ content, status, activeForm });
const QUESTIONS = [
  { question: "Which database?", header: "Database", multiSelect: false, options: [{ label: "SQLite", description: "File based" }, { label: "Postgres" }] },
  { question: "Which extras?", header: "Extras", multiSelect: true, options: [{ label: "Auth" }, { label: "Cache" }] },
];

interface ChatCase {
  name: string;
  items: ChatItem[];
  state?: Partial<ChatState>;
  after?: () => void | Promise<void>;
}

const openAll = (name: RegExp) => () => {
  for (const b of screen.getAllByRole("button", { name })) fireEvent.click(b);
};

const CHAT_CASES: ChatCase[] = [
  { name: "empty", items: [] },
  { name: "streaming", items: [user, { id: "a1", kind: "assistant", text: "Looking at **the login** form", streaming: true }], state: RUNNING, after: () => live([{ seq: 2, type: "delta", id: "a1", text: " now" }]) },
  { name: "Working row", items: [user, tool("Edit", { detail: "src/app.py", status: "running" })], state: RUNNING },
  {
    name: "switcher with a subagent selected",
    items: [user, tool("Agent", { status: "running", input: { subagent_type: "intern", description: "Intern: run echo" } }, { id: "toolu_a1" })],
    state: RUNNING,
    after: () => void act(() => usePicked.getState().pick("demo", "toolu_a1")),
  },
  {
    name: "checklist",
    items: [user, tool("TodoWrite", { input: { todos: [todo("Read the plan", "completed", "Reading"), todo("Run the checks", "in_progress", "Running the checks"), todo("Report", "pending", "Reporting")] } })],
    state: RUNNING,
    after: openAll(/Tasks:/),
  },
  { name: "work log open", items: [user, tool("Read", { detail: "README.md" }), tool("Read", { detail: "notes.txt" }), tool("Glob", { detail: "*.md" })], after: openAll(/Used 3 tools/) },
  { name: "diff", items: [user, editNotes()] },
  {
    name: "diff with Show all",
    items: [user, editNotes({ hunks: [{ old_start: 1, old_lines: 0, new_start: 1, new_lines: 40, lines: Array.from({ length: 40 }, (_, i) => `+line ${i}`) }] })],
    after: () => void fireEvent.click(screen.getByRole("button", { name: "Show all 40 lines" })),
  },
  { name: "Changes panel", items: [user, editNotes()], after: () => void act(() => useChanges.getState().setOpen("demo", true)) },
  { name: "test card", items: [user, pytestRun()] },
  {
    name: "approval card",
    items: [
      user,
      tool("Bash", { detail: "npm install", status: "running" }, { id: "toolu_ask" }),
      request("a1", { kind: "ask", rid: "ra1", tool_use_id: "toolu_ask", tool: "Bash", detail: "npm install", reason: "Claude Code is asking for permission.", state: "pending" }),
    ],
    state: { state: "waiting", connected: true },
  },
  {
    name: "approval receipt",
    items: [
      user,
      tool("Bash", { detail: "npm install", command: "npm install", status: "done" }, { id: "toolu_done" }),
      request("a2", { kind: "ask", rid: "ra2", tool_use_id: "toolu_done", tool: "Bash", detail: "npm install", state: "answered", answer: { decision: "allow" } }),
    ],
  },
  { name: "live status waiting", items: [user], state: { state: "waiting", connected: true } },
  {
    name: "PR card",
    items: [
      user,
      tool("Bash", {
        detail: "gh pr create",
        command: 'gh pr create --title "Fix login" --base main --head fix/login',
        output: "https://github.com/acme/app/pull/42",
      }),
    ],
    after: () => void expect(screen.getByRole("button", { name: /pull request #42/ })).toBeTruthy(),
  },
  {
    name: "plan card",
    items: [user, request("p1", { kind: "plan", rid: "rp1", plan: "# Plan\n\n1. Add the table\n2. Add tests", state: "pending" })],
    state: { state: "waiting", connected: true },
  },
  { name: "question panel", items: [user, request("q1", { kind: "question", rid: "rq1", questions: QUESTIONS, state: "pending" })], state: { state: "waiting", connected: true } },
  {
    name: "queued list",
    items: [user],
    state: { ...RUNNING, queued: [{ id: "user:1", text: "first follow-up" }, { id: "user:2", text: "second follow-up" }] },
  },
  {
    name: "banner stack",
    items: [user],
    state: { state: "error", error: "Claude crashed", billing: { kind: "extra_usage", text: "This turn used extra usage." }, restart_after_turn: true, mode: "bypassPermissions" },
  },
  {
    name: "Stopped",
    items: [user],
    state: RUNNING,
    after: async () => {
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Stop" })));
      live([{ seq: 2, type: "state", state: { state: "idle", connected: false } }]);
    },
  },
  { name: "error", items: [user], state: { state: "error", error: "Claude crashed" } },
  { name: "Force stop", items: [user], state: { state: "error", error: "Claude crashed", force_stop: true } },
];

const shell = (id: string): TerminalInfo => ({ id, workspace: "demo", kind: "shell", title: "Shell", argv: ["sh"], rows: 24, cols: 80, created: 0, alive: true, exit_code: null, error: "", remote_control: false });

class ShellApi extends FakeApi {
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET" && path.endsWith("/terminals")) return [shell("sh1"), shell("sh2")] as T;
    return super.request<T>(method, path, body);
  }
}

describe("axe on the chat", () => {
  beforeEach(() => {
    chatSetup();
    useApp.setState({ slug: "demo", view: "chat", panelMode: "right" });
  });

  it.each(CHAT_CASES)(
    "finds no violations: $name",
    async ({ items, state, after }) => {
      const { container } = render(<ChatView slug="demo" visible />);
      await snapshot(items, state);
      await after?.();
      expect(await axeViolations(container)).toEqual([]);
    },
    30_000,
  );

  it(
    "finds no violations with the header and the shell drawer open",
    async () => {
      setApi(new ShellApi());
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <TerminalPanel slug="demo" visible />
        </QueryClientProvider>,
      );
      await snapshot([user, { id: "a1", kind: "assistant", text: "Done." }], { state: "idle", title: "Fix the login bug", chat_id: "aaaabbbbcccc", queued: [{ id: "user:1", text: "next" }] });
      await settle();
      expect(await axeViolations(container)).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "More" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Show shells (2)" }));
      await settle();
      expect(screen.getByRole("separator", { name: "Resize shells" })).toBeTruthy();
      expect(screen.getAllByRole("tab")).toHaveLength(2);
      expect(await axeViolations(container)).toEqual([]);
    },
    30_000,
  );

  it(
    "finds no violations with the context popover open",
    async () => {
      setApi(new ShellApi());
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <TerminalPanel slug="demo" visible />
        </QueryClientProvider>,
      );
      await snapshot([user], { state: "idle", title: "Fix the login bug", chat_id: "aaaabbbbcccc", context: { used: 120_000 } });
      await settle();
      fireEvent.click(screen.getByTitle("Context and usage"));
      await settle();
      expect(screen.getByRole("dialog", { name: "Usage" })).toBeTruthy();
      expect(await axeViolations(container)).toEqual([]);
    },
    30_000,
  );

  it(
    "finds no violations with the mode wheel open",
    async () => {
      const { container } = render(<ChatView slug="demo" visible />);
      await snapshot([user], { mode: "default", connected: true });
      fireEvent.click(screen.getByRole("button", { name: "Mode: Default" }));
      expect(screen.getByRole("radiogroup", { name: "Permission mode" })).toBeTruthy();
      expect(await axeViolations(container)).toEqual([]);
    },
    30_000,
  );
});

const seedChat = (list: ChatItem[]) =>
  act(() => {
    useChat.setState({
      chats: { demo: { ...EMPTY_SLICE, items: Object.fromEntries(list.map((i) => [i.id, i])), order: list.map((i) => i.id), synced: true } },
    });
  });

describe("axe on the session panel and the workbench", () => {
  beforeEach(() => {
    installHarness();
    useChat.setState({ chats: {} });
    usePicked.setState({ ids: {} });
    useApp.setState({ slug: "demo", view: "chat", panelMode: "right", openTask: null, toolsOpen: false, palette: null, sessionPanel: true });
  });

  it(
    "finds no violations in the session panel with every section",
    async () => {
      seedChat([
        user,
        tool("Agent", { status: "running", input: { subagent_type: "intern", description: "Intern: run echo" } }, { id: "toolu_a1" }),
        tool("TodoWrite", { input: { todos: [todo("Read the plan", "completed", "Reading"), todo("Run the checks", "in_progress", "Running the checks")] } }),
        editNotes(),
      ]);
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <HomeColumn />
        </QueryClientProvider>,
      );
      await settle();
      for (const name of ["Team", "Plan", "Notes", "Shells", "Changed files"]) expect(screen.getByRole("heading", { name })).toBeTruthy();
      expect(await axeViolations(container)).toEqual([]);
    },
    30_000,
  );

  it(
    "finds no violations in the workbench with the session panel collapsed",
    async () => {
      useApp.setState({ sessionPanel: false });
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <Workbench />
        </QueryClientProvider>,
      );
      await settle();
      expect(await axeViolations(container)).toEqual([]);
    },
    30_000,
  );
});

function blocks(css: string, at: string): string[] {
  const out: string[] = [];
  for (let i = css.indexOf(at); i >= 0; i = css.indexOf(at, i + 1)) {
    let depth = 0;
    let j = css.indexOf("{", i);
    const start = j;
    for (; j < css.length; j++) {
      if (css[j] === "{") depth++;
      if (css[j] === "}" && --depth === 0) break;
    }
    out.push(css.slice(start + 1, j));
  }
  return out;
}

const selectors = (body: string) => [...body.matchAll(/([^{}]+)\{/g)].map(([, s]) => s.trim());

describe("a11y.css", () => {
  it("draws a 2px focus ring in the accent colour", () => {
    expect(a11yCss).toMatch(/:focus-visible\s*\{\s*outline:\s*2px solid var\(--accent\);\s*outline-offset:\s*2px;/);
  });

  it("reduced motion rules yield to Motion: full", () => {
    const media = blocks(a11yCss, "@media (prefers-reduced-motion: reduce)");
    expect(media.length).toBeGreaterThan(0);
    for (const sel of media.flatMap(selectors).flatMap((s) => s.split(","))) expect(sel.trim()).toMatch(/^:root:not\(\[data-motion="full"\]\)\s/);
  });

  it("every reduced motion rule also applies under data-motion reduce", () => {
    const guarded = blocks(a11yCss, "@media (prefers-reduced-motion: reduce)")
      .flatMap(selectors)
      .flatMap((s) => s.split(","))
      .map((s) => s.trim().replace(/^:root:not\(\[data-motion="full"\]\)\s+/, ""));
    for (const sel of guarded) expect(a11yCss).toContain(`:root[data-motion="reduce"] ${sel}`);
  });

  it("uses forced-color-adjust none nowhere", () => {
    const uses = [...a11yCss.matchAll(/([^{}]+)\{[^}]*forced-color-adjust:\s*none/g)].map(([, s]) => s.trim());
    expect(uses).toEqual([]);
  });
});
