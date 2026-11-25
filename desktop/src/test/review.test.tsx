import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import { pickDiffFile } from "@/views/ReviewView";
import { axeViolations, renderView } from "./a11y";
import { FIXTURES } from "./fixtures";

const files = [{ path: "a" }, { path: "b" }];

const settle = (ms = 60) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const detail = () => document.querySelector(".review-detail") as HTMLElement;

const ORIGINAL = [...FIXTURES];

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  FIXTURES.splice(0, FIXTURES.length, ...ORIGINAL);
});

describe("pickDiffFile", () => {
  it("keeps the current file while it is still in the diff", () => {
    expect(pickDiffFile("b", files)).toBe("b");
  });

  it("falls back to the first file when the current one is gone", () => {
    expect(pickDiffFile("c", files)).toBe("a");
  });

  it("returns null when there are no files", () => {
    expect(pickDiffFile(null, [])).toBeNull();
    expect(pickDiffFile("a", undefined)).toBeNull();
  });
});

describe("Review view", () => {
  it("review has no axe violations on every kind of item", async () => {
    const { container } = renderView("review");
    await settle();
    expect(await axeViolations(container)).toEqual([]);
    for (const name of [/#1 Task number 1/, /#4 Task number 4/, /pick a color/]) {
      fireEvent.click(screen.getByRole("button", { name }));
      await settle();
      expect(await axeViolations(container)).toEqual([]);
    }
  }, 30_000);

  it("one primary action and named buttons", async () => {
    const { container } = renderView("review");
    await settle();
    for (const name of [/git push/, /#1 Task number 1/, /#4 Task number 4/, /pick a color/]) {
      fireEvent.click(screen.getByRole("button", { name }));
      await settle();
      expect(container.querySelectorAll(".btn.primary").length, String(name)).toBeLessThanOrEqual(1);
      for (const b of within(detail()).getAllByRole("button")) expect(b.textContent?.trim() || b.getAttribute("aria-label"), b.outerHTML).toBeTruthy();
    }
  });

  it("row actions include the item name", async () => {
    renderView("review");
    await settle();
    const rows = within(screen.getByRole("region", { name: "Waiting items" })).getAllByRole("button");
    expect(rows.map((r) => r.getAttribute("aria-label") ?? r.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining("git push"), expect.stringContaining("#1 Task number 1"), expect.stringContaining("#4 Task number 4")]),
    );
    const current = rows.filter((r) => r.getAttribute("aria-current") === "true");
    expect(current).toHaveLength(1);
  });

  it("the keyboard opens an item and moves through the list", async () => {
    const user = userEvent.setup();
    renderView("review");
    await settle();
    const first = screen.getByRole("button", { name: /git push/ });
    first.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("#4 Task number 4");
    await user.keyboard("{Enter}");
    await settle();
    expect(screen.getByRole("button", { name: /Approve plan/ })).toBeTruthy();
    expect(document.activeElement?.getAttribute("aria-current")).toBe("true");
  });

  it("a failed Dismiss names the task", async () => {
    useToasts.setState({ toasts: [] });
    renderView("review");
    await settle();
    vi.spyOn(api(), "post").mockRejectedValue(new Error("server said no"));
    fireEvent.click(screen.getByRole("button", { name: /pick a color/ }));
    await settle();
    fireEvent.click(within(detail()).getByRole("button", { name: "Dismiss" }));
    await settle();
    expect(useToasts.getState().toasts.map((t) => [t.kind, t.title])).toEqual([["error", expect.stringMatching(/^Couldn't resolve the item on task #\d+$/)]]);
  });

  it("an empty review shows All clear", async () => {
    FIXTURES.unshift(
      [/\/approvals$/, []],
      [/\/needs$/, { items: [], entries: [], approvals: [], security: 0 }],
      [/\/tasks$/, { tasks: [], columns: [] }],
    );
    renderView("review");
    await settle();
    expect(screen.getByRole("heading", { level: 2, name: "All clear" })).toBeTruthy();
    expect(screen.getByText(/show up here when Claude needs you/)).toBeTruthy();
  });

  it("status badges carry a symbol and a word", async () => {
    renderView("review");
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /#1 Task number 1/ }));
    await settle();
    expect(within(detail()).getByText("✓ review PASS")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /#4 Task number 4/ }));
    await settle();
    expect(within(detail()).getByText("✓ plan review PASS")).toBeTruthy();
  });
});
