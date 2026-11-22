import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalDetails, ApprovalWatcher, decide, isPlan, isQuestion } from "@/components/ApprovalWatcher";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { useChatClaims } from "@/lib/chat";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { ChatApprovals } from "@/terminal/ChatApprovals";

const chime = vi.hoisted(() => vi.fn());
const posts: string[] = [];
const bodies: unknown[] = [];
let failWith: ApiError | null = null;
vi.mock("@/lib/chime", () => ({ playApproval: chime, playPromptFinished: vi.fn(), unlockAudio: vi.fn() }));

const entries = [
  { id: "20260101T000000-aaaaaa", agent: "manager", tool: "Bash", detail: "rm -rf build", reason: "Claude Code is asking for permission.", summary: "Deletes files or folders, including everything inside them.", risk: "high", task: null },
];
const second = { ...entries[0], id: "20260101T000001-bbbbbb", detail: "git branch x", summary: "Creates a branch.", risk: "medium" };
let served: unknown[] = entries;

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "POST") {
      if (failWith) throw failWith;
      posts.push(path);
      bodies.push(body);
      return { message: "Approved." } as T;
    }
    if (path.includes("/approvals")) return structuredClone(served) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

beforeAll(() => setApi(new FakeApi()));
beforeEach(() => {
  chime.mockClear();
  posts.length = 0;
  bodies.length = 0;
  failWith = null;
  useToasts.setState({ toasts: [] });
  served = entries;
  useApp.setState({ slug: "demo", approvalChime: true });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  queryClient.clear();
});

async function open() {
  render(
    <QueryClientProvider client={queryClient}>
      <ApprovalWatcher />
    </QueryClientProvider>,
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
}

describe("approval popup", () => {
  it("shows the summary with a risk word and the Q8 buttons", async () => {
    await open();
    expect(screen.getByText("High risk")).toBeTruthy();
    expect(screen.getByText(/Deletes files or folders/)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: /^Allow\?/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^No, find another way/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Yes, don't ask again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Yes(?!,)/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Later" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Approve|^Deny|^Always/ })).toBeNull();
  });

  it("marks the warning tone with a symbol and a word", async () => {
    await open();
    expect(document.querySelector(".modal-tone.warning")?.textContent).toBe("Warning");
    expect(document.querySelector(".modal-tone.warning svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("sends Yes, don't ask again as an always approval", async () => {
    await open();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, don't ask again" }));
    });
    expect(bodies).toEqual([{ decision: "approve", always: true }]);
  });

  it("answers No, find another way as a rejection", async () => {
    await open();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^No, find another way/ }));
    });
    expect(bodies).toEqual([{ decision: "reject", always: false }]);
  });

  it("answers n with a rejection after the first second", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await open();
    vi.advanceTimersByTime(1000);
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "n" });
    });
    expect(bodies).toEqual([{ decision: "reject", always: false }]);
  });

  it("plays the chime once for a new approval", async () => {
    await open();
    expect(chime).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when the chime is off", async () => {
    useApp.setState({ approvalChime: false });
    await open();
    expect(chime).not.toHaveBeenCalled();
  });

  it("removes an answered approval from the cache at once", async () => {
    queryClient.setQueryData(["approvals", "demo"], structuredClone(entries));
    const ok = await decide("demo", entries[0] as never, "approve");
    expect(ok).toBe(true);
    expect(queryClient.getQueryData(["approvals", "demo"])).toEqual([]);
  });

  it("puts first focus on Later, not Approve", async () => {
    await open();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Later" }));
  });

  it("moves focus back to Later when the next approval replaces the first", async () => {
    served = [entries[0], second];
    await open();
    screen.getByRole("button", { name: /^Yes(?!,)/ }).focus();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Later" }));
    });
    expect(screen.getByText("git branch x")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Later" }));
  });

  it("ignores y pressed as the popup opens and approves with y after a second", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await open();
    fireEvent.keyDown(document.body, { key: "y" });
    fireEvent.keyDown(document.body, { key: "n" });
    expect(posts).toEqual([]);
    vi.advanceTimersByTime(1000);
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "y" });
    });
    expect(posts).toEqual([`/api/ws/demo/approvals/${entries[0].id}`]);
  });
});

const planEntry = { ...entries[0], id: "20260101T000003-cccccc", kind: "plan", tool: "ExitPlanMode", detail: "plan", summary: "Claude has a plan for you.", risk: "low", plan: "# Step one\n<b>bold</b> **x**", planTruncated: false };
const questionEntry = { ...entries[0], id: "20260101T000004-dddddd", kind: "question", tool: "AskUserQuestion", detail: "question", summary: "Claude has a question for you.", risk: "low", questions: [{ question: "Which database should I use?", header: "Database", options: [], multiSelect: false }] };

