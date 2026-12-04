import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatView } from "@/chat/ChatView";
import { claimKey, useChatClaims } from "@/chat/claims";
import { CARD_GUARD_MS } from "@/chat/rows/RequestCard";
import type { ChatItem } from "@/chat/types";
import { ApprovalWatcher, alwaysLabel } from "@/components/ApprovalWatcher";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import type { Approval } from "@/lib/types";
import { useApp } from "@/store";
import { axeViolations } from "./a11y";
import { chatSetup, live, snapshot, tool } from "./chatharness";

vi.mock("@/lib/chime", () => ({ playApproval: vi.fn(), playPromptFinished: vi.fn(), unlockAudio: vi.fn() }));
vi.mock("@/lib/notify", () => ({ notify: vi.fn() }));

const SESSION = "3c6d66d1-531d-4b1e-8117-a9001c12c568";
const PREFIX = "3c6d66d1";

const posts: { path: string; body: unknown }[] = [];
let served: Approval[] = [];

class RequestApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "POST") {
      posts.push({ path, body });
      const hit = path.match(/\/approvals\/([^/]+)$/);
      if (hit) served = served.filter((a) => a.id !== hit[1]);
      return { message: "Done." } as T;
    }
    if (path.endsWith("/approvals")) return structuredClone(served) as T;
    return {} as T;
  }
}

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

const user = (): ChatItem => ({ id: "u1", kind: "user", text: "go", ts: "2026-12-02T19:08:10Z" });

const request = (id: string, request: NonNullable<ChatItem["request"]>): ChatItem => ({ id, kind: "request", ts: "2026-12-02T19:08:20Z", request });

const flush = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

const modal = () => screen.queryByRole("button", { name: "Later" });

const NEEDS = "manager needs your approval";

const card = () => screen.queryByRole("region", { name: NEEDS });

const Harness = ({ visible = true }: { visible?: boolean }) => (
  <QueryClientProvider client={queryClient}>
    <ApprovalWatcher />
    <ChatView slug="demo" visible={visible} />
  </QueryClientProvider>
);

async function open(items: ChatItem[], visible = true, state: Record<string, unknown> = {}) {
  const view = render(<Harness visible={visible} />);
  snapshot(items, { session_id: SESSION, state: "running", connected: true, ...state });
  await flush(20);
  return view;
}

const QUESTIONS = [
  { question: "Which database?", header: "Database", multiSelect: false, options: [{ label: "SQLite", description: "File based" }, { label: "Postgres" }] },
  { question: "Which extras?", header: "Extras", multiSelect: true, options: [{ label: "Auth" }, { label: "Cache" }, { label: "Logs" }] },
];

const pendingQuestion = (): ChatItem => request("q1", { kind: "question", rid: "rq1", questions: QUESTIONS, state: "pending" });
const pendingPlan = (): ChatItem => request("p1", { kind: "plan", rid: "rp1", plan: "# Plan\n\n1. Add the table\n2. Add tests", state: "pending" });
const pendingAsk = (toolUse = "toolu_ask"): ChatItem => request("a1", { kind: "ask", rid: "ra1", tool_use_id: toolUse, tool: "Bash", detail: "npm install", reason: "Claude Code is asking for permission.", state: "pending" });

