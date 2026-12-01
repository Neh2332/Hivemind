import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalWatcher, decide } from "@/components/ApprovalWatcher";
import { ApiClient, type ApiError, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";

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
    expect(screen.getByRole("alertdialog", { name: /^Allow\?/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^No, find another way/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Yes, don't ask again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Yes(?!,)/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Later" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Approve|^Deny|^Always/ })).toBeNull();
  });

  it("approval dialog is an alertdialog naming the tool", async () => {
    await open();
    const dialog = screen.getByRole("alertdialog", { name: /^Allow\?/ });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const body = document.getElementById(dialog.getAttribute("aria-describedby")!)!;
    expect(body.textContent).toContain("wants to run");
    expect(body.textContent).toContain("Bash");
    expect(body.textContent).toContain("Claude Code is asking for permission.");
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

  it("cancels an in-flight approvals fetch before removing the answer", async () => {
    queryClient.setQueryData(["approvals", "demo"], structuredClone(entries));
    const slow = queryClient
      .fetchQuery({
        queryKey: ["approvals", "demo"],
        staleTime: 0,
        queryFn: () => new Promise<unknown[]>((resolve) => setTimeout(() => resolve(structuredClone(entries)), 50)),
      })
      .catch(() => undefined);
    await decide("demo", entries[0] as never, "approve");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await slow;
    const left = queryClient.getQueryData<{ id: string }[]>(["approvals", "demo"]) ?? [];
    expect(left.some((x) => x.id === entries[0].id)).toBe(false);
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

  it("y and n need the 1 s guard", async () => {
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
