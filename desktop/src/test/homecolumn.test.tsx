import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { HomeColumn } from "@/views/HomeColumn";
import { axeViolations } from "./a11y";
import { FIXTURES } from "./fixtures";

let pullsError = "";
let noApprovals = false;

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    const bare = path.split("?")[0];
    if (method !== "GET") return { message: "ok" } as T;
    if (bare.endsWith("/approvals") && noApprovals) return [] as T;
    if (bare.endsWith("/github/pulls")) return { pulls: [], error: pullsError } as T;
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

const mount = async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <HomeColumn />
    </QueryClientProvider>,
  );
  await settle();
  return view;
};

beforeEach(() => {
  setApi(new FakeApi());
  pullsError = "";
  noApprovals = false;
  useApp.setState({ slug: "demo", view: "chat" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("HomeColumn", () => {
  it("lists the waiting approvals", async () => {
    await mount();
    const region = screen.getByRole("region", { name: "Waiting for approval" });
    expect(within(region).getByText("dev would like to run a command")).toBeTruthy();
    expect(within(region).getByText("git push")).toBeTruthy();
  });

  it("hides the approvals region when none are waiting", async () => {
    noApprovals = true;
    await mount();
    expect(screen.queryByRole("region", { name: "Waiting for approval" })).toBeNull();
  });

  it("shows every overview agent with a status word", async () => {
    await mount();
    const list = screen.getByRole("list", { name: "Agents" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(within(list).getByText("Explorer")).toBeTruthy();
    expect(within(list).getByText("Idle")).toBeTruthy();
  });

  it("focuses the terminal for the manager and opens the team from All agents", async () => {
    await mount();
    let focused = 0;
    const off = on("terminal:focus", () => focused++);
    const user = userEvent.setup();
    await user.click(within(screen.getByRole("list", { name: "Agents" })).getByRole("button", { name: /Manager/ }));
    off();
    expect(focused).toBe(1);
    await user.click(screen.getByRole("button", { name: "All agents" }));
    expect(useApp.getState().view).toBe("team");
  });

  it("shows tasks done from the tasks data and opens plans", async () => {
    await mount();
    const tile = screen.getByRole("button", { name: /Plan/ });
    expect(tile.textContent).toMatch(/\d+ of \d+/);
    await userEvent.setup().click(tile);
    expect(useApp.getState().view).toBe("plans");
  });

  it("shows open pull requests and opens the pull request list", async () => {
    await mount();
    const tile = screen.getByRole("button", { name: /Pull requests/ });
    expect(tile.textContent).toContain("open for this repository");
    await userEvent.setup().click(tile);
    expect(useApp.getState().view).toBe("github");
  });

  it("says GitHub is not set up when the pull request call reports an error", async () => {
    pullsError = "gh is not installed";
    await mount();
    const tile = screen.getByRole("button", { name: /Pull requests/ });
    expect(tile.textContent).toContain("GitHub isn't set up for this workspace.");
    expect(tile.textContent).toContain("—");
  });

  it("has no axe violations", async () => {
    const { container } = await mount();
    expect(await axeViolations(container)).toEqual([]);
  });
});