describe("question and plan approvals", () => {
  it("shows a plan as plain text with no Always button", async () => {
    served = [planEntry];
    await open();
    const block = document.querySelector(".approval-plan") as HTMLElement;
    expect(block.textContent).toBe("# Step one\n<b>bold</b> **x**");
    expect(block.querySelector("b")).toBeNull();
    expect(block.style.maxHeight).toBe("260px");
    expect(block.style.overflow).toBe("auto");
    expect(screen.queryByText(/too long to show in full/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Always approve|^Yes, don't ask again/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Approve/ })).toBeTruthy();
    expect(screen.getByRole("dialog", { name: /^Approve this action\?/ })).toBeTruthy();
  });

  it("notes a truncated plan", async () => {
    served = [{ ...planEntry, planTruncated: true }];
    await open();
    expect(screen.getByText(/too long to show in full/)).toBeTruthy();
  });

  it("shows the question text with no Always button", async () => {
    served = [questionEntry];
    await open();
    expect(screen.getByText("Which database should I use?")).toBeTruthy();
    expect(screen.queryByText("question")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Always approve|^Yes/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Approve/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Deny/ })).toBeTruthy();
  });

  it("posts pass with no answers or mode from Answer in terminal", async () => {
    served = [questionEntry];
    await open();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Answer in terminal/ }));
    });
    expect(posts).toEqual([`/api/ws/demo/approvals/${questionEntry.id}`]);
    expect(bodies).toEqual([{ decision: "pass", always: false }]);
  });

  it("posts a mode when a plan is approved and none when it is denied", async () => {
    served = [planEntry];
    await open();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Approve/ }));
    });
    expect(bodies).toEqual([{ decision: "approve", always: false, mode: "default" }]);
    bodies.length = 0;
    await act(async () => {
      expect(await decide("demo", planEntry as never, "reject")).toBe(true);
    });
    expect(bodies).toEqual([{ decision: "reject", always: false }]);
  });

  it("sends no mode for a tool approval", async () => {
    await act(async () => {
      await decide("demo", entries[0] as never, "approve");
    });
    expect(bodies).toEqual([{ decision: "approve", always: false }]);
  });

  it("shows no risk badge next to agent-written question or plan text", () => {
    for (const entry of [planEntry, questionEntry]) {
      const { unmount } = render(<ApprovalDetails a={entry as never} />);
      expect(screen.queryByText("Low risk")).toBeNull();
      unmount();
    }
  });

  it("treats a tool approval whose detail is plan as a tool approval", async () => {
    const tool = { ...entries[0], detail: "plan" };
    expect(isPlan(tool as never)).toBe(false);
    expect(isQuestion({ ...entries[0], detail: "question" } as never)).toBe(false);
    await act(async () => {
      await decide("demo", tool as never, "approve");
    });
    expect(bodies).toEqual([{ decision: "approve", always: false }]);
  });

  it("shows the server's 422 and 409 messages in the error toast", async () => {
    for (const [status, detail] of [[422, "Answers must be for a question, with one answer for each question asked."], [409, "Already answered in another window."]] as const) {
      failWith = new ApiError(status, detail);
      expect(await decide("demo", questionEntry as never, "approve")).toBe(false);
      const last = useToasts.getState().toasts.at(-1);
      expect(last?.kind).toBe("error");
      expect(last?.body).toBe(detail);
    }
  });

  it.each([
    ["plan", planEntry, ".approval-plan"],
    ["question", questionEntry, ".approval-questions"],
  ])("hides Always on the chat card for a %s", async (_name, entry, selector) => {
    served = [{ ...entry, session: "3c6d66d1" }];
    render(
      <QueryClientProvider client={queryClient}>
        <ChatApprovals slug="demo" prefix="3c6d66d1" />
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    const card = document.querySelector(".chat-approval") as HTMLElement;
    expect(card.querySelector(selector)).not.toBeNull();
    expect(card.textContent).not.toMatch(/Always approve/);
  });
});

describe("approvals claimed by a chat card", () => {
  afterEach(() => useChatClaims.setState({ ids: {} }));

  it("skips claimed ids and opens the modal for the first unclaimed one with the right count", async () => {
    const third = { ...entries[0], id: "20260101T000002-cccccc", detail: "git push" };
    served = [entries[0], second, third];
    useChatClaims.getState().claim("chat", [entries[0].id]);
    await open();
    expect(screen.queryByText("rm -rf build")).toBeNull();
    expect(screen.getByText("git branch x")).toBeTruthy();
    expect(screen.getByText(/^Allow\?\s+\(1 more waiting\)/)).toBeTruthy();
    expect(chime).toHaveBeenCalledTimes(3);
    await act(async () => useChatClaims.getState().release("chat"));
    expect(screen.getByText("rm -rf build")).toBeTruthy();
    expect(screen.getByText(/\(2 more waiting\)/)).toBeTruthy();
    expect(chime).toHaveBeenCalledTimes(3);
  });
});
