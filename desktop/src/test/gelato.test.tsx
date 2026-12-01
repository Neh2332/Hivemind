import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { NavDrawer, useNavDrawer } from "@/components/shell/NavDrawer";
import { Sidebar } from "@/components/shell/Sidebar";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { buildCommands } from "@/lib/commands";
import { useDialogs } from "@/lib/dialogs";
import { useGelatoUi } from "@/lib/gelato";
import { queryClient } from "@/lib/queries";
import { LiveStream, setStream } from "@/lib/stream";
import { useToasts } from "@/lib/toast";
import { type ViewId, useApp } from "@/store";
import { ViewHost } from "@/views/ViewHost";
import {
  FIXTURES,
  GELATO_EMPTY_STATION,
  GELATO_HOSTILE_STATION,
  GELATO_NOTINSTALLED_STATION,
  GELATO_SESSION,
  GELATO_SIGNEDOUT_STATION,
  GELATO_SKILLS,
  GELATO_STATION,
  HOSTILE,
  TOOLKIT_GELATO_OFF,
} from "./fixtures";

const boom = vi.hoisted(() => ({ on: false }));

vi.mock("@/views/MemoryView", () => ({
  MemoryView: () => {
    if (boom.on) throw new Error("boom");
    return <p>Memory page</p>;
  },
}));