beforeEach(() => {
  vi.useFakeTimers();
  chatSetup();
  posts.length = 0;
  served = [];
  setApi(new RequestApi());
  useChatClaims.setState({ ids: {} });
  useToasts.setState({ toasts: [] });
  useApp.setState({ slug: "demo", approvalChime: false });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("approvals in the chat", () => {
  it("shows a claimed approval inline as a region and not in the global modal", async () => {
    const bash = tool("Bash", { detail: "rm -rf build1", status: "running" });
    served = [approval(1, { tool_use_id: bash.id })];
    await open([user(), bash]);
    const region = card()!;
    expect(region).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Approve" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Deny" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: alwaysLabel(served[0]) })).toBeTruthy();
    expect(modal()).toBeNull();
    expect(document.querySelectorAll(".modal-backdrop")).toHaveLength(0);
    expect(Object.keys(useChatClaims.getState().ids)).toEqual([claimKey("demo", served[0].id)]);
  });

  it("opens a collapsed tool group so the inline card is visible", async () => {
    const read = tool("Read", { detail: "a.txt" });
    const bash = tool("Bash", { detail: "ls", status: "running" });
    served = [approval(1, { tool_use_id: bash.id })];
    await open([user(), read, bash]);
    expect(screen.getByRole("button", { name: /Used 2 tools/ }).getAttribute("aria-expanded")).toBe("true");
    expect(card()).toBeTruthy();
  });

  it("keeps the approval visible, after the group, when the group is collapsed", async () => {
    const bash = tool("Bash", { detail: "ls", status: "running" });
    served = [approval(1, { tool_use_id: bash.id })];
    await open([user(), bash]);
    const head = screen.getByRole("button", { name: /Used 1 tool/ });
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    const region = card()!;
    expect(region).toBeTruthy();
    expect(head.closest(".chat-tools")!.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows a hook approval without a tool use id at the end of the timeline", async () => {
    served = [approval(1)];
    await open([user(), { id: "a0", kind: "assistant", text: "Pushing." }]);
    const log = screen.getByRole("log");
    expect(within(log).getByRole("region", { name: NEEDS })).toBeTruthy();
    expect(log.querySelector(".chat-tool")).toBeNull();
    expect(modal()).toBeNull();
  });

  it("shows the command with a prompt, the summary, the reason and the wait time", async () => {
    vi.setSystemTime(new Date("2026-12-02T19:10:20Z"));
    served = [approval(1, { detail: "git push", ts: "2026-12-02T19:08:20Z" })];
    await open([user()]);
    const region = card()!;
    expect(within(region).getByText("git push", { selector: "pre" }).textContent).toBe("$ git push");
    expect(within(region).getByText("Deletes files or folders.")).toBeTruthy();
    expect(within(region).getByText("High risk")).toBeTruthy();
    expect(within(region).getByText("Claude Code is asking for permission.").getAttribute("title")).toBe("Claude Code is asking for permission.");
    expect(within(region).getByText("Waiting 2m")).toBeTruthy();
  });

  it("opens the Inbox from Open in Inbox", async () => {
    served = [approval(1)];
    await open([user()]);
    fireEvent.click(within(card()!).getByRole("button", { name: "Open in Inbox" }));
    expect(useApp.getState().view).toBe("inbox");
  });

  it("keeps the global modal when the chat is not visible and brings the card back when it is", async () => {
    served = [approval(1)];
    const view = await open([user()], false);
    expect(card()).toBeNull();
    expect(modal()).toBeTruthy();
    expect(useChatClaims.getState().ids).toEqual({});
    view.rerender(<Harness visible />);
    await flush(20);
    expect(card()).toBeTruthy();
    expect(modal()).toBeNull();
    view.rerender(<Harness visible={false} />);
    await flush(20);
    expect(card()).toBeNull();
    expect(modal()).toBeTruthy();
  });

  it("never claims an approval of another session or with no session", async () => {
    served = [approval(1, { session: "ffffffff" }), approval(2, { session: undefined })];
    await open([user()]);
    expect(card()).toBeNull();
    expect(useChatClaims.getState().ids).toEqual({});
    expect(modal()).toBeTruthy();
  });

  it("keys claims by workspace so another workspace keeps its modal", async () => {
    const a = approval(1);
    useChatClaims.getState().claim("owner", "other", [a.id]);
    served = [a];
    render(
      <QueryClientProvider client={queryClient}>
        <ApprovalWatcher />
      </QueryClientProvider>,
    );
    await flush(20);
    expect(modal()).toBeTruthy();
    act(() => useChatClaims.getState().claim("owner", "demo", [a.id]));
    await flush(10);
    expect(modal()).toBeNull();
    act(() => useChatClaims.getState().release("owner"));
    await flush(10);
    expect(modal()).toBeTruthy();
  });

  it("ignores clicks for one second, then posts approve, reject and always with the right body", async () => {
    const a = approval(1);
    for (const [name, decision, always] of [
      ["Approve", "approve", false],
      ["Deny", "reject", false],
      [alwaysLabel(a), "approve", true],
    ] as const) {
      served = [approval(1)];
      posts.length = 0;
      chatSetup();
      setApi(new RequestApi());
      const view = await open([user()]);
      const button = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
      expect(posts).toEqual([]);
      await flush(1000);
      expect(button.disabled).toBe(false);
      await act(async () => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      await flush(10);
      expect(posts).toEqual([{ path: `/api/ws/demo/approvals/${a.id}`, body: { decision, always } }]);
      view.unmount();
      queryClient.clear();
    }
  });

  it("does not answer on load or on a timer, and ignores y and n", async () => {
    served = [approval(1)];
    await open([user()]);
    await flush(10_000);
    for (const key of ["y", "n"]) fireEvent.keyDown(window, { key });
    await flush(10);
    expect(posts).toEqual([]);
  });

  it("returns focus to the composer after an answer", async () => {
    served = [approval(1)];
    await open([user()]);
    await flush(1000);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });
    await flush(10);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message to Claude" }));
  });

  it("toasts when a claimed approval closes without an answer", async () => {
    served = [approval(1)];
    await open([user()]);
    expect(card()).toBeTruthy();
    served = [];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["approvals", "demo"] });
    });
    await flush(10);
    expect(useToasts.getState().toasts.some((t) => t.title === "An approval closed")).toBe(true);
    expect(card()).toBeNull();
  });
});

