import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalWatcher, decide } from "@/components/ApprovalWatcher";
import { ApiClient, setApi } from "@/lib/api";
import { useChatClaims } from "@/lib/chat";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";

const chime = vi.hoisted(() => vi.fn());
const posts: string[] = [];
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
  override async request<T>(method: string, path: string): Promise<T> {
    if (method === "POST") {
      posts.push(path);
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
  it("shows the summary with a risk word and the three plain buttons", async () => {
    await open();
    expect(screen.getByText("High risk")).toBeTruthy();
    expect(screen.getByText(/Deletes files or folders/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Deny/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Always approve this command" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Approve/ })).toBeTruthy();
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
    screen.getByRole("button", { name: /^Approve/ }).focus();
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

describe("approvals claimed by a chat card", () => {
  afterEach(() => useChatClaims.setState({ ids: {} }));

  it("skips claimed ids and opens the modal for the first unclaimed one with the right count", async () => {
    const third = { ...entries[0], id: "20260101T000002-cccccc", detail: "git push" };
    served = [entries[0], second, third];
    useChatClaims.getState().claim("chat", [entries[0].id]);
    await open();
    expect(screen.queryByText("rm -rf build")).toBeNull();
    expect(screen.getByText("git branch x")).toBeTruthy();
    expect(screen.getByText(/Approve this action\?\s+\(1 more waiting\)/)).toBeTruthy();
    expect(chime).toHaveBeenCalledTimes(3);
    await act(async () => useChatClaims.getState().release("chat"));
    expect(screen.getByText("rm -rf build")).toBeTruthy();
    expect(screen.getByText(/\(2 more waiting\)/)).toBeTruthy();
    expect(chime).toHaveBeenCalledTimes(3);
  });
});
