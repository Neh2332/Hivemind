import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, setApi } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import type { Agent, Overview } from "@/lib/types";
import { useApp } from "@/store";
import { TeamView } from "@/views/TeamView";
import { axeViolations } from "./a11y";
import { FIXTURES } from "./fixtures";

const base = () => structuredClone(FIXTURES.find(([re]) => re.source === "\\/overview$")![1]) as Overview;

let overview: Overview;
let failing = false;

class FakeApi extends ApiClient {
  calls: string[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    this.calls.push(`${method} ${path}`);
    const bare = path.split("?")[0];
    if (method === "GET" && bare.endsWith("/overview")) {
      if (failing) throw new Error("server down");
      return structuredClone(overview) as T;
    }
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    if (method !== "GET") return { ok: true } as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  failing = false;
  overview = base();
  useApp.setState({ slug: "demo", view: "team", widths: {} });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useDialogs.setState({ confirm: null });
});

async function settle(ms = 60) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function mountTeam() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TeamView />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
  return view;
}

const byName = (agents: Agent[], kind: Agent["kind"]) => agents.filter((a) => a.kind === kind).map((a) => a.name);

describe("Team view", () => {
  it("team has no axe violations", async () => {
    const { container } = await mountTeam();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("the agent list is a list with names", async () => {
    await mountTeam();
    const working = screen.getByRole("list", { name: "Working now" });
    const team = screen.getByRole("list", { name: "Team agents" });
    expect(within(working).getAllByRole("listitem").length).toBeGreaterThan(0);
    for (const name of byName(overview.agents, "subagent")) expect(within(working).getByText(name)).toBeTruthy();
    const rows = within(team).getAllByRole("listitem");
    expect(rows.map((r) => within(r).getByRole("heading", { level: 3 }).textContent)).toEqual(byName(overview.agents, "team"));
  });

  it("agents show status as a symbol and word", async () => {
    await mountTeam();
    const team = screen.getByRole("list", { name: "Team agents" });
    const status = team.querySelector(".hv-status") as HTMLElement;
    expect(status.querySelector('[aria-hidden="true"]')?.textContent).toBe("●");
    expect(status.textContent).toContain("Working");
    const manager = screen.getByRole("region", { name: "Manager" });
    expect(manager.querySelector(".hv-status")?.textContent).toMatch(/○\s*Idle/);
    for (const avatar of document.querySelectorAll(".hv-ring")) expect(avatar.closest('[aria-hidden="true"]')).toBeTruthy();
  });

  it("row actions include the item name", async () => {
    await mountTeam();
    expect(screen.getByRole("button", { name: "Pause Developer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop Explorer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Start Metro/ })).toBeTruthy();
  });

  it("opens a shell from the keyboard", async () => {
    await mountTeam();
    const user = userEvent.setup();
    const row = screen.getByRole("button", { name: /^Start Metro/ });
    row.focus();
    await user.keyboard("{Enter}");
    await settle();
    expect(screen.getByRole("heading", { level: 2, name: "Start Metro" })).toBeTruthy();
    expect(row.getAttribute("aria-current")).toBe("true");
    screen.getByRole("button", { name: /^Team overview/ }).focus();
    await user.keyboard(" ");
    await settle();
    expect(screen.getByRole("heading", { level: 2, name: "Working now" })).toBeTruthy();
  });

  it("explains an empty team", async () => {
    overview.agents = overview.agents.filter((a) => a.kind === "manager");
    await mountTeam();
    expect(screen.getByRole("heading", { level: 2, name: "Nobody is working" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "No team agents" })).toBeTruthy();
    expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
  });

  it("a failed load says so and offers Try again", async () => {
    failing = true;
    await mountTeam();
    const alert = await screen.findByRole("alert", {}, { timeout: 4000 });
    expect(alert.textContent).toMatch(/Couldn't load the team/);
    failing = false;
    await userEvent.setup().click(within(alert).getByRole("button", { name: "Try again" }));
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("list", { name: "Team agents" })).toBeTruthy();
  });
});