describe("plan card", () => {
  it("renders the plan and posts allow on Approve", async () => {
    await open([user(), pendingPlan()], true, { state: "waiting" });
    expect(screen.getByRole("heading", { name: "Plan" })).toBeTruthy();
    expect(screen.getByText("Add the table")).toBeTruthy();
    await flush(1000);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await flush(10);
    expect(posts).toEqual([{ path: "/api/ws/demo/chat/respond", body: { request_id: "rp1", decision: "allow" } }]);
  });

  it("ignores clicks for one second after the card appears, then answers once", async () => {
    await open([user(), pendingPlan()], true, { state: "waiting" });
    const approve = screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement;
    const keep = screen.getByRole("button", { name: "Keep planning" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(keep.disabled).toBe(true);
    fireEvent.click(approve);
    fireEvent.click(keep);
    await flush(CARD_GUARD_MS / 2);
    fireEvent.click(approve);
    expect(posts).toEqual([]);
    await flush(CARD_GUARD_MS / 2);
    expect(approve.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(approve);
      fireEvent.click(approve);
    });
    await flush(10);
    expect(posts).toEqual([{ path: "/api/ws/demo/chat/respond", body: { request_id: "rp1", decision: "allow" } }]);
    expect(approve.disabled).toBe(true);
    fireEvent.click(keep);
    await flush(10);
    expect(posts).toHaveLength(1);
  });

  it("posts deny with the optional message on Keep planning", async () => {
    await open([user(), pendingPlan()], true, { state: "waiting" });
    await flush(1000);
    fireEvent.change(screen.getByRole("textbox", { name: /What should change/ }), { target: { value: "  Use SQLite  " } });
    fireEvent.click(screen.getByRole("button", { name: "Keep planning" }));
    await flush(10);
    expect(posts).toEqual([{ path: "/api/ws/demo/chat/respond", body: { request_id: "rp1", decision: "deny", message: "Use SQLite" } }]);
  });

  it("posts deny with no message when the field is empty", async () => {
    await open([user(), pendingPlan()], true, { state: "waiting" });
    await flush(1000);
    fireEvent.click(screen.getByRole("button", { name: "Keep planning" }));
    await flush(10);
    expect(posts).toEqual([{ path: "/api/ws/demo/chat/respond", body: { request_id: "rp1", decision: "deny" } }]);
  });

  it("shows the answer and no buttons once answered, with the plan behind a toggle", async () => {
    const done = request("p1", { kind: "plan", rid: "rp1", plan: "# Plan\n\nStep one", state: "answered", answer: { decision: "allow" } });
    await open([user(), done]);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByText("Approved")).toBeTruthy();
    const toggle = screen.getByRole("button", { name: /Plan/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getByText("Step one")).toBeTruthy();
  });
});

describe("question panel", () => {
  it("builds the answers object from radios, checkboxes and Other", async () => {
    await open([user(), pendingQuestion()], true, { state: "waiting" });
    const panel = screen.getByRole("region", { name: "Claude has a question" });
    const submit = within(panel).getByRole("button", { name: "Submit" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(within(panel).getByRole("radio", { name: /SQLite/ }));
    expect(submit.disabled).toBe(true);
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Logs" }));
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Auth" }));
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Other" }));
    expect(submit.disabled).toBe(false);
    fireEvent.change(within(panel).getByRole("textbox", { name: "Other answer: Which extras?" }), { target: { value: "Metrics" } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await flush(10);
    expect(posts).toEqual([
      { path: "/api/ws/demo/chat/respond", body: { request_id: "rq1", answers: { "Which database?": "SQLite", "Which extras?": "Auth, Logs, Metrics" } } },
    ]);
  });

  it("sends free text for a single-select Other and replaces the radio choice", async () => {
    const one = request("q2", { kind: "question", rid: "rq2", questions: [QUESTIONS[0]], state: "pending" });
    await open([user(), one], true, { state: "waiting" });
    fireEvent.click(screen.getByRole("radio", { name: /Postgres/ }));
    fireEvent.click(screen.getByRole("radio", { name: "Other" }));
    expect((screen.getByRole("radio", { name: /Postgres/ }) as HTMLInputElement).checked).toBe(false);
    fireEvent.change(screen.getByRole("textbox", { name: "Other answer: Which database?" }), { target: { value: "MySQL" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await flush(10);
    expect(posts).toEqual([{ path: "/api/ws/demo/chat/respond", body: { request_id: "rq2", answers: { "Which database?": "MySQL" } } }]);
  });

  it("moves focus to the panel when it opens and back to the composer when it closes", async () => {
    await open([user()], true, { state: "running" });
    expect(screen.queryByRole("region", { name: "Claude has a question" })).toBeNull();
    live([{ seq: 2, type: "upsert", item: pendingQuestion() }]);
    const panel = screen.getByRole("region", { name: "Claude has a question" });
    expect(document.activeElement).toBe(panel);
    fireEvent.click(within(panel).getByRole("radio", { name: /SQLite/ }));
    (within(panel).getByRole("radio", { name: /SQLite/ }) as HTMLElement).focus();
    live([{ seq: 3, type: "upsert", item: request("q1", { kind: "question", rid: "rq1", questions: QUESTIONS, state: "answered", answer: { answers: {} } }) }]);
    expect(screen.queryByRole("region", { name: "Claude has a question" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message to Claude" }));
  });

  it("does not take focus from the composer when a question is withdrawn", async () => {
    await open([user(), pendingQuestion()], true, { state: "waiting" });
    const box = screen.getByRole("textbox", { name: "Message to Claude" });
    box.focus();
    live([{ seq: 2, type: "upsert", item: request("q1", { kind: "question", rid: "rq1", questions: QUESTIONS, state: "withdrawn" }) }]);
    expect(document.activeElement).toBe(box);
    expect(screen.getByText("Withdrawn")).toBeTruthy();
  });
});

describe("ask card", () => {
  it("shows Approve and Deny with the reason, posts respond and never reaches the modal", async () => {
    const bash = tool("Bash", { detail: "npm install", status: "running" }, { id: "toolu_ask" });
    await open([user(), bash, pendingAsk()]);
    const region = card()!;
    expect(within(region).getByText("npm install", { selector: "pre" }).textContent).toBe("$ npm install");
    expect(within(region).getByText("Claude Code is asking for permission.")).toBeTruthy();
    expect(within(region).queryByRole("button", { name: /Always/ })).toBeNull();
    expect(modal()).toBeNull();
    expect(useChatClaims.getState().ids).toEqual({});
    await flush(1000);
    fireEvent.click(within(region).getByRole("button", { name: "Approve" }));
    await flush(10);
    expect(posts).toEqual([{ path: "/api/ws/demo/chat/respond", body: { request_id: "ra1", decision: "allow" } }]);
  });

  it("posts deny from Deny", async () => {
    await open([user(), tool("Bash", { detail: "npm install", status: "running" }, { id: "toolu_ask" }), pendingAsk()]);
    await flush(1000);
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    await flush(10);
    expect(posts).toEqual([{ path: "/api/ws/demo/chat/respond", body: { request_id: "ra1", decision: "deny" } }]);
  });

  it("ignores clicks during the first second", async () => {
    await open([user(), tool("Bash", { status: "running" }, { id: "toolu_ask" }), pendingAsk()]);
    expect((screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(posts).toEqual([]);
  });

  it("shows a pending ask at the timeline end when no tool row matches", async () => {
    await open([user(), pendingAsk("toolu_missing")]);
    expect(within(screen.getByRole("log")).getByRole("region", { name: NEEDS })).toBeTruthy();
    expect(within(screen.getByRole("log")).getByText("npm install", { selector: "pre" })).toBeTruthy();
  });
});

describe("withdrawn and answered requests", () => {
  it("shows a withdrawn receipt and no buttons for ask, plan, approval and question", async () => {
    const items: ChatItem[] = [
      user(),
      tool("Bash", { status: "interrupted", command: "npm install" }, { id: "toolu_ask" }),
      request("a1", { kind: "ask", rid: "ra1", tool_use_id: "toolu_ask", state: "withdrawn" }),
      request("p1", { kind: "plan", rid: "rp1", plan: "# Plan", state: "withdrawn" }),
      request("ap1", { kind: "approval", rid: "rap1", detail: "git push", state: "withdrawn" }),
      request("q1", { kind: "question", rid: "rq1", questions: QUESTIONS, state: "withdrawn" }),
    ];
    await open(items, true, { state: "idle" });
    const log = screen.getByRole("log");
    expect(log.textContent).toContain("Approval withdrawn: npm install");
    expect(log.textContent).toContain("Approval withdrawn: git push");
    expect(log.textContent).toContain("Plan: Withdrawn");
    expect(log.textContent).toContain("Question: Withdrawn");
    for (const name of ["Allow", "Deny", "Approve", "Reject", "Keep planning", "Submit"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByRole("region", { name: "Claude has a question" })).toBeNull();
  });

  it("shows a receipt with a check badge for an approved command", async () => {
    await open([user(), request("ap1", { kind: "approval", rid: "rap1", detail: "git push", state: "answered", answer: { decision: "approve" } })], true, { state: "idle" });
    const receipt = screen.getByText("You approved git push");
    expect(receipt.getAttribute("title")).toBe("You approved git push");
    expect(receipt.closest(".chat-receipt")!.querySelector(".chat-receipt-badge.is-ok svg")).not.toBeNull();
  });

  it("shows the decision for denied and allowed items and never offers Undo", async () => {
    await open(
      [
        user(),
        request("ap1", { kind: "approval", rid: "rap1", detail: "rm -rf build", state: "answered", answer: { decision: "reject" } }),
        request("a1", { kind: "ask", rid: "ra1", detail: "npm install", state: "answered", answer: { decision: "allow" } }),
        request("a2", { kind: "ask", rid: "ra2", detail: "curl x", state: "answered", answer: { decision: "deny" } }),
      ],
      true,
      { state: "idle" },
    );
    expect(screen.getByText("You denied rm -rf build")).toBeTruthy();
    expect(screen.getByText("You allowed npm install")).toBeTruthy();
    expect(screen.getByText("You denied curl x")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
  });
});

describe("accessibility", () => {
  it("announces a question, a plan and an approval politely", async () => {
    served = [approval(1)];
    await open([user()]);
    const status = () => document.querySelector(".sr-only[role='status']")?.textContent;
    expect(status()).toBe("Approval needed: Bash");
    live([{ seq: 2, type: "upsert", item: pendingQuestion() }]);
    expect(status()).toBe("Claude needs your answer");
  });

  it("has no axe violations with an inline approval, a plan, a question and an ask", async () => {
    const bash = tool("Bash", { detail: "rm -rf build1", status: "running" });
    const ask = tool("Bash", { detail: "npm install", status: "running" }, { id: "toolu_ask" });
    served = [approval(1, { tool_use_id: bash.id })];
    await open([user(), bash, ask, pendingAsk(), pendingPlan(), pendingQuestion()], true, { state: "waiting" });
    await flush(1000);
    expect(screen.getByText("Approve this plan?")).toBeTruthy();
    expect(screen.getAllByRole("region", { name: NEEDS })).toHaveLength(2);
    expect(screen.getByRole("region", { name: "Claude has a question" })).toBeTruthy();
    vi.useRealTimers();
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it("has no axe violations for withdrawn and answered requests", async () => {
    await open(
      [user(), request("a1", { kind: "ask", rid: "ra1", state: "withdrawn" }), request("p1", { kind: "plan", rid: "rp1", plan: "# Plan\n\nStep", state: "answered", answer: { decision: "allow" } })],
      true,
      { state: "idle" },
    );
    vi.useRealTimers();
    expect(await axeViolations(document.body)).toEqual([]);
  });
});