class FakeApi extends ApiClient {
  calls: [string, string, unknown][] = [];
  routes: [RegExp, unknown][] = [];
  fail: [RegExp, ApiError] | null = null;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const bare = path.split("?")[0];
    this.calls.push([method, bare, body]);
    if (this.fail && method !== "GET" && this.fail[0].test(bare)) throw this.fail[1];
    if (method !== "GET") return { ok: true, request_id: "r-1" } as T;
    for (const [re, value] of [...this.routes, ...FIXTURES]) {
      if (!re.test(bare)) continue;
      if (value instanceof Error) throw value;
      if (value instanceof Promise) return value as Promise<T>;
      return structuredClone(value) as T;
    }
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;
const posts = () => fake.calls.filter(([m]) => m !== "GET").map(([m, p, b]) => [m, p, b]);

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

async function show(view: ViewId, station?: unknown) {
  if (station) fake.routes.push([/\/gelato$/, station]);
  useApp.setState({ slug: "demo", view, openTask: null });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <ViewHost />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
  return utils;
}

beforeAll(() => {
  setStream(new LiveStream(new FakeApi()));
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  useToasts.setState({ toasts: [] });
  useDialogs.setState({ named: null, confirm: null });
  useGelatoUi.setState({ area: "orders", ask: null, draft: null });
  useNavDrawer.setState({ open: false });
  useApp.setState({ toolsOpen: false });
  boom.on = false;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("sidebar and palette", () => {
  const renderSidebar = async () => {
    useApp.setState({ slug: "demo", view: "home" });
    render(
      <QueryClientProvider client={queryClient}>
        <Sidebar />
      </QueryClientProvider>,
    );
    await settle();
    return within(screen.getByRole("navigation", { name: "Main" }));
  };

  it("hides Gelato Connect when the station is off", async () => {
    fake.routes.push([/\/toolkit$/, TOOLKIT_GELATO_OFF]);
    const nav = await renderSidebar();
    expect(nav.queryByRole("button", { name: /^Gelato/ })).toBeNull();
    expect(nav.queryByRole("heading", { name: "Integrations" })).toBeNull();
  });

  it("shows Gelato Connect with IconBox and the drafts badge when on", async () => {
    const nav = await renderSidebar();
    const button = nav.getByRole("button", { name: "Gelato Connect, 1 Gelato draft waiting for you" });
    expect(within(button).getByRole("img", { name: "1 Gelato draft waiting for you" }).textContent).toBe("!1");
    const svg = button.querySelector("svg")!;
    expect([...svg.querySelectorAll("path")].map((p) => p.getAttribute("d"))).toEqual(["M3 7.5l9-4.5 9 4.5v9L12 21l-9-4.5z", "M3 7.5l9 4.5 9-4.5M12 12v9"]);
    expect(svg.getAttribute("class") ?? "").not.toMatch(/lucide/);
  });

  it("nav drawer hides Gelato when off", async () => {
    const renderDrawer = async () => {
      useApp.setState({ slug: "demo", view: "home" });
      useNavDrawer.setState({ open: true });
      render(
        <QueryClientProvider client={queryClient}>
          <NavDrawer />
        </QueryClientProvider>,
      );
      await settle();
      return within(screen.getByRole("dialog", { name: "Menu" }));
    };
    fake.routes.push([/\/toolkit$/, TOOLKIT_GELATO_OFF]);
    let drawer = await renderDrawer();
    expect(drawer.queryByRole("heading", { name: "Integrations" })).toBeNull();
    expect(drawer.queryByRole("button", { name: /^Gelato Connect/ })).toBeNull();
    cleanup();
    queryClient.clear();
    fake.routes.length = 0;
    drawer = await renderDrawer();
    expect(drawer.getByRole("heading", { name: "Integrations" })).toBeTruthy();
    expect(drawer.getByRole("button", { name: /^Gelato Connect/ })).toBeTruthy();
  });

  it("offers the palette commands only when on", async () => {
    useApp.setState({ slug: "demo" });
    queryClient.setQueryData(["toolkit", "demo"], TOOLKIT_GELATO_OFF);
    expect(buildCommands().some((c) => c.group === "Gelato")).toBe(false);
    queryClient.setQueryData(["toolkit", "demo"], FIXTURES.find(([re]) => re.test("/api/ws/demo/toolkit"))![1]);
    expect(buildCommands().filter((c) => c.group === "Gelato").map((c) => c.id)).toEqual(["gelato.refresh", "gelato.ask"]);
  });
});

describe("GelatoOff", () => {
  it("GelatoOff offers Turn on", async () => {
    fake.routes.push([/\/toolkit$/, TOOLKIT_GELATO_OFF]);
    await show("gelato");
    expect(screen.getByText("Gelato is off in this workspace.")).toBeTruthy();
    expect(screen.queryByText(/Workspaces lists/)).toBeNull();
    expect(screen.queryByText(/without asking/)).toBeNull();
    expect(screen.getByText(/The Environment and tools drawer lists every tool in this workspace\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await settle();
    expect(posts()).toEqual([["PATCH", "/api/ws/demo/toolkit", { tool: "gelato", enabled: true }]]);
    fireEvent.click(screen.getByRole("button", { name: "Open Environment and tools" }));
    expect(useApp.getState().toolsOpen).toBe(true);
  });

  it("Gelato shows a heading while the toolkit loads and an alert when it fails", async () => {
    fake.routes.push([/\/toolkit$/, new Promise(() => undefined)]);
    useApp.setState({ slug: "demo", view: "gelato", openTask: null });
    render(
      <QueryClientProvider client={queryClient}>
        <ViewHost />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Gelato" })).toBeTruthy();
    expect(document.querySelector('[aria-busy="true"]')!.textContent).toMatch(/Loading Gelato/);
    cleanup();
    queryClient.clear();
    fake.routes.length = 0;
    fake.routes.push([/\/toolkit$/, new ApiError(500, "toolkit broke")]);
    useApp.setState({ slug: "demo", view: "gelato-drafts" });
    render(
      <QueryClientProvider client={queryClient}>
        <ViewHost />
      </QueryClientProvider>,
    );
    const alert = await screen.findByRole("alert", {}, { timeout: 4000 });
    expect(within(alert).getByText(/toolkit broke/)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Gelato drafts" })).toBeTruthy();
    fake.routes.length = 0;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText(/toolkit broke/)).toBeNull(), { timeout: 4000 });
    expect(screen.queryByText(/Loading Gelato/)).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Gelato drafts" })).toBeTruthy();
  });

  it("the four Gelato pages share one tab strip that follows the view", async () => {
    for (const [view, tab] of [
      ["gelato", "Overview"],
      ["gelato-area", "Dashboards"],
      ["gelato-drafts", "Drafts"],
      ["gelato-skills", "Skills"],
    ] as const) {
      await show(view);
      const tabs = within(screen.getByRole("tablist", { name: "Gelato Connect sections" })).getAllByRole("tab");
      expect(tabs.map((t) => t.textContent)).toEqual(["Overview", "Dashboards", "Drafts", "Skills"]);
      expect(tabs.filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.textContent)).toEqual([tab]);
      cleanup();
      queryClient.clear();
    }
    await show("gelato");
    fireEvent.click(screen.getByRole("tab", { name: "Drafts" }));
    expect(useApp.getState().view).toBe("gelato-drafts");
  });

  it("every Gelato page renders past the gate with its own heading", async () => {
    for (const [view, title] of [
      ["gelato-area", "Gelato dashboards"],
      ["gelato-drafts", "Gelato drafts"],
      ["gelato-skills", "Gelato skills"],
    ] as const) {
      await show(view);
      expect(screen.queryByText(/Loading Gelato/)).toBeNull();
      expect(screen.getByRole("heading", { level: 1, name: title })).toBeTruthy();
      cleanup();
      queryClient.clear();
    }
  });

  it("switches to GelatoOff when the station turns off while a view is open", async () => {
    await show("gelato");
    expect(screen.getByRole("button", { name: "Refresh all" })).toBeTruthy();
    await act(async () => {
      queryClient.setQueryData(["toolkit", "demo"], TOOLKIT_GELATO_OFF);
    });
    await settle();
    expect(screen.getByText("Gelato is off in this workspace.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Refresh all" })).toBeNull();
  });
});

describe("overview states", () => {
  it("signed in lists each session with its facility, tier and expiry", async () => {
    await show("gelato");
    const card = within(screen.getByRole("region", { name: "Session" }));
    expect(card.getByText("Signed in")).toBeTruthy();
    expect(card.getByText("Acme Print (ABC)")).toBeTruthy();
    expect(card.getByText(/Read only/)).toBeTruthy();
    expect(card.getByText(/Expires .+ \(in 4[12] min\)/)).toBeTruthy();
    expect(card.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ask Claude…" }).className).toContain("primary");
    expect(document.querySelectorAll(".view-body .btn.primary, .view-header .btn.primary")).toHaveLength(1);
  });

  it("no session shows Signed out with Sign in… as the one primary", async () => {
    await show("gelato", GELATO_SIGNEDOUT_STATION);
    const card = within(screen.getByRole("region", { name: "Session" }));
    expect(card.getByText("Signed out")).toBeTruthy();
    expect(card.getByRole("button", { name: "Sign in…" }).className).toContain("primary");
    expect(screen.getByRole("button", { name: "Ask Claude…" }).className).not.toContain("primary");
    expect(card.queryByRole("button", { name: "Sign out" })).toBeNull();
  });

  it("expired sessions show Expired and Sign in again…", async () => {
    const expired = { ...GELATO_SESSION, sessions: [{ ...GELATO_SESSION.sessions[0], expires_at: new Date(Date.now() - 60_000).toISOString() }] };
    await show("gelato", { ...GELATO_STATION, session: expired });
    const card = within(screen.getByRole("region", { name: "Session" }));
    expect(card.getByText("Expired")).toBeTruthy();
    expect(card.getByText(/Expired at \d/)).toBeTruthy();
    expect(card.getByRole("button", { name: "Sign in again…" }).className).toContain("primary");
  });

  it("Sign in… posts the optional facility code", async () => {
    await show("gelato", GELATO_SIGNEDOUT_STATION);
    fireEvent.click(screen.getByRole("button", { name: "Sign in…" }));
    fireEvent.change(screen.getByLabelText("Facility code (optional)"), { target: { value: " ABC " } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await settle();
    expect(posts()).toEqual([["POST", "/api/ws/demo/gelato/session", { action: "sign-in", facility: "ABC" }]]);
    expect(screen.queryByLabelText("Facility code (optional)")).toBeNull();
  });

  it("Check session and Sign out post their actions", async () => {
    await show("gelato");
    fireEvent.click(screen.getByRole("button", { name: "Check session" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await settle();
    expect(posts()).toEqual([
      ["POST", "/api/ws/demo/gelato/session", { action: "status" }],
      ["POST", "/api/ws/demo/gelato/session", { action: "sign-out" }],
    ]);
  });

  it("shows each area tile with its status word", async () => {
    await show("gelato");
    const areas = within(screen.getByRole("region", { name: "Dashboards" }));
    const tiles = areas.getAllByRole("listitem").filter((li) => li.classList.contains("gelato-tile"));
    expect(tiles.map((t) => t.querySelector(".hm-pill")!.textContent)).toEqual(["✓ Fresh", "! Stale", "↻ Refreshing", "! Timed out"]);
    expect(areas.getByText("Orders 50+")).toBeTruthy();
    expect(areas.getByText(/No answer after 15 minutes/)).toBeTruthy();
    expect((areas.getByRole("button", { name: "Refresh Inventory and procurement" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("empty station shows No data tiles and no drafts", async () => {
    await show("gelato", GELATO_EMPTY_STATION);
    expect(screen.getAllByText("No data")).toHaveLength(4);
    expect(screen.getByText(/No drafts. When you ask Claude for a change/)).toBeTruthy();
  });

  it("drafts card counts waiting drafts, reviews one and warns about orphans", async () => {
    await show("gelato");
    const card = within(screen.getByRole("region", { name: "Drafts" }));
    expect(card.getByText("1 waiting for you")).toBeTruthy();
    expect(card.getByText("Waiting for you")).toBeTruthy();
    expect(card.getByText(/Claude reported a change you didn't confirm here: d-0099/)).toBeTruthy();
    fireEvent.click(card.getByRole("button", { name: "Review Raise order 1042 to express" }));
    expect(useApp.getState().view).toBe("gelato-drafts");
    expect(useGelatoUi.getState().draft).toBe("d-0001");
  });

  it("gate banner names the reason and the matching button", async () => {
    await show("gelato", { ...GELATO_STATION, gate: "Answer the open approval first." });
    const banner = screen.getByText(/Can't send to Claude right now: Answer the open approval first\./).closest(".gelato-banner")!;
    fireEvent.click(within(banner as HTMLElement).getByRole("button", { name: "Go to approvals" }));
    expect(useApp.getState().view).toBe("review");
  });

  it("Hivemind typed reason shows the banner without a button", async () => {
    await show("gelato", { ...GELATO_STATION, gate: "Hivemind just typed into Claude. Try again in a few seconds." });
    const banner = screen.getByText(/Can't send to Claude right now: Hivemind just typed into Claude/).closest(".gelato-banner")!;
    expect(within(banner as HTMLElement).queryByRole("button")).toBeNull();
  });

  it("not-installed state shows the steps, Open Claude and Hide Gelato here", async () => {
    await show("gelato", GELATO_NOTINSTALLED_STATION);
    expect(screen.getByRole("heading", { name: "Gelato isn't installed for this Claude account." })).toBeTruthy();
    expect(screen.getByText(/type \/plugin and install gelato-connect-apis from the gelato-connect marketplace/)).toBeTruthy();
    expect(screen.getByText("Or press Run Gelato setup if the setup plugin is installed.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Claude" }).className).toContain("primary");
    expect(screen.getByRole("button", { name: "Run Gelato setup…" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Refresh all" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Session" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide Gelato here" }));
    await settle();
    expect(posts()).toEqual([["PATCH", "/api/ws/demo/toolkit", { tool: "gelato", enabled: false }]]);
  });

  it("not-installed state hides Run Gelato setup without the setup plugin, and runs it after a confirm", async () => {
    fake.routes.push([/\/gelato\/skills$/, { ...GELATO_SKILLS, plugins: [] }]);
    await show("gelato", GELATO_NOTINSTALLED_STATION);
    expect(screen.queryByRole("button", { name: "Run Gelato setup…" })).toBeNull();
    cleanup();
    queryClient.clear();
    fake.routes.length = 0;
    await show("gelato", GELATO_NOTINSTALLED_STATION);
    fireEvent.click(screen.getByRole("button", { name: "Run Gelato setup…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Run setup" }));
    await settle();
    expect(posts().map(([m, p]) => [m, p])).toEqual([["POST", "/api/ws/demo/gelato/setup"]]);
  });

  it("disabled state says how to enable it", async () => {
    await show("gelato", { ...GELATO_STATION, plugin: { installed: true, version: "1.12.0", enabled: "off", problem: "" } });
    expect(screen.getByRole("heading", { name: "Gelato is installed but turned off in Claude's plugin settings." })).toBeTruthy();
    expect(screen.getByText("Type /plugin and enable gelato-connect-apis.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Claude" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hide Gelato here" })).toBeNull();
  });

  it("the session card makes no claim about queries without asking", async () => {
    await show("gelato");
    expect(screen.queryByText(/without asking/)).toBeNull();
    expect(screen.queryByRole("button", { name: /for queries/ })).toBeNull();
  });

  it("orphans are capped at 5 with a count", async () => {
    const orphans = Array.from({ length: 8 }, (_, i) => ({ id: `d-90${i}`, status: "done", finished_at: "" }));
    await show("gelato", { ...GELATO_STATION, orphans });
    const card = within(screen.getByRole("region", { name: "Drafts" }));
    expect(card.getAllByText(/Claude reported a change you didn't confirm here: d-90\d/)).toHaveLength(5);
    expect(card.queryByText(/d-905/)).toBeNull();
    expect(card.getByText("and 3 more")).toBeTruthy();
    const live = card.getByRole("status");
    expect(live.textContent).toBe("8 changes you didn't confirm here");
    expect(live.textContent).not.toMatch(/d-90/);
  });

  it("a draft row shows its kind before the title", async () => {
    await show("gelato");
    const rows = [...document.querySelectorAll<HTMLElement>(".gelato-draft")];
    const texts = (li: HTMLElement) => [...li.children].map((c) => c.textContent);
    expect(texts(rows[0]).slice(0, 2)).toEqual(["● Change", "Raise order 1042 to express"]);
    expect(texts(rows[1]).slice(0, 2)).toEqual(["! Delete", "Cancel print job 77"]);
    expect(rows[0].children[0].classList.contains("hm-pill")).toBe(true);
  });
});

describe("actions", () => {
  it("Refresh all posts four areas", async () => {
    await show("gelato");
    fireEvent.click(screen.getByRole("button", { name: "Refresh all" }));
    await settle();
    expect(posts()).toEqual([["POST", "/api/ws/demo/gelato/refresh", { areas: ["orders", "setup", "inventory", "quotes"] }]]);
  });

  it("a tile Refresh posts only its area", async () => {
    await show("gelato");
    fireEvent.click(screen.getByRole("button", { name: "Refresh Workflows and setup" }));
    await settle();
    expect(posts()).toEqual([["POST", "/api/ws/demo/gelato/refresh", { areas: ["setup"] }]]);
  });

  it("a 409 shows the server's reason in a toast", async () => {
    fake.fail = [/\/gelato\/refresh$/, new ApiError(409, "Orders and print jobs is already refreshing.")];
    await show("gelato");
    fireEvent.click(screen.getByRole("button", { name: "Refresh all" }));
    await settle();
    expect(useToasts.getState().toasts.map((t) => [t.kind, t.title, t.body])).toEqual([["error", "Couldn't refresh Gelato", "Orders and print jobs is already refreshing."]]);
  });

  it("tile Open goes to gelato-area with that area", async () => {
    await show("gelato");
    fireEvent.click(screen.getByRole("button", { name: "Open Quotes and shipping" }));
    expect(useApp.getState().view).toBe("gelato-area");
    expect(useGelatoUi.getState().area).toBe("quotes");
  });

  it("the Ask dialog posts its body and Ctrl+Enter sends", async () => {
    await show("gelato");
    act(() => useGelatoUi.getState().openAsk({ text: "", skill: "gcw-orders" }));
    const box = await screen.findByLabelText("What should Claude do?");
    expect(screen.getByText("Skill: gcw-orders")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send to Claude" }).getAttribute("title")).toBe("Send to Claude (Ctrl+Enter)");
    fireEvent.change(box, { target: { value: "Which orders are late?" } });
    fireEvent.change(screen.getByLabelText("Area (optional)"), { target: { value: "orders" } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    await settle();
    expect(posts()).toEqual([["POST", "/api/ws/demo/gelato/ask", { text: "Which orders are late?", area: "orders", skill: "gcw-orders" }]]);
    expect(useDialogs.getState().named).toBeNull();
    expect(useGelatoUi.getState().ask).toBeNull();
  });

  it("the Ask dialog sends no area or skill when none is chosen, and Cancel clears the prefill", async () => {
    await show("gelato");
    fireEvent.click(screen.getByRole("button", { name: "Ask Claude…" }));
    const box = await screen.findByLabelText("What should Claude do?");
    expect((screen.getByRole("button", { name: "Send to Claude" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send to Claude" }));
    await settle();
    expect(posts()).toEqual([["POST", "/api/ws/demo/gelato/ask", { text: "hello" }]]);
    act(() => useGelatoUi.getState().openAsk({ text: "draft", skill: "x" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(useGelatoUi.getState().ask).toBeNull();
  });

  it("an unknown prefill area or a bad skill name is dropped", async () => {
    await show("gelato");
    act(() => useGelatoUi.getState().openAsk({ text: "hi", area: "evil" as never, skill: "Bad Skill<script>" }));
    await screen.findByLabelText("What should Claude do?");
    expect((screen.getByLabelText("Area (optional)") as HTMLSelectElement).value).toBe("");
    expect(screen.queryByText(/Skill:/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send to Claude" }));
    await settle();
    expect(posts()).toEqual([["POST", "/api/ws/demo/gelato/ask", { text: "hi" }]]);
    act(() => useGelatoUi.getState().openAsk({ text: "hi", area: "quotes", skill: `a${"b".repeat(81)}` }));
    await screen.findByLabelText("What should Claude do?");
    expect((screen.getByLabelText("Area (optional)") as HTMLSelectElement).value).toBe("quotes");
    expect(screen.queryByText(/Skill:/)).toBeNull();
  });

  it("every button is reachable with Tab", async () => {
    await show("gelato");
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".view button")].filter((b) => !b.disabled && b.getAttribute("role") !== "tab");
    expect(buttons.length).toBeGreaterThan(8);
    for (const b of buttons) expect(b.tabIndex, b.textContent ?? "").toBeGreaterThanOrEqual(0);
  });
});

describe("untrusted data", () => {
  it("hostile data renders as text with no links", async () => {
    const { container } = await show("gelato", GELATO_HOSTILE_STATION);
    expect(container.querySelectorAll("a, img, script, iframe")).toHaveLength(0);
    expect(screen.getAllByText((_, el) => !!el && el.children.length === 0 && (el.textContent ?? "").includes("<script>alert(1)</script>")).length).toBeGreaterThan(0);
    expect(screen.getByText(/Claude reported a change you didn't confirm here: javascript:alert\(1\)/)).toBeTruthy();
    expect(screen.getAllByText((_, el) => !!el && el.children.length === 0 && (el.textContent ?? "").includes(HOSTILE)).length).toBeGreaterThan(2);
    expect(container.innerHTML).not.toMatch(/<(a|img|script)[\s>]/i);
  });

  it("a session with no facility shows Unknown facility", async () => {
    await show("gelato", GELATO_HOSTILE_STATION);
    const card = within(screen.getByRole("region", { name: "Session" }));
    expect(card.getByText("Unknown facility")).toBeTruthy();
    expect(card.getAllByRole("listitem")).toHaveLength(2);
  });

  it("a view that throws shows an error pane and keeps the shell", async () => {
    boom.on = true;
    useApp.setState({ slug: "demo", view: "memory", openTask: null });
    render(
      <QueryClientProvider client={queryClient}>
        <Sidebar />
        <ViewHost />
      </QueryClientProvider>,
    );
    await settle();
    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("This page hit an error.")).toBeTruthy();
    const rail = within(screen.getByRole("navigation", { name: "Main" }));
    expect(rail.getAllByRole("button").length).toBeGreaterThan(3);
    boom.on = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(screen.getByText("Memory page")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    boom.on = true;
    act(() => useApp.setState({ view: "home" }));
    act(() => useApp.setState({ view: "memory" }));
    expect(screen.getByText("This page hit an error.")).toBeTruthy();
    fireEvent.click(rail.getByRole("button", { name: /^Gelato Connect/ }));
    await settle();
    expect(useApp.getState().view).toBe("gelato");
    expect(screen.queryByText("This page hit an error.")).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh all" })).toBeTruthy();
  });

  it("caps an aria-label from data at 200 characters", async () => {
    await show("gelato", GELATO_HOSTILE_STATION);
    const labels = [...document.querySelectorAll("[aria-label]")].map((el) => el.getAttribute("aria-label")!);
    expect(labels.some((l) => l.startsWith("Review <script>"))).toBe(true);
    for (const l of labels) expect(l.length).toBeLessThanOrEqual(200);
  });
});
