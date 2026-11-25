import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import type { HiveEvent } from "@/lib/types";
import { useApp } from "@/store";
import { ActivityView, rowKeys } from "@/views/ActivityView";
import { axeViolations, renderView } from "./a11y";
import { FIXTURES } from "./fixtures";

const event = (text: string, ts = "2026-01-01T00:00:00Z", task: number | null = null): HiveEvent => ({ ts, type: "tool_use", agent: "dev", task, tool: "Bash", detail: "", text, via: null });

let events: HiveEvent[] = [];
let failing = false;

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(_method: string, path: string): Promise<T> {
    if (path.includes("/events")) {
      if (failing) throw new ApiError(500, "events are down");
      return structuredClone(events) as T;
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
      <ActivityView />
    </QueryClientProvider>,
  );

beforeEach(() => {
  setApi(new FakeApi());
  failing = false;
  useApp.setState({ slug: "demo", view: "activity", openTask: null });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("rowKeys", () => {
  it("gives identical events different keys", () => {
    const keys = rowKeys([event("same"), event("same")]);
    expect(new Set(keys).size).toBe(2);
  });

  it("keeps the keys of existing events when one is appended", () => {
    const first = rowKeys([event("a", "t1"), event("b", "t2")]);
    const next = rowKeys([event("a", "t1"), event("b", "t2"), event("c", "t3")]);
    expect(next.slice(0, 2)).toEqual(first);
  });
});

describe("ActivityView", () => {
  it("keeps the DOM node of an existing row when a new event arrives", async () => {
    events = [event("first thing", "2026-01-01T00:00:01Z")];
    render(
      <QueryClientProvider client={queryClient}>
        <ActivityView />
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    const node = screen.getByText("first thing");
    events = [...events, event("second thing", "2026-01-01T00:00:02Z")];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["events", "demo"] });
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(screen.getByText("second thing")).toBeTruthy();
    expect(screen.getByText("first thing")).toBe(node);
  });

  it("rows use time elements and filters are labelled", async () => {
    events = [event("first thing", "2026-01-01T00:00:01Z")];
    show();
    await settle();
    const time = screen.getByText("first thing").closest("li")!.querySelector("time")!;
    expect(time.getAttribute("datetime")).toBe("2026-01-01T00:00:01Z");
    const group = screen.getByRole("group", { name: "Filter activity" });
    expect(within(group).getByRole("textbox", { name: /^Filter/ })).toBeTruthy();
    expect(within(group).getByRole("combobox", { name: "Agent" })).toBeTruthy();
  });

  it("Pause updates holds new rows until resumed", async () => {
    events = [event("first thing", "2026-01-01T00:00:01Z")];
    show();
    await settle();
    const pause = screen.getByRole("button", { name: "Pause updates" });
    expect(pause.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(pause);
    expect(pause.getAttribute("aria-pressed")).toBe("true");
    events = [...events, event("second thing", "2026-01-01T00:00:02Z"), event("third thing", "2026-01-01T00:00:03Z")];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["events", "demo"] });
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(screen.queryByText("second thing")).toBeNull();
    expect(screen.getByText("2 new events").getAttribute("role")).toBe("status");
    fireEvent.click(pause);
    expect(pause.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("second thing")).toBeTruthy();
    expect(screen.getByText("third thing")).toBeTruthy();
    expect(screen.queryByText(/new event/)).toBeNull();
  });

  it("the pause button says Resume updates while paused", async () => {
    events = [event("first thing", "2026-01-01T00:00:01Z")];
    show();
    await settle();
    const button = screen.getByRole("button", { name: "Pause updates" });
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "Resume updates" })).toBe(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "Pause updates" })).toBe(button);
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  it("row actions include the item name and arrow keys move between them", async () => {
    events = [event("one", "2026-01-01T00:00:01Z", 3), event("two", "2026-01-01T00:00:02Z", 4)];
    show();
    await settle();
    const four = screen.getByRole("button", { name: "Task 4" });
    const three = screen.getByRole("button", { name: "Task 3" });
    expect(four.tabIndex).toBe(0);
    expect(three.tabIndex).toBe(-1);
    const user = userEvent.setup();
    four.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(three);
    await user.keyboard("{Enter}");
    expect(useApp.getState().view).toBe("board");
    expect(useApp.getState().openTask).toBe(3);
  });

  it("empty activity explains itself and a filter with no match offers Clear filters", async () => {
    events = [];
    show();
    await settle();
    expect(screen.getByRole("heading", { level: 2, name: "No activity yet" })).toBeTruthy();
    events = [event("first thing")];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["events", "demo"] });
      await new Promise((r) => setTimeout(r, 60));
    });
    fireEvent.change(screen.getByRole("textbox", { name: /^Filter/ }), { target: { value: "nothing like it" } });
    expect(screen.getByRole("heading", { level: 2, name: "No matching events" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("first thing")).toBeTruthy();
  });

  it("shows an alert with Try again when events fail to load", async () => {
    failing = true;
    show();
    await settle(1500);
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load activity");
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("activity has no axe violations", async () => {
    const { container } = renderView("activity");
    await settle();
    expect(await axeViolations(container)).toEqual([]);
  }, 30_000);
});
