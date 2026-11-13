import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import type { HiveEvent } from "@/lib/types";
import { useApp } from "@/store";
import { ActivityView, rowKeys } from "@/views/ActivityView";

const event = (text: string, ts = "2026-01-01T00:00:00Z"): HiveEvent => ({ ts, type: "tool_use", agent: "dev", task: null, tool: "Bash", detail: "", text, via: null });

let events: HiveEvent[] = [];

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(_method: string, path: string): Promise<T> {
    if (path.includes("/events")) return structuredClone(events) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

beforeEach(() => {
  setApi(new FakeApi());
  useApp.setState({ slug: "demo" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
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
});
