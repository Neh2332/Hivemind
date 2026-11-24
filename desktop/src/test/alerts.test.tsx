import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LivePill } from "@/components/shell/LivePill";
import { ShellAlerts } from "@/components/shell/ShellAlerts";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import type { Overview } from "@/lib/types";
import { LiveStream, setStream } from "@/lib/stream";
import { useApp } from "@/store";
import { FIXTURES } from "./fixtures";

const overview = FIXTURES.find(([re]) => String(re).endsWith("overview$/"))![1] as Overview;

class FakeApi extends ApiClient {
  ov: Overview = { ...overview, approvals: 0, open_security: 0, paused: false };
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    const bare = path.split("?")[0];
    if (bare === "/api/approvals/auto") return { on: false, until: 0 } as T;
    if (/\/overview$/.test(bare)) return structuredClone(this.ov) as T;
    if (method !== "GET") return { ok: true } as T;
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

const mount = async () => {
  render(
    <QueryClientProvider client={queryClient}>
      <ShellAlerts />
    </QueryClientProvider>,
  );
  await settle();
};

const setOverview = (patch: Partial<Overview>) =>
  act(async () => {
    queryClient.setQueryData(["overview", "demo"], { ...fake.ov, ...patch });
    await new Promise((r) => setTimeout(r, 20));
  });

const said = () => screen.getByRole("status").textContent;

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  setStream(new LiveStream(fake));
  useApp.setState({ slug: "demo", view: "board" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("ShellAlerts announcer", () => {
  it("announces when approvals rise from 0 to 2", async () => {
    await mount();
    expect(said()).toBe("");
    await setOverview({ approvals: 2 });
    expect(said()).toBe("2 approvals waiting");
  });

  it("announces security items and a pause", async () => {
    await mount();
    await setOverview({ open_security: 1, paused: true });
    expect(said()).toBe("1 open security item. Delegation paused");
  });

  it("does not announce when counts fall", async () => {
    fake.ov = { ...fake.ov, approvals: 2 };
    await mount();
    expect(said()).toBe("");
    await setOverview({ approvals: 0 });
    expect(said()).toBe("");
  });

  it("does not announce counts that were already there", async () => {
    fake.ov = { ...fake.ov, approvals: 3 };
    await mount();
    expect(said()).toBe("");
  });
});

describe("LivePill announcer", () => {
  it("LivePill announces disconnect and reconnect", async () => {
    let handler: (on: boolean) => void = () => {};
    setStream({ connected: true, onStatus: (h: (on: boolean) => void) => ((handler = h), () => {}) } as unknown as LiveStream);
    render(<LivePill />);
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    await act(async () => handler(true));
    expect(region.textContent).toBe("");
    await act(async () => handler(false));
    expect(region.textContent).toBe("Lost connection to Hivemind's server. Reconnecting.");
    await act(async () => handler(true));
    expect(region.textContent).toBe("Reconnected.");
  });
});
