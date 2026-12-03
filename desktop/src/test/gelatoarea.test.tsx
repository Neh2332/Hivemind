import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import {
  FIXTURES,
  GELATO_AREA,
  GELATO_AREA_EMPTY,
  GELATO_AREA_HOSTILE,
  GELATO_AREAS,
  GELATO_NOTINSTALLED_STATION,
  GELATO_STATION,
  HOSTILE,
  gelatoResultSection,
} from "./fixtures";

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
const MIN = 60_000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const SLACK = 4;

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

async function show(opts: { area?: unknown; station?: unknown } = {}) {
  if (opts.area) fake.routes.push([/\/gelato\/areas\/[a-z]+$/, opts.area]);
  if (opts.station) fake.routes.push([/\/gelato$/, opts.station]);
  useApp.setState({ slug: "demo", view: "gelato-area", openTask: null });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <ViewHost />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
  return utils;
}

const areaWith = (extra: Record<string, unknown>) => ({ ...GELATO_AREA, ...extra });
const stationWith = (areas: unknown[]) => ({ ...GELATO_STATION, areas });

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
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("area switch", () => {
  it("the area switch is labelled Area", async () => {
    await show();
    const group = screen.getByRole("tablist", { name: "Area" });
    const options = within(group).getAllByRole("tab");
    expect(options.map((b) => b.textContent)).toEqual([
      expect.stringMatching(/Orders and print jobs.*Fresh/),
      expect.stringMatching(/Workflows and setup.*Stale/),
      expect.stringMatching(/Inventory and procurement.*Refreshing/),
      expect.stringMatching(/Quotes and shipping.*Timed out/),
    ]);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    const panel = screen.getByRole("tabpanel");
    expect(options[0].getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(options[0].id);
  });

  it("choosing an area fetches that area", async () => {
    await show();
    fireEvent.click(screen.getByRole("tab", { name: /Workflows and setup/ }));
    await settle();
    expect(useGelatoUi.getState().area).toBe("setup");
    expect(fake.calls.some(([m, p]) => m === "GET" && p.endsWith("/gelato/areas/setup"))).toBe(true);
  });

  it("arrow keys move through the areas", async () => {
    await show();
    const first = screen.getByRole("tab", { name: /Orders and print jobs/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    await settle();
    expect(useGelatoUi.getState().area).toBe("setup");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /Workflows and setup/ }));
  });
});

describe("header", () => {
  it("Refresh is the only primary and posts this area", async () => {
    const { container } = await show();
    const primaries = container.querySelectorAll(".btn.primary");
    expect(primaries).toHaveLength(1);
    expect(primaries[0].textContent).toBe("Refresh");
    fireEvent.click(primaries[0]);
    await settle();
    expect(fake.calls.filter(([m]) => m === "POST")).toEqual([["POST", "/api/ws/demo/gelato/refresh", { areas: ["orders"] }]]);
  });

  it("Ask about this area prefills the area", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Ask about this area…" }));
    expect(useGelatoUi.getState().ask).toEqual({ text: "", area: "orders" });
    expect(useDialogs.getState().named).toBe("gelato-ask");
  });

  it("the setup-needed state hides the header actions", async () => {
    await show({ station: GELATO_NOTINSTALLED_STATION });
    expect(screen.getByText("Gelato isn't installed for this Claude account.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Area" })).toBeNull();
  });
});

