import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import type { MemoryEntry } from "@/lib/types";
import { useApp } from "@/store";
import { MemoryView } from "@/views/MemoryView";
import { axeViolations, renderView } from "./a11y";
import { FIXTURES } from "./fixtures";

const entry = (id: string, title: string, body = "Body"): MemoryEntry => ({ id, title, type: "decision", path: `${id}.md`, task: 1, date: "2026-11-09", trust: "trusted", snippet: "", body });

let entries: MemoryEntry[] = [];
let failing = false;
let hold: Promise<void> | null = null;

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(_method: string, path: string): Promise<T> {
    if (path.includes("/memory")) {
      if (hold) await hold;
      if (failing) throw new ApiError(500, "memory is down");
      const q = new URLSearchParams(path.split("?")[1] ?? "").get("q") ?? "";
      return structuredClone(entries.filter((e) => e.title.toLowerCase().includes(q.toLowerCase()))) as T;
    }
    for (const [re, value] of FIXTURES) if (re.test(path.split("?")[0])) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

const settle = (ms = 60) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const show = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryView />
    </QueryClientProvider>,
  );

beforeEach(() => {
  setApi(new FakeApi());
  failing = false;
  hold = null;
  entries = [entry("m-1", "Login decision", "We chose **X**."), entry("m-2", "Cache plan", "Use a cache.")];
  useApp.setState({ slug: "demo", view: "memory" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("MemoryView", () => {
  it("search has a label and announces the result count", async () => {
    show();
    await settle();
    const search = screen.getByRole("searchbox", { name: "Search memory" });
    expect(screen.getByRole("combobox", { name: "Type" })).toBeTruthy();
    expect(screen.getByText("2 entries").getAttribute("role")).toBe("status");
    fireEvent.change(search, { target: { value: "cache" } });
    expect((await screen.findByText("1 entry", {}, { timeout: 3000 })).getAttribute("role")).toBe("status");
  });

  it("arrow keys move between entries and Enter opens one", async () => {
    show();
    await settle();
    const first = screen.getByRole("button", { name: /Login decision/ });
    const second = screen.getByRole("button", { name: /Cache plan/ });
    expect(first.getAttribute("aria-current")).toBe("true");
    expect(second.tabIndex).toBe(-1);
    const user = userEvent.setup();
    first.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(second);
    await user.keyboard("{Enter}");
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("heading", { level: 2, name: "Cache plan" })).toBeTruthy();
  });

  it("empty memory explains what goes here", async () => {
    entries = [];
    show();
    await settle();
    expect(screen.getByRole("heading", { level: 2, name: "Nothing remembered yet" })).toBeTruthy();
  });

  it("a search with no match offers Clear search", async () => {
    show();
    await settle();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search memory" }), { target: { value: "zebra" } });
    expect(await screen.findByRole("heading", { level: 2, name: "No matches" }, { timeout: 3000 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(await screen.findByRole("button", { name: /Login decision/ }, { timeout: 3000 })).toBeTruthy();
    expect((screen.getByRole("searchbox", { name: "Search memory" }) as HTMLInputElement).value).toBe("");
  });

  it("shows an alert with Try again when memory fails to load", async () => {
    failing = true;
    show();
    await settle(1500);
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load memory");
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a failed search after a good load still shows the alert", async () => {
    show();
    await settle();
    expect(screen.getAllByText("Login decision").length).toBeGreaterThan(0);
    failing = true;
    fireEvent.change(screen.getByRole("searchbox", { name: "Search memory" }), { target: { value: "cache" } });
    expect((await screen.findByRole("alert", {}, { timeout: 4000 })).textContent).toContain("memory is down");
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByText("Cache plan").length).toBeGreaterThan(0);
  });

  it("the results list is busy only before the first load", async () => {
    let release = () => {};
    hold = new Promise<void>((r) => {
      release = r;
    });
    show();
    await settle();
    expect(document.querySelector("[aria-busy='true']")?.textContent).toMatch(/Loading memory/);
    release();
    hold = null;
    await settle();
    hold = new Promise<void>((r) => {
      release = r;
    });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search memory" }), { target: { value: "cache" } });
    await settle(400);
    expect(within(screen.getByRole("region", { name: "Results" })).getByRole("list").getAttribute("aria-busy")).toBeNull();
    expect(document.querySelector("[aria-busy='true']")).toBeNull();
    release();
    await settle();
  });

  it("memory has no axe violations", async () => {
    const { container } = renderView("memory");
    await settle();
    expect(await axeViolations(container)).toEqual([]);
  }, 30_000);
});
