import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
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
    const list = screen.getByRole("list", { name: "Agents" });
    const rows = within(list).getAllByRole("listitem");
    const names = rows.map((r) => within(r).getByRole("heading", { level: 3 }).textContent);
    expect(names).toEqual([...byName(overview.agents, "manager"), ...byName(overview.agents, "subagent"), ...byName(overview.agents, "team"), "New agent"]);
  });

  it("agents show status as a symbol and word", async () => {
    await mountTeam();
    const list = screen.getByRole("list", { name: "Agents" });
    const developer = within(list).getByRole("heading", { level: 3, name: "Developer" }).closest("li") as HTMLElement;
    expect(developer.textContent).toContain("Working");
    expect(developer.querySelector(".hm-pill")).toBeTruthy();
    const manager = within(list).getByRole("heading", { level: 3, name: "Manager" }).closest("li") as HTMLElement;
    expect(manager.textContent).toContain("Idle");
    expect(manager.textContent).toContain("120k tokens");
  });

  it("the filter counts agents and narrows the list", async () => {
    await mountTeam();
    const user = userEvent.setup();
    const filter = screen.getByRole("tablist", { name: "Filter agents" });
    expect(within(filter).getAllByRole("tab").map((r) => r.textContent)).toEqual(["All3", "Working2", "Waiting0", "Done0"]);
    await user.click(within(filter).getByRole("tab", { name: /^Working/ }));
    const names = within(screen.getByRole("list", { name: "Agents" }))
      .getAllByRole("listitem")
      .map((r) => within(r).getByRole("heading", { level: 3 }).textContent);
    expect(names).toEqual(["Explorer", "Developer"]);
    await user.click(within(filter).getByRole("tab", { name: /^Waiting/ }));
    expect(screen.getByRole("heading", { level: 2, name: "No agents match" })).toBeTruthy();
  });

  it("the New agent card prefills the terminal without submitting", async () => {
    await mountTeam();
    const sent: unknown[] = [];
    const off = on("terminal:send", (d) => sent.push(d));
    await userEvent.setup().click(screen.getByRole("button", { name: "Ask Claude to add an agent" }));
    off();
    expect(sent).toEqual([{ text: "Add a team agent to .hivemind/team.yaml. Name: " }]);
  });

  it("the Channels tab switches the route", async () => {
    await mountTeam();
    await userEvent.setup().click(screen.getByRole("tab", { name: "Channels" }));
    expect(useApp.getState().view).toBe("channels");
  });

  it("the channels route lands on the Channels tab", async () => {
    useApp.setState({ view: "channels" });
    await mountTeam();
    expect(screen.getByRole("tab", { name: "Channels" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("list", { name: "Agents" })).toBeNull();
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
    expect(screen.getByRole("list", { name: "Agents" })).toBeTruthy();
  });

  it("explains an empty team", async () => {
    overview.agents = overview.agents.filter((a) => a.kind === "manager");
    await mountTeam();
    expect(screen.getByText(/The manager uses the built-in helpers/)).toBeTruthy();
    const list = screen.getByRole("list", { name: "Agents" });
    expect(within(list).getAllByRole("listitem").map((r) => within(r).getByRole("heading", { level: 3 }).textContent)).toEqual(["Manager", "New agent"]);
    expect(document.querySelectorAll(".agents-grid .hm-btn--primary")).toHaveLength(1);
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
    expect(screen.getByRole("list", { name: "Agents" })).toBeTruthy();
  });
});