describe("result table", () => {
  it("result table has a caption and column headers", async () => {
    await show();
    const table = screen.getAllByRole("table")[0];
    expect(table.querySelector("caption")?.textContent).toBe("Orders, 2 rows");
    const heads = within(table).getAllByRole("columnheader");
    expect(heads.slice(0, 3).map((h) => h.textContent)).toEqual(["id", "status", "customer"]);
    for (const h of heads) expect(h.getAttribute("scope")).toBe("col");
    expect(within(table).getByRole("cell", { name: "Bloom Cafe" })).toBeTruthy();
  });

  it("the scroll region is focusable and named", async () => {
    await show();
    const region = screen.getByRole("region", { name: "Orders, 2 rows" });
    expect(region.tabIndex).toBe(0);
    expect(region.querySelector("table")).toBeTruthy();
    expect(region.hasAttribute("data-scroll-2d")).toBe(true);
  });

  it("each section shows its skill, command, status and count", async () => {
    await show();
    const pane = screen.getByRole("region", { name: "Orders" });
    expect(within(pane).getByText("gcw-orders search-orders")).toBeTruthy();
    expect(within(pane).getByText("OK")).toBeTruthy();
    expect(within(pane).getByText("2 rows, more available")).toBeTruthy();
  });

  it("shows 50 rows until Show all and notes a cut", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => [`r${i}`, "ok"]);
    await show({ area: areaWith({ sections: [gelatoResultSection("orders", "Orders", ["id", "state"], rows, { truncated: true })] }) });
    const region = screen.getByRole("region", { name: "Orders, 120 rows, showing 50" });
    expect(within(region).getAllByRole("row")).toHaveLength(51);
    expect(screen.getByText("Cut to 200 rows.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all 120" }));
    expect(within(screen.getByRole("region", { name: "Orders, 120 rows" })).getAllByRole("row")).toHaveLength(121);
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("right-click on a row offers Copy cell and Copy row", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await show();
    fireEvent.contextMenu(screen.getByRole("cell", { name: "Bloom Cafe" }));
    const menu = screen.getByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy cell" }));
    expect(writeText).toHaveBeenLastCalledWith("Bloom Cafe");
    fireEvent.contextMenu(screen.getByRole("cell", { name: "Bloom Cafe" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Copy row" }));
    expect(writeText).toHaveBeenLastCalledWith("1042\tprinting\tBloom Cafe");
  });

  it("copies flatten tabs and line breaks and guard formula cells", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const rows = [["=1+1", "a\t\tb\r\nc", "+x", -5, "@y", "-z", "ok"]];
    await show({ area: areaWith({ sections: [gelatoResultSection("orders", "Orders", ["f", "t", "p", "n", "a", "m", "o"], rows)] }) });
    fireEvent.contextMenu(screen.getByRole("cell", { name: /^a\s+b\s+c$/ }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Copy cell" }));
    expect(writeText).toHaveBeenLastCalledWith("a b c");
    fireEvent.contextMenu(screen.getByRole("cell", { name: "ok" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Copy row" }));
    expect(writeText).toHaveBeenLastCalledWith("'=1+1\ta b c\t'+x\t-5\t'@y\t'-z\tok");
    fireEvent.click(screen.getByRole("button", { name: "Actions for row 1" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy row" }));
    expect(writeText).toHaveBeenLastCalledWith("'=1+1\ta b c\t'+x\t-5\t'@y\t'-z\tok");
  });

  it("the row button opens the same copy actions", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await show();
    fireEvent.click(screen.getAllByRole("button", { name: "Actions for row 2" })[0]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy cell: customer" }));
    expect(writeText).toHaveBeenLastCalledWith("Harbor Books");
    fireEvent.click(screen.getAllByRole("button", { name: "Actions for row 2" })[0]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy row" }));
    expect(writeText).toHaveBeenLastCalledWith("1043\tshipped\tHarbor Books");
  });

  it("row buttons are one tab stop with arrow keys between them", async () => {
    await show();
    const [one, two] = screen.getAllByRole("button", { name: /^Actions for row/ });
    expect(one.tabIndex).toBe(0);
    expect(two.tabIndex).toBe(-1);
    one.focus();
    fireEvent.keyDown(one, { key: "ArrowDown" });
    expect(document.activeElement).toBe(two);
  });

  it("ragged and odd rows still render as text", async () => {
    await show({ area: areaWith({ sections: [gelatoResultSection("orders", "Orders", ["id"], [["1", "extra"], [], [true, null]])] }) });
    const table = screen.getAllByRole("table")[0];
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["id", "Column 2", "Actions"]);
    expect(within(table).getByRole("cell", { name: "extra" })).toBeTruthy();
    expect(within(table).getByRole("cell", { name: "true" })).toBeTruthy();
  });

  it("renders 13 columns by 200 rows quickly", async () => {
    const cols = Array.from({ length: 13 }, (_, i) => `c${i}`);
    const rows = Array.from({ length: 200 }, (_, r) => cols.map((c) => `${c}-${r}`));
    await show({ area: areaWith({ sections: [gelatoResultSection("orders", "Orders", cols, rows)] }) });
    const start = performance.now();
    fireEvent.click(screen.getByRole("button", { name: "Show all 200" }));
    expect(screen.getByRole("cell", { name: "c12-199" })).toBeTruthy();
    expect(performance.now() - start).toBeLessThan(500 * SLACK);
  });
});

describe("states", () => {
  it("empty shows No data yet with Refresh", async () => {
    await show({ area: GELATO_AREA_EMPTY });
    expect(screen.getByRole("heading", { name: "No data yet." })).toBeTruthy();
    expect(screen.getByText("Press Refresh and Claude reads this area with the Gelato skills.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Refresh" })).toHaveLength(2);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("refreshing says Claude is reading this area", async () => {
    await show({ area: areaWith({ pending: { request_id: "r-9", sent_at: (Date.now() - MIN) / 1000 } }) });
    expect(screen.getByText(/Claude is reading this area \(sent .+\)\. Gelato may ask you to approve a read-only sign-in in your browser\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" }).hasAttribute("disabled")).toBe(true);
  });

  it("stale results say Stale on the status line", async () => {
    await show({ area: areaWith({ written_at: iso(120 * MIN) }) });
    const line = screen.getByText(/^Refreshed /).closest("p")!;
    expect(within(line).getByText("Stale")).toBeTruthy();
    expect(line.textContent).toMatch(/Acme Print \(ABC\)/);
  });

  it("timed out shows once 15 minutes pass, with Open Claude and Refresh", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const pending = { request_id: "r-9", sent_at: (Date.now() - 14 * MIN) / 1000 };
    await show({ area: areaWith({ pending }), station: stationWith([{ ...GELATO_AREAS[0], pending }, ...GELATO_AREAS.slice(1)]) });
    expect(screen.queryByText("No answer after 15 minutes. Check the Claude terminal.")).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(MIN + 1000)));
    expect(screen.getByText("No answer after 15 minutes. Check the Claude terminal.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Open Claude/ })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Refresh" }).length).toBeGreaterThan(1);
  });

  it("an error section shows Error with its note", async () => {
    await show({ area: areaWith({ sections: [gelatoResultSection("orders", "Orders", [], [], { status: "error", count: null, note: "Gelato said 503" })] }) });
    const pane = screen.getByRole("region", { name: "Orders" });
    expect(within(pane).getByText("Error")).toBeTruthy();
    expect(within(pane).getByText("Gelato said 503")).toBeTruthy();
    expect(within(pane).queryByRole("table")).toBeNull();
  });

  it("a malformed result shows an alert with the reason", async () => {
    await show({ area: areaWith({ written_at: "", error: "The result file is not valid JSON." }) });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/Couldn't read this result: The result file is not valid JSON\./);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("results from another facility get a chip and count as stale", async () => {
    await show({ area: areaWith({ facility: { code: "BBB", name: "Beta" } }) });
    expect(screen.getByText("From facility Beta (BBB), not your current one")).toBeTruthy();
    const line = screen.getByText(/^Refreshed /).closest("p")!;
    expect(within(line).getByText("Stale")).toBeTruthy();
  });

  it("a failed load shows Try again", async () => {
    fake.routes.push([/\/gelato\/areas\/[a-z]+$/, new Error("area broke")]);
    await show();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/area broke/), { timeout: 4000 });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("announcer", () => {
  it("refresh completion is announced once", async () => {
    const pending = { ...GELATO_AREAS[0], pending: { request_id: "r-5", sent_at: (Date.now() - MIN) / 1000 } };
    await show({ station: stationWith([pending, ...GELATO_AREAS.slice(1)]) });
    const live = document.querySelector('.gelato-announce[aria-live="polite"]')!;
    expect(live.textContent).toBe("");
    const said: string[] = [];
    const watch = new MutationObserver(() => live.textContent && said.push(live.textContent));
    watch.observe(live, { childList: true, characterData: true, subtree: true });
    const done = { ...GELATO_AREAS[0], request_id: "r-5", written_at: iso(0), pending: null };
    await act(async () => {
      queryClient.setQueryData(["gelato", "demo"], stationWith([done, ...GELATO_AREAS.slice(1)]));
    });
    await settle();
    await settle();
    expect(live.textContent).toBe("Orders and print jobs refreshed, 62 rows");
    await act(async () => {
      queryClient.setQueryData(["gelato", "demo"], stationWith([{ ...done }, ...GELATO_AREAS.slice(1)]));
    });
    await settle();
    await settle();
    await act(async () => {
      queryClient.setQueryData(["gelato", "demo"], stationWith([{ ...done }, { ...GELATO_AREAS[1], title: "Workflows and setup" }, ...GELATO_AREAS.slice(2)]));
    });
    await settle();
    await settle();
    expect(live.textContent).toBe("Orders and print jobs refreshed, 62 rows");
    watch.disconnect();
    expect(said).toEqual(["Orders and print jobs refreshed, 62 rows"]);
  });

  it("the same message twice is cleared, then said again", async () => {
    const pending = (id: string) => ({ ...GELATO_AREAS[0], pending: { request_id: id, sent_at: (Date.now() - MIN) / 1000 } });
    const done = (id: string) => ({ ...GELATO_AREAS[0], request_id: id, written_at: iso(0), pending: null });
    await show({ station: stationWith([pending("r-5"), ...GELATO_AREAS.slice(1)]) });
    const live = document.querySelector('.gelato-announce[aria-live="polite"]')!;
    const said: string[] = [];
    const watch = new MutationObserver(() => said.push(live.textContent ?? ""));
    watch.observe(live, { childList: true, characterData: true, subtree: true });
    for (const step of [done("r-5"), pending("r-6"), done("r-6")]) {
      await act(async () => {
        queryClient.setQueryData(["gelato", "demo"], stationWith([step, ...GELATO_AREAS.slice(1)]));
      });
      await settle();
      await settle();
    }
    watch.disconnect();
    expect(said.filter(Boolean)).toEqual(["Orders and print jobs refreshed, 62 rows", "Orders and print jobs refreshed, 62 rows"]);
    expect(said.indexOf("")).toBeGreaterThan(0);
  });

  it("a timed-out refresh is announced", async () => {
    const pending = { ...GELATO_AREAS[2], pending: { request_id: "r-6", sent_at: (Date.now() - 14 * MIN) / 1000 } };
    await show({ station: stationWith([GELATO_AREAS[0], GELATO_AREAS[1], pending, GELATO_AREAS[3]]) });
    const live = document.querySelector('.gelato-announce[aria-live="polite"]')!;
    expect(live.textContent).toBe("");
    const late = { ...pending, pending: { request_id: "r-6", sent_at: (Date.now() - 16 * MIN) / 1000 } };
    await act(async () => {
      queryClient.setQueryData(["gelato", "demo"], stationWith([GELATO_AREAS[0], GELATO_AREAS[1], late, GELATO_AREAS[3]]));
    });
    await settle();
    await settle();
    expect(live.textContent).toBe("Inventory and procurement refresh timed out");
  });
});

describe("untrusted data", () => {
  it("hostile cells render as text", async () => {
    const { container } = await show({ area: GELATO_AREA_HOSTILE });
    const area = container.querySelector(".gelato-area")!;
    expect(area.querySelectorAll("a, img, script, iframe")).toHaveLength(0);
    expect(within(area as HTMLElement).getAllByRole("cell", { name: HOSTILE }).length).toBeGreaterThan(0);
    expect(within(area as HTMLElement).getByRole("cell", { name: "javascript:alert(1)" })).toBeTruthy();
    expect(within(area as HTMLElement).getByRole("columnheader", { name: HOSTILE })).toBeTruthy();
    expect(within(area as HTMLElement).getAllByText(HOSTILE).length).toBeGreaterThan(2);
    expect(area.innerHTML).not.toMatch(/<(a|img|script|iframe)[\s>]/i);
    expect(area.querySelectorAll("[href], [src]")).toHaveLength(0);
  });

  it("aria-labels built from data are capped at 200 characters", async () => {
    const long = `${HOSTILE} ${"z".repeat(600)}`;
    const { container } = await show({ area: areaWith({ sections: [gelatoResultSection("orders", long, [long], [["1"]])] }) });
    for (const el of container.querySelectorAll("[aria-label], [title]")) {
      expect((el.getAttribute("aria-label") ?? "").length).toBeLessThanOrEqual(200);
      expect((el.getAttribute("title") ?? "").length).toBeLessThanOrEqual(200);
    }
  });

  it("gelato-area has no axe violations with results, errors and hostile data", async () => {
    const { container } = await show({ area: GELATO_AREA_HOSTILE });
    expect(await axeViolations(container)).toEqual([]);
  }, 30_000);
});
