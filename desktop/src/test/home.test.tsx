import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import type { Workspace } from "@/lib/types";
import { useApp } from "@/store";
import { HomeView } from "@/views/HomeView";
import { axeViolations } from "./a11y";

function workspace(over: Partial<Workspace>): Workspace {
  return { slug: "demo", name: "Demo", path: "C:/demo", color: "yellow", icon: "◆", priority: "normal", paused: false, archived: false, created: 0, ready: true, tasks: 4, active: 2, needs_you: 1, ...over } as Workspace;
}

let list: Workspace[] = [];
let failing = false;

class FakeApi extends ApiClient {
  calls: { method: string; path: string; body?: unknown }[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.calls.push({ method, path, body });
    if (method === "GET" && path.startsWith("/api/workspaces")) {
      if (failing) throw new Error("server down");
      return structuredClone(list) as T;
    }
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
  list = [workspace({})];
  useApp.setState({ slug: null, view: "home", recent: [] });
  useToasts.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
}

async function mountHome() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <HomeView />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
  return view;
}

const patches = () => fake.calls.filter((c) => c.method === "PATCH");

describe("Home view", () => {
  it("home has no axe violations", async () => {
    const { container } = await mountHome();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("the heading is Workspaces and the page still says Your hives", async () => {
    await mountHome();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Workspaces");
    expect(screen.getByText(/Your hives/)).toBeTruthy();
  });

  it("one primary action", async () => {
    const { container } = await mountHome();
    const primary = container.querySelectorAll(".btn.primary");
    expect(primary).toHaveLength(1);
    expect(primary[0].textContent).toContain("Add a workspace…");
  });

  it("archive toggle is its own button", async () => {
    await mountHome();
    const archive = screen.getByRole("button", { name: "Archive Demo" });
    expect(archive.parentElement?.closest("button")).toBeNull();
    const open = screen.getByRole("button", { name: /^Demo/ });
    expect(open.contains(archive)).toBe(false);
  });

  it("row actions include the item name", async () => {
    list = [workspace({}), workspace({ slug: "shop", name: "Shop", path: "C:/shop" })];
    await mountHome();
    expect(screen.getByRole("button", { name: /^Demo/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Shop/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Archive Demo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Archive Shop" })).toBeTruthy();
  });

  it("the workspace cards are a list", async () => {
    list = [workspace({}), workspace({ slug: "shop", name: "Shop", path: "C:/shop" })];
    await mountHome();
    const cards = screen.getByRole("list", { name: "Workspaces" });
    expect(cards.querySelectorAll(":scope > li")).toHaveLength(2);
  });

  it("an archived workspace can be unarchived by keyboard", async () => {
    list = [workspace({ slug: "old", name: "Old", path: "C:/old", archived: true })];
    await mountHome();
    const open = screen.getByRole("button", { name: /^Old/ }) as HTMLButtonElement;
    expect(open.disabled).toBe(true);
    expect(open.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(open.getAttribute("aria-describedby")!)?.textContent).toMatch(/Unarchive/);
    const user = userEvent.setup();
    const unarchive = screen.getByRole("button", { name: "Unarchive Old" });
    for (let i = 0; i < 10 && document.activeElement !== unarchive; i++) await user.tab();
    expect(document.activeElement).toBe(unarchive);
    await user.keyboard("{Enter}");
    await settle();
    expect(patches()).toEqual([{ method: "PATCH", path: "/api/workspaces/old", body: { archived: false } }]);
  });

  it("Archive shows an Undo action", async () => {
    await mountHome();
    fireEvent.click(screen.getByRole("button", { name: "Archive Demo" }));
    await settle();
    expect(patches()).toEqual([{ method: "PATCH", path: "/api/workspaces/demo", body: { archived: true } }]);
    const shown = useToasts.getState().toasts.find((t) => t.title === "Archived Demo");
    expect(shown?.action?.label).toBe("Undo");
    act(() => shown!.action!.run());
    await settle();
    expect(patches()[1]).toEqual({ method: "PATCH", path: "/api/workspaces/demo", body: { archived: false } });
  });

  it("archive keeps focus on the next card", async () => {
    list = [workspace({ slug: "a", name: "Alpha", path: "C:/a" }), workspace({ slug: "b", name: "Beta", path: "C:/b" })];
    await mountHome();
    const archiveAlpha = screen.getByRole("button", { name: "Archive Alpha" });
    archiveAlpha.focus();
    list = [list[1]];
    fireEvent.click(archiveAlpha);
    await settle();
    expect(screen.queryByRole("button", { name: "Archive Alpha" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Beta/ }));
    list = [];
    fireEvent.click(screen.getByRole("button", { name: "Archive Beta" }));
    await settle();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Workspaces" }));
  });

  it("explains an empty list", async () => {
    list = [];
    await mountHome();
    expect(screen.getByRole("heading", { level: 2, name: "Start your first hive" })).toBeTruthy();
    expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
  });

  it("a failed load says so and offers Try again", async () => {
    failing = true;
    await mountHome();
    const alert = await screen.findByRole("alert", {}, { timeout: 4000 });
    expect(alert.textContent).toMatch(/Couldn't load your workspaces/);
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Archive Demo" })).toBeTruthy();
  });
});
