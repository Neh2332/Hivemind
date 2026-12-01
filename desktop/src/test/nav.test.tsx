import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptionStrip } from "@/components/shell/CaptionStrip";
import { NavDrawer } from "@/components/shell/NavDrawer";
import { PageHeader } from "@/components/shell/PageHeader";
import { Sidebar } from "@/components/shell/Sidebar";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { LiveStream, setStream } from "@/lib/stream";
import { useApp } from "@/store";
import { GROUPS, NAV, VIEWS, groupOf, viewMeta } from "@/views/registry";
import { FIXTURES } from "./fixtures";

class FakeApi extends ApiClient {
  extra: [RegExp, unknown][] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    const bare = path.split("?")[0];
    for (const [re, value] of [...this.extra, ...FIXTURES]) if (re.test(bare)) return structuredClone(value) as T;
    if (method !== "GET") return { ok: true } as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

const wrap = (node: ReactNode) => <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>;

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  setStream(new LiveStream(fake));
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  useApp.setState({ slug: "demo", view: "board", palette: null, toolsOpen: false, recent: [] });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("groups", () => {
  it("has the Work, Code, Integrations and Setup groups in that order", () => {
    expect(GROUPS.map((g) => g.title)).toEqual(["Work", "Code", "Integrations", "Setup"]);
    expect(NAV.map((n) => [n.title, n.group])).toEqual([
      ["Home", "work"],
      ["Inbox", "work"],
      ["Review", "work"],
      ["Agents", "work"],
      ["Plans", "work"],
      ["Tasks", "work"],
      ["Notes", "work"],
      ["Workspace", "code"],
      ["Run & preview", "code"],
      ["GitHub", "code"],
      ["History", "code"],
      ["Gelato Connect", "integrations"],
      ["Context", "setup"],
      ["Usage", "setup"],
      ["Environment", "setup"],
      ["Settings", "setup"],
    ]);
  });

  it("maps each row to existing views of its own group and each group to a first view in it", () => {
    for (const n of NAV) {
      expect(n.views, n.id).toContain(n.view);
      for (const id of n.views) expect(viewMeta(id).group, `${n.id}:${id}`).toBe(n.group);
      expect(n.description, n.id).toBeTruthy();
    }
    for (const g of GROUPS) expect(viewMeta(g.firstView).group, g.id).toBe(g.id);
  });

  it("groupOf maps activity to code, notes to work, security to work and home and notifications to no group", () => {
    expect(groupOf("activity")).toBe("code");
    expect(groupOf("notes")).toBe("work");
    expect(groupOf("security")).toBe("work");
    expect(groupOf("notifications")).toBeUndefined();
    expect(groupOf("github")).toBe("code");
    expect(groupOf("gelato-skills")).toBe("integrations");
    expect(groupOf("settings")).toBe("setup");
    expect(groupOf("home")).toBeUndefined();
  });

  it("keeps the views without a sidebar row routable", () => {
    const rowViews = new Set(NAV.flatMap((n) => n.views));
    expect(VIEWS.filter((v) => !rowViews.has(v.id)).map((v) => v.id)).toEqual(["notifications", "home"]);
  });
});

describe("PageHeader", () => {
  it("breadcrumb names the workspace and section", async () => {
    useApp.setState({ view: "review" });
    render(wrap(<PageHeader title="Review" />));
    await settle();
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(crumbs.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Demo", "Work"]);
    fireEvent.click(crumbs.getByRole("button", { name: "Work" }));
    expect(useApp.getState().view).toBe("chat");
    fireEvent.click(crumbs.getByRole("button", { name: "Demo" }));
    expect(useApp.getState().palette).toBe("workspaces");
  });

  it("breadcrumb for settings shows the group only and for home shows the page", async () => {
    useApp.setState({ view: "settings" });
    const { unmount } = render(wrap(<PageHeader title="Settings" />));
    await settle();
    const crumbs = () => within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(crumbs().getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Setup"]);
    unmount();
    useApp.setState({ view: "home" });
    render(wrap(<PageHeader title="Workspaces" />));
    await settle();
    expect(crumbs().getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Workspaces"]);
  });

  it("PageHeader shows the view description", async () => {
    render(wrap(<PageHeader title="Board" />));
    await settle();
    expect(screen.getByText("Tasks by status")).toBeTruthy();
  });

  it("the heading can take focus", async () => {
    render(wrap(<PageHeader title="Board" />));
    await settle();
    expect(screen.getByRole("heading", { level: 1, name: "Board" }).getAttribute("tabindex")).toBe("-1");
  });
});

describe("compact navigation", () => {
  it("Menu opens the nav drawer and Escape returns focus to Menu", async () => {
    render(wrap(<><CaptionStrip /><NavDrawer /></>));
    await settle();
    const menu = screen.getByRole("button", { name: "Menu" });
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    expect(menu.getAttribute("aria-controls")).toBe("nav-drawer");
    menu.focus();
    fireEvent.click(menu);
    await settle();
    const drawer = screen.getByRole("dialog", { name: "Menu" });
    expect(drawer.id).toBe("nav-drawer");
    expect(drawer.getAttribute("data-side")).toBe("left");
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    expect(within(drawer).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(GROUPS.map((g) => g.title));
    fireEvent.keyDown(document.activeElement ?? window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
    expect(document.activeElement).toBe(menu);
    expect(menu.getAttribute("aria-expanded")).toBe("false");
  });

  it("a view button in the nav drawer goes there and closes the drawer", async () => {
    render(wrap(<><CaptionStrip /><NavDrawer /></>));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    const drawer = screen.getByRole("dialog", { name: "Menu" });
    expect(within(drawer).getByRole("button", { name: "Tasks" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(within(drawer).getByRole("button", { name: /^Review/ }));
    expect(useApp.getState().view).toBe("review");
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
  });

  it("nav drawer arrow keys move focus without changing the view", async () => {
    render(wrap(<><CaptionStrip /><NavDrawer /></>));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    const drawer = screen.getByRole("dialog", { name: "Menu" });
    const first = within(drawer).getByRole("button", { name: "Home" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(within(drawer).getByRole("button", { name: /^Inbox/ }));
    expect(useApp.getState().view).toBe("board");
  });
});

describe("sidebar", () => {
  const card = () => document.querySelector<HTMLElement>(".hm-account")!;

  it("the account card shows the workspace and branch and opens Workspaces", async () => {
    render(wrap(<Sidebar />));
    await settle();
    expect(card().querySelector(".hm-account-name")!.textContent).toBe("Demo");
    expect(card().querySelector(".hm-account-meta")!.textContent).toBe("main");
    expect(card().getAttribute("aria-current")).toBeNull();
    fireEvent.click(card());
    expect(useApp.getState().view).toBe("home");
    expect(card().getAttribute("aria-current")).toBe("page");
  });

  it("the account card stays usable without a workspace", async () => {
    useApp.setState({ slug: null, view: "settings" });
    render(wrap(<Sidebar />));
    await settle();
    expect(card().querySelector(".hm-account-name")!.textContent).toBe("No workspace open");
    expect(card().querySelector(".hm-account-meta")).toBeNull();
    fireEvent.click(card());
    expect(useApp.getState().view).toBe("home");
  });

  it("the logo search button opens the command palette", async () => {
    render(wrap(<Sidebar />));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Search anything/ }));
    expect(useApp.getState().palette).toBe("commands");
  });

  it("the bell opens Notifications", async () => {
    render(wrap(<Sidebar />));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    expect(useApp.getState().view).toBe("notifications");
  });

  it("has one navigation landmark named Main with the four group captions", async () => {
    render(wrap(<Sidebar />));
    await settle();
    const nav = within(screen.getByRole("navigation", { name: "Main" }));
    expect(nav.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(GROUPS.map((g) => g.title));
  });

  it("closes the drawer from the search button, the bell and the card", async () => {
    const closed = vi.fn();
    render(wrap(<Sidebar embedded onNavigate={closed} />));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Search anything/ }));
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    fireEvent.click(card());
    expect(closed).toHaveBeenCalledTimes(3);
  });
});
