import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptionStrip } from "@/components/shell/CaptionStrip";
import { NavDrawer } from "@/components/shell/NavDrawer";
import { PageHeader } from "@/components/shell/PageHeader";
import { Rail } from "@/components/shell/Rail";
import { Sidebar } from "@/components/shell/Sidebar";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { LiveStream, setStream } from "@/lib/stream";
import { useApp } from "@/store";
import { SECTIONS, VIEWS, sectionOf } from "@/views/registry";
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

const ws = (slug: string, name: string, archived = false) => ({ slug, name, path: `C:/${slug}`, color: "yellow", icon: "◆", priority: "normal", paused: false, archived, created: "" });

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

describe("sections", () => {
  it("every view belongs to a section and sections are contiguous", () => {
    const ids = SECTIONS.map((s) => s.id);
    for (const v of VIEWS) expect(ids, v.id).toContain(v.section);
    const runs = VIEWS.map((v) => v.section).filter((s, i, all) => i === 0 || all[i - 1] !== s);
    expect(runs).toEqual(ids);
    for (const s of SECTIONS) expect(VIEWS.find((v) => v.section === s.id)?.id, s.id).toBe(s.firstView);
  });

  it("sectionOf maps activity to team and github to code", () => {
    expect(sectionOf("activity")).toBe("team");
    expect(sectionOf("github")).toBe("code");
    expect(sectionOf("notes")).toBe("tasks");
    expect(sectionOf("team")).toBe("team");
    expect(sectionOf("home")).toBe("workspaces");
  });

  it("puts Workspaces and Settings at the bottom and gives every section a description", () => {
    expect(SECTIONS.filter((s) => s.bottom).map((s) => s.id)).toEqual(["workspaces", "settings"]);
    for (const s of SECTIONS) expect(s.description, s.id).toBeTruthy();
  });
});

describe("PageHeader", () => {
  it("breadcrumb names the workspace and section", async () => {
    useApp.setState({ view: "review" });
    render(wrap(<PageHeader title="Review" />));
    await settle();
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(crumbs.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Demo", "Tasks"]);
    fireEvent.click(crumbs.getByRole("button", { name: "Tasks" }));
    expect(useApp.getState().view).toBe("board");
    fireEvent.click(crumbs.getByRole("button", { name: "Demo" }));
    expect(useApp.getState().palette).toBe("workspaces");
  });

  it("breadcrumb for settings and home shows the section only", async () => {
    useApp.setState({ view: "settings" });
    render(wrap(<PageHeader title="Settings" />));
    await settle();
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(crumbs.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Settings"]);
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
    const drawer = screen.getByRole("dialog", { name: "Menu" });
    expect(drawer.id).toBe("nav-drawer");
    expect(drawer.getAttribute("data-side")).toBe("left");
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    expect(within(drawer).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(SECTIONS.map((s) => s.title));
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
    expect(within(drawer).getByRole("button", { name: "Board" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(within(drawer).getByRole("button", { name: "Memory" }));
    expect(useApp.getState().view).toBe("memory");
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
  });

  it("nav drawer arrow keys move focus without changing the view", async () => {
    render(wrap(<><CaptionStrip /><NavDrawer /></>));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    const drawer = screen.getByRole("dialog", { name: "Menu" });
    const first = within(drawer).getByRole("button", { name: "Claude" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(within(drawer).getByRole("button", { name: "Board" }));
    expect(useApp.getState().view).toBe("board");
  });
});

describe("sidebar", () => {
  it("Workspaces sidebar lists recent workspaces", async () => {
    fake.extra = [[/^\/api\/workspaces$/, [ws("demo", "Demo"), ws("shop", "Shop"), ws("old", "Old", true)]]];
    useApp.setState({ view: "home", recent: ["shop", "old", "gone", "demo"] });
    render(wrap(<Sidebar section="workspaces" />));
    await settle();
    const nav = within(screen.getByRole("navigation", { name: "Workspaces pages" }));
    expect(nav.getByRole("heading", { level: 2, name: "Workspaces" })).toBeTruthy();
    expect(nav.getAllByRole("button").map((b) => b.textContent)).toEqual(["Shop", "Demo", "All workspaces"]);
    expect(nav.getByRole("button", { name: "All workspaces" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(nav.getByRole("button", { name: "Shop" }));
    expect(useApp.getState().slug).toBe("shop");
  });

  it("Code sidebar shows the current branch", async () => {
    useApp.setState({ view: "files" });
    render(wrap(<Sidebar section="code" />));
    await settle();
    const nav = within(screen.getByRole("navigation", { name: "Code pages" }));
    expect(nav.getAllByRole("button", { name: /Source control|Files|GitHub/ }).length).toBe(3);
    fireEvent.click(nav.getByRole("button", { name: /main/ }));
    expect(useApp.getState().view).toBe("git");
  });

  it("the Workspaces sidebar has no branch button", async () => {
    useApp.setState({ view: "home" });
    render(wrap(<Sidebar section="workspaces" />));
    await settle();
    expect(screen.queryByRole("button", { name: /main/ })).toBeNull();
  });
});

describe("rail tips", () => {
  it("rail tip shows on focus and Escape hides it", () => {
    render(wrap(<Rail />));
    const team = screen.getByRole("button", { name: /^Team/ });
    const tip = document.getElementById(team.getAttribute("aria-describedby")!.split(" ").pop()!)!;
    expect(tip.textContent).toBe(SECTIONS.find((s) => s.id === "team")!.description);
    expect(tip.classList.contains("is-shown")).toBe(false);
    fireEvent.focus(team);
    expect(tip.classList.contains("is-shown")).toBe(true);
    fireEvent.keyDown(team, { key: "Escape" });
    expect(tip.classList.contains("is-shown")).toBe(false);
    fireEvent.mouseEnter(team);
    expect(tip.classList.contains("is-shown")).toBe(true);
    fireEvent.mouseLeave(team);
    expect(tip.classList.contains("is-shown")).toBe(false);
  });
});
