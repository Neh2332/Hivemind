import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { on } from "@/lib/bus";
import { queryClient } from "@/lib/queries";
import { useReviewNav } from "@/lib/review";
import { useApp, type ViewId } from "@/store";
import { axeViolations, renderView } from "./a11y";

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

async function show(view: ViewId) {
  const out = renderView(view);
  await settle();
  return out;
}

const tab = (list: string, name: string | RegExp) => within(screen.getByRole("tablist", { name: list })).getByRole("tab", { name });

beforeEach(() => {
  vi.stubGlobal("confirm", () => true);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("inbox", () => {
  it("lists what waits for you with the count and the four tabs", async () => {
    const { container } = await show("inbox");
    expect(screen.getByRole("heading", { level: 1, name: "Inbox" })).toBeTruthy();
    const tabs = within(screen.getByRole("tablist", { name: "Inbox sections" })).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Waiting6", "All6", "Handled0", "Security"]);
    expect(screen.getByText("dev would like to run a command")).toBeTruthy();
    expect(screen.getByText("git push")).toBeTruthy();
    expect(screen.getByText("Security flag: injection")).toBeTruthy();
    expect(screen.getByText("manager: which database?")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("Approve answers the approval through the existing decide call", async () => {
    await show("inbox");
    const post = vi.spyOn(api(), "post");
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await settle();
    expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/approvals\/20261109T000000-abcdef$/), { decision: "approve", always: false });
  });

  it("Open review lands on that item in Review, not the first one", async () => {
    await show("inbox");
    fireEvent.click(screen.getByRole("button", { name: "Open review" }));
    await settle();
    expect(useApp.getState().view).toBe("review");
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".review-row"));
    const current = rows.filter((r) => r.getAttribute("aria-current") === "true");
    expect(current).toHaveLength(1);
    expect(current[0]).not.toBe(rows[0]);
    expect(current[0].textContent).toContain("Task number 1");
    expect(useReviewNav.getState().key).toBeNull();
  });

  it("Handled says no item is handled yet and keeps its own empty state", async () => {
    await show("inbox");
    fireEvent.click(tab("Inbox sections", "Handled0"));
    expect(screen.getByText("Nothing handled yet")).toBeTruthy();
  });

  it("Clear handled hides done flags and is gone when none are left", async () => {
    const base = { index: 0, ts: new Date().toISOString(), kind: "injection", source: ".hivemind/research/x.md", detail: "d" };
    queryClient.setQueryData(["security", "demo"], [
      { ...base, id: "a-0123456789abcdef", status: "dismissed" },
      { ...base, id: "b-0123456789abcdef", index: 1, status: "quarantined", cleared: true },
    ]);
    await show("inbox");
    const post = vi.spyOn(api(), "post").mockResolvedValue({ ok: true, message: "Cleared 1 handled security flag from the Inbox." } as never);
    fireEvent.click(tab("Inbox sections", "Handled1"));
    expect(screen.queryByRole("button", { name: "Clear handled" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear handled" }));
    await settle();
    expect(post).toHaveBeenCalledWith("/api/ws/demo/security/clear");
    fireEvent.click(tab("Inbox sections", /^Waiting/));
    expect(screen.queryByRole("button", { name: "Clear handled" })).toBeNull();
  });

  it("the Security tab is the security route and the route lands on that tab", async () => {
    const { container } = await show("inbox");
    fireEvent.click(tab("Inbox sections", "Security"));
    await settle();
    expect(useApp.getState().view).toBe("security");
    expect(screen.getByRole("heading", { level: 1, name: "Inbox" })).toBeTruthy();
    expect(screen.getByText("Flagged items")).toBeTruthy();
    expect(tab("Inbox sections", "Security").getAttribute("aria-selected")).toBe("true");
    expect(await axeViolations(container)).toEqual([]);
    fireEvent.click(tab("Inbox sections", "Waiting6"));
    expect(useApp.getState().view).toBe("inbox");
  });
});

describe("run and preview", () => {
  it("shows the shell as a card with its command, state and last output, and the empty cards", async () => {
    const { container } = await show("run");
    expect(screen.getByRole("heading", { level: 1, name: "Run & preview" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Start Metro" })).toBeTruthy();
    expect(screen.getByText("npx react-native start")).toBeTruthy();
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Last output of Start Metro" }).textContent).toContain("Metro waiting on http://localhost:8081");
    expect(screen.getByRole("button", { name: "Stop Start Metro" })).toBeTruthy();
    expect(screen.getByText("No test runner is connected to the desktop yet.")).toBeTruthy();
    expect(screen.getByText("Preview isn't available yet.")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("history", () => {
  it("lists past chats, resumes one with the existing bus event and shows the checkpoints empty state", async () => {
    const { container } = await show("history");
    expect(screen.getByRole("heading", { level: 1, name: "History" })).toBeTruthy();
    expect(screen.getByText("Fix the login page")).toBeTruthy();
    expect(screen.getByText("Checkpoints")).toBeTruthy();
    const resumed = vi.fn();
    const off = on("terminal:resume", resumed);
    fireEvent.click(screen.getByRole("button", { name: "Resume Fix the login page" }));
    off();
    expect(resumed).toHaveBeenCalledWith({ sessionId: "11111111-1111-1111-1111-111111111111" });
    expect(await axeViolations(container)).toEqual([]);
  });

  it("Activity is a tab and the activity route lands on it", async () => {
    await show("history");
    fireEvent.click(tab("History sections", "Activity"));
    await settle();
    expect(useApp.getState().view).toBe("activity");
    expect(screen.getByRole("heading", { level: 1, name: "History" })).toBeTruthy();
    expect(screen.getByText(/user: hi/)).toBeTruthy();
    cleanup();
    useApp.setState({ view: "activity" });
    await show("activity");
    expect(tab("History sections", "Activity").getAttribute("aria-selected")).toBe("true");
  });
});

describe("context", () => {
  it("shows the workspace, the tools with their switches and the empty cards", async () => {
    const { container } = await show("context");
    expect(screen.getByRole("heading", { level: 1, name: "Context" })).toBeTruthy();
    expect(screen.getAllByText("Demo").length).toBeGreaterThan(1);
    expect(screen.getByText("120k")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Serena for this workspace" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Skills")).toBeTruthy();
    expect(screen.getByText("CLAUDE.md")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("Memory is a tab and its route lands on it", async () => {
    await show("context");
    fireEvent.click(tab("Context sections", "Memory"));
    await settle();
    expect(useApp.getState().view).toBe("memory");
    expect(screen.getByRole("heading", { level: 1, name: "Context" })).toBeTruthy();
    expect(screen.getAllByText(/We chose/).length).toBeGreaterThan(0);
    expect(tab("Context sections", "Memory").getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("tab", { name: "Notepad" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Notes" })).toBeNull();
  });
});

describe("usage", () => {
  it("shows today's numbers and the empty states for what isn't reported", async () => {
    const { container } = await show("usage");
    expect(screen.getByRole("heading", { level: 1, name: "Usage" })).toBeTruthy();
    expect(screen.getByText("Runs today")).toBeTruthy();
    expect(screen.getByText("opus")).toBeTruthy();
    expect(screen.getByText("120k")).toBeTruthy();
    expect(screen.getByText("Daily limits")).toBeTruthy();
    expect(screen.getByText("Daily history")).toBeTruthy();
    expect(screen.getByText("By agent and by model")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("environment", () => {
  it("is one empty card and reads nothing", async () => {
    const { container } = await show("environment");
    expect(screen.getByRole("heading", { level: 1, name: "Environment" })).toBeTruthy();
    expect(screen.getByText("Hivemind doesn't read environment files.")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("notifications", () => {
  it("has the chime switches and the empty cards", async () => {
    useApp.setState({ approvalChime: true });
    const { container } = await show("notifications");
    expect(screen.getByRole("heading", { level: 1, name: "Notifications" })).toBeTruthy();
    const chime = screen.getByRole("switch", { name: "Chime for approvals" });
    fireEvent.click(chime);
    expect(useApp.getState().approvalChime).toBe(false);
    expect(screen.getByRole("button", { name: "Test approval chime" })).toBeTruthy();
    expect(screen.getByText("Recent notifications")).toBeTruthy();
    expect(screen.getByText("Phone and email")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });
});
