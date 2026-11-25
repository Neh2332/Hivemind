import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, setApi } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { useGelatoUi } from "@/lib/gelato";
import { queryClient } from "@/lib/queries";
import { LiveStream, setStream } from "@/lib/stream";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { ViewHost } from "@/views/ViewHost";
import { axeViolations } from "./a11y";
import { FIXTURES, GELATO_NOTINSTALLED_SKILLS, GELATO_SKILLS, HOSTILE, HOSTILE_LONG } from "./fixtures";

class FakeApi extends ApiClient {
  calls: [string, string, unknown][] = [];
  routes: [RegExp, unknown][] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const bare = path.split("?")[0];
    this.calls.push([method, bare, body]);
    if (method !== "GET") return { ok: true, request_id: "r-1" } as T;
    for (const [re, value] of [...this.routes, ...FIXTURES]) {
      if (!re.test(bare)) continue;
      if (value instanceof Error) throw value;
      return structuredClone(value) as T;
    }
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;
const posts = () => fake.calls.filter(([m]) => m !== "GET");

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

const plugin = (name: string, version: string, extra: Record<string, unknown> = {}) => ({
  key: `${name}@gelato-connect`,
  name,
  marketplace: "gelato-connect",
  version,
  installed_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-20T10:00:00Z",
  enabled: "on",
  present: true,
  ...extra,
});

const skill = (name: string, area: string, description: string, ops: { command: string; tier: string; summary: string }[] = []) => ({
  plugin: "gelato-connect-apis",
  name,
  description,
  area,
  ops,
});

const RICH = {
  ...GELATO_SKILLS,
  plugins: [
    plugin("gelato-connect-apis", "1.12.0"),
    plugin("gelato-connect-setup", "1.0.3", { enabled: "unset" }),
    plugin("gelato-connect-product-knowledge", "5.2.3", { enabled: "off", present: false }),
  ],
  skills: [
    GELATO_SKILLS.skills[0],
    skill("gcw-workflows", "setup", "List and edit production workflows.", [
      { command: "delete-workflow", tier: "delete", summary: "Delete a workflow" },
      { command: "list-workflows", tier: "query", summary: "List workflows" },
    ]),
    skill("gcw-inventory", "inventory", "Stock levels and purchase orders."),
    skill("gcp-product-catalog", "knowledge", "Product facts for answering questions."),
  ],
};

async function show(skills: unknown = RICH) {
  fake.routes.push([/\/gelato\/skills$/, skills]);
  useApp.setState({ slug: "demo", view: "gelato-skills", openTask: null });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <ViewHost />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
  return utils;
}

const pick = (name: string) => fireEvent.click(within(screen.getByRole("list", { name: "Skills" })).getByRole("button", { name: new RegExp(`^${name}`) }));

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
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("gelato skills view", () => {
  it("plugin and skill lists are lists with names", async () => {
    await show();
    const plugins = within(screen.getByRole("list", { name: "Plugins" }));
    expect(plugins.getAllByRole("listitem")).toHaveLength(3);
    expect(plugins.getByText("gelato-connect-apis")).toBeTruthy();
    const skills = within(screen.getByRole("list", { name: "Skills" }));
    expect(skills.getAllByRole("listitem")).toHaveLength(4);
    expect(skills.getByText("gcw-orders")).toBeTruthy();
  });

  it("plugin rows say On, Off or Not set, the version, and a missing folder", async () => {
    await show();
    const rows = within(screen.getByRole("list", { name: "Plugins" })).getAllByRole("listitem");
    expect(rows[0].textContent).toMatch(/✓ On/);
    expect(rows[0].textContent).toMatch(/1\.12\.0/);
    expect(rows[0].textContent).toMatch(/gelato-connect/);
    expect(rows[1].textContent).toMatch(/\? Not set/);
    expect(rows[2].textContent).toMatch(/○ Off/);
    expect(rows[2].textContent).toMatch(/✕ Folder missing/);
    expect(rows[0].textContent).not.toMatch(/Folder missing/);
  });

  it("update status is a symbol and word", async () => {
    await show();
    const panel = within(screen.getByRole("region", { name: "Updates" }));
    const status = panel.getByText(/Up to date/).closest(".hv-status")!;
    expect(status.querySelector('[aria-hidden="true"]')!.textContent).toBe("✓");
    expect(panel.getByText(/Gelato's own session-start check updates latest.json once a day./)).toBeTruthy();
    cleanup();
    queryClient.clear();
    fake.routes.length = 0;
    await show({ ...RICH, update: { ...RICH.update, available: ["APIs 1.13.0"] } });
    const next = within(screen.getByRole("region", { name: "Updates" }));
    const avail = next.getByText("Update available: APIs 1.13.0").closest(".hv-status")!;
    expect(avail.querySelector('[aria-hidden="true"]')!.textContent).toBe("!");
    expect(next.getByRole("button", { name: "Run setup or update" })).toBeTruthy();
  });

  it("restart needed says which version and offers Open Claude", async () => {
    await show({ ...RICH, update: { installed: { "gelato-connect-apis": "1.13.0" }, latest: {}, checked_at: "", available: [], restart: true } });
    const panel = within(screen.getByRole("region", { name: "Updates" }));
    const status = panel.getByText("Restart Claude to load APIs 1.13.0").closest(".hv-status")!;
    expect(status.querySelector('[aria-hidden="true"]')!.textContent).toBe("!");
    expect(panel.getByRole("button", { name: "Open Claude" })).toBeTruthy();
  });

  it("Run setup or update asks first, then posts setup", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Run setup or update" }));
    await settle();
    expect(posts()).toEqual([]);
    fireEvent.click(within(screen.getByRole("dialog", { name: "Run Gelato setup?" })).getByRole("button", { name: "Run setup" }));
    await settle();
    expect(posts().map(([m, p]) => [m, p])).toEqual([["POST", "/api/ws/demo/gelato/setup"]]);
    expect(useToasts.getState().toasts.map((t) => t.title)).toContain("Sent Gelato setup to Claude");
  });

  it("Run setup or update is disabled with a reason without the setup plugin", async () => {
    await show({ ...RICH, plugins: [RICH.plugins[0]] });
    const btn = screen.getByRole("button", { name: "Run setup or update" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    const reason = document.getElementById(btn.getAttribute("aria-describedby")!)!;
    expect(reason.textContent).toMatch(/gelato-connect-setup/);
    expect(reason.textContent).not.toMatch(/commands above/);
  });

  it("not installed shows the steps and Copy commands", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await show(GELATO_NOTINSTALLED_SKILLS);
    expect(screen.getByRole("heading", { name: "Gelato isn't installed for this Claude account." })).toBeTruthy();
    expect(screen.getByText(/\/plugin marketplace add gelatoas\/gelato-connect-skills-plugin/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask Claude…" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Skills" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open Claude" }).className).toContain("primary");
    expect(document.querySelectorAll(".view .btn.primary")).toHaveLength(1);
    expect(screen.getByText(/Install it with the commands above/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy commands" }));
    await settle();
    expect(writeText).toHaveBeenCalledWith("/plugin marketplace add gelatoas/gelato-connect-skills-plugin\n/plugin install gelato-connect-setup@gelato-connect-skills");
    fireEvent.click(screen.getByRole("button", { name: "Hide Gelato here" }));
    await settle();
    expect(posts().map(([m, p, b]) => [m, p, b])).toEqual([["PATCH", "/api/ws/demo/toolkit", { tool: "gelato", enabled: false }]]);
  });

  it("installed but turned off shows the enable step and hides the browser", async () => {
    await show({ ...RICH, plugins: [plugin("gelato-connect-apis", "1.12.0", { enabled: "off" }), RICH.plugins[1]] });
    expect(screen.getByRole("heading", { name: "Gelato is installed but turned off in Claude's plugin settings." })).toBeTruthy();
    expect(screen.getByText("Type /plugin and enable gelato-connect-apis.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hide Gelato here" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy commands" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask Claude…" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Skills" })).toBeNull();
    expect([...document.querySelectorAll(".view .btn.primary")].map((b) => b.textContent)).toEqual(["Open Claude"]);
  });

  it("section titles use generated ids", async () => {
    await show();
    expect(screen.getByRole("region", { name: "Updates" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Plugins" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Skills" })).toBeTruthy();
    for (const id of ["gelato-updates-title", "gelato-plugins-title", "gelato-skills-title"]) expect(document.getElementById(id)).toBeNull();
  });

  it("the header's only primary button is Ask Claude…", async () => {
    await show();
    const primaries = [...document.querySelectorAll(".view .btn.primary")];
    expect(primaries.map((b) => b.textContent)).toEqual(["Ask Claude…"]);
    fireEvent.click(screen.getByRole("button", { name: "Ask Claude…" }));
    expect(useGelatoUi.getState().ask).toEqual({ text: "" });
    expect(useDialogs.getState().named).toBe("gelato-ask");
  });

  it("filters skills by area and search", async () => {
    await show();
    const list = () => within(screen.getByRole("list", { name: "Skills" }));
    const area = within(screen.getByRole("group", { name: "Area" }));
    fireEvent.click(area.getByRole("button", { name: "Setup" }));
    expect(list().getAllByRole("listitem").map((li) => li.querySelector(".gelato-skill-name")!.textContent)).toEqual(["gcw-workflows"]);
    fireEvent.click(area.getByRole("button", { name: "All" }));
    fireEvent.change(screen.getByLabelText("Search skills"), { target: { value: "purchase" } });
    expect(list().getAllByRole("listitem")).toHaveLength(1);
    expect(list().getByText("gcw-inventory")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search skills"), { target: { value: "nothing-matches" } });
    expect(screen.queryByRole("list", { name: "Skills" })).toBeNull();
    expect(screen.getByText("No skills match")).toBeTruthy();
  });

  it("selecting a skill shows its operations table with tier words", async () => {
    await show();
    pick("gcw-workflows");
    const table = screen.getByRole("table");
    expect(within(table).getByText(/Operations of gcw-workflows/)).toBeTruthy();
    expect(within(table).getAllByRole("columnheader").map((th) => [th.textContent, th.getAttribute("scope")])).toEqual([
      ["Command", "col"],
      ["Tier", "col"],
      ["Summary", "col"],
    ]);
    expect(within(table).getByText("Delete")).toBeTruthy();
    expect(within(table).getByText("Read")).toBeTruthy();
    pick("gcw-orders");
    expect(within(screen.getByRole("table")).getByText("Change")).toBeTruthy();
  });

  it("the skill list moves focus with the arrow keys", async () => {
    await show();
    const buttons = within(screen.getByRole("list", { name: "Skills" })).getAllByRole("button");
    buttons[0].focus();
    fireEvent.keyDown(buttons[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[1]);
  });

  it("the launcher prefills Ask", async () => {
    await show();
    pick("gcw-orders");
    fireEvent.click(screen.getByRole("button", { name: "Show the latest" }));
    const box = (await screen.findByLabelText("What should Claude do?")) as HTMLTextAreaElement;
    expect(box.value).toBe("Use the gcw-orders skill to show me the latest records, newest first, with their status.");
    expect(screen.getByText("Skill: gcw-orders")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send to Claude" }));
    await settle();
    expect(posts()).toEqual([
      ["POST", "/api/ws/demo/gelato/ask", { text: "Use the gcw-orders skill to show me the latest records, newest first, with their status.", skill: "gcw-orders" }],
    ]);
  });

  it("no text claims CLI calls run without a prompt", async () => {
    await show();
    pick("gcw-orders");
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/without (a |an |any )?(prompt|approv|asking)|no (approval|prompt)|never asks?|won't ask|doesn't ask|runs? (silently|automatically)/i);
    expect(text).toMatch(/may ask you to approve/);
  });

  it("an empty skill list shows an empty state", async () => {
    await show({ ...RICH, skills: [] });
    expect(screen.getByText("No skills found")).toBeTruthy();
  });

  it("a load error shows Try again", async () => {
    await show(new Error("skills broke"));
    const alert = await screen.findByRole("alert", {}, { timeout: 4000 });
    expect(within(alert).getByRole("heading", { name: "Couldn't load the Gelato skills" })).toBeTruthy();
    expect(within(alert).getByText(/skills broke/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask Claude…" })).toBeNull();
    fake.routes.length = 0;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Plugins" }, { timeout: 4000 })).toBeTruthy();
  });

  it("gelato skills has no axe violations", async () => {
    const { container } = await show();
    pick("gcw-workflows");
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("untrusted skill data", () => {
  const HOSTILE_SKILLS = {
    ...RICH,
    plugins: [plugin("gelato-connect-apis", "1.12.0"), plugin(HOSTILE, "9.9.9", { marketplace: HOSTILE, key: HOSTILE })],
    skills: [
      skill(HOSTILE, "other", HOSTILE_LONG, [{ command: HOSTILE, tier: HOSTILE, summary: HOSTILE }]),
      { ...skill("gcw-orders", "orders", HOSTILE), plugin: HOSTILE },
    ],
    problem: HOSTILE,
  };

  it("hostile names render as text", async () => {
    const { container } = await show(HOSTILE_SKILLS);
    pick("<script>");
    expect(container.querySelectorAll("a, img, script, iframe")).toHaveLength(0);
    expect(container.innerHTML).not.toMatch(/<(a|img|script)[\s>]/i);
    expect(screen.getAllByText((_, el) => !!el && el.children.length === 0 && (el.textContent ?? "") === HOSTILE).length).toBeGreaterThan(2);
    for (const el of document.querySelectorAll("[aria-label], [title]")) {
      expect((el.getAttribute("aria-label") ?? "").length).toBeLessThanOrEqual(200);
      expect((el.getAttribute("title") ?? "").length).toBeLessThanOrEqual(200);
    }
  });

  it("a skill name that isn't plain gets no launcher", async () => {
    await show(HOSTILE_SKILLS);
    pick("<script>");
    expect(screen.queryByRole("button", { name: "Show the latest" })).toBeNull();
    expect(screen.getByText(/name has characters Claude can't take/)).toBeTruthy();
    pick("gcw-orders");
    expect(screen.getByRole("button", { name: "Show the latest" })).toBeTruthy();
  });
});
