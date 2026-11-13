import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { ReviewView } from "@/views/ReviewView";
import { FIXTURES } from "./fixtures";

const LINE = "- 2026-11-09T00:00:00Z manager: ! needs you: pick a color";

class FakeApi extends ApiClient {
  calls: { method: string; path: string; body: unknown }[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.calls.push({ method, path, body });
    if (method !== "GET") return { ok: true, message: "done" } as T;
    for (const [re, value] of FIXTURES) if (re.test(path.split("?")[0])) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;
let sent: { text: string; submit?: boolean }[];
let off: () => void;

const settle = (ms = 40) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const resolves = () => fake.calls.filter((c) => c.method === "POST" && c.path.endsWith("/tasks/3/needs/resolve"));

async function openNeeds(text: string) {
  render(
    <QueryClientProvider client={queryClient}>
      <ReviewView />
    </QueryClientProvider>,
  );
  await settle(60);
  fireEvent.click(screen.getByText(text));
  await settle();
}

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  useApp.setState({ slug: "demo" });
  sent = [];
  off = on("terminal:send", (p) => sent.push(p));
});

afterEach(() => {
  off();
  cleanup();
  queryClient.clear();
});

describe("Waiting for you", () => {
  it("Approve resolves the log line and tells Claude", async () => {
    await openNeeds("task 3: pick a color");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(resolves().map((c) => c.body)).toEqual([{ line: LINE }]);
    expect(sent).toEqual([{ text: `Approved: task 3: ${LINE}. Go with the recommended option.`, submit: true }]);
  });

  it("Dismiss resolves without telling Claude", async () => {
    await openNeeds("task 3: pick a color");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(resolves().map((c) => c.body)).toEqual([{ line: LINE }]);
    expect(sent).toEqual([]);
  });

  it("Approve on an attention item only sends the message", async () => {
    await openNeeds("manager: which database?");
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(resolves()).toEqual([]);
    expect(sent).toEqual([{ text: "Approved: manager: which database?. Go with the recommended option.", submit: true }]);
  });

  it("Approve all resolves every log line and sends one message", async () => {
    await openNeeds("task 3: pick a color");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve all" }));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(resolves()).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].submit).toBe(true);
    expect(sent[0].text).toContain(LINE);
  });
});
