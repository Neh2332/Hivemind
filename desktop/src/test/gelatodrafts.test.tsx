import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { DRAFT_LOOK, type DraftState, useGelatoUi } from "@/lib/gelato";
import { queryClient } from "@/lib/queries";
import { LiveStream, setStream } from "@/lib/stream";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { ViewHost } from "@/views/ViewHost";
import { axeViolations } from "./a11y";
import { FIXTURES, GELATO_DRAFT, GELATO_DRAFTS, GELATO_EMPTY_STATION, GELATO_NOTINSTALLED_STATION, GELATO_STATION, HOSTILE, HOSTILE_LONG } from "./fixtures";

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
    if (method !== "GET") return structuredClone(GELATO_DRAFT) as T;
    for (const [re, value] of [...this.routes, ...FIXTURES]) {
      if (!re.test(bare)) continue;
      if (value instanceof Error) throw value;
      return structuredClone(value) as T;
    }
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;
const posts = () => fake.calls.filter(([m]) => m !== "GET").map(([m, p, b]) => [m, p, b]);
const gets = (re: RegExp) => fake.calls.filter(([m, p]) => m === "GET" && re.test(p)).length;

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

type Row = (typeof GELATO_DRAFTS)[number];
const row = (id: string, state: DraftState, extra: Partial<Record<keyof Row, unknown>> = {}) => ({ ...GELATO_DRAFTS[0], id, title: `Draft ${id}`, state, ...extra });

function station(drafts: unknown[], extra: Record<string, unknown> = {}) {
  return { ...GELATO_STATION, drafts, orphans: [], ...extra };
}

function draftFor(r: ReturnType<typeof row>, extra: Record<string, unknown> = {}) {
  return { ...GELATO_DRAFT, row: r, ...extra };
}

async function show(opts: { station?: unknown; drafts?: Record<string, unknown>; selected?: string | null } = {}) {
  if (opts.station) fake.routes.push([/\/gelato$/, opts.station]);
  for (const [id, d] of Object.entries(opts.drafts ?? {})) fake.routes.push([new RegExp(`/gelato/drafts/${id}$`), d]);
  useGelatoUi.setState({ draft: opts.selected ?? null });
  useApp.setState({ slug: "demo", view: "gelato-drafts", openTask: null });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <ViewHost />
      <Dialogs />
    </QueryClientProvider>,
  );
  await waitFor(() => {
    if (!document.querySelector(".gelato-detail") && !screen.queryByText("No drafts")) throw new Error("drafts view not ready");
  }).catch(() => undefined);
  await settle();
  return utils;
}

const detail = () => within(document.querySelector<HTMLElement>(".gelato-detail")!);
const list = () => within(screen.getByRole("list", { name: "Drafts" }));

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
  vi.useRealTimers();
});

describe("draft list", () => {
  it("each draft state shows its symbol and word", async () => {
    const states = Object.keys(DRAFT_LOOK) as DraftState[];
    await show({ station: station(states.map((s, i) => row(`d-${i}`, s, { created_at: iso(i * 60_000) }))) });
    const items = list().getAllByRole("listitem");
    expect(items).toHaveLength(states.length);
    states.forEach((s, i) => {
      const look = DRAFT_LOOK[s];
      expect(items[i].textContent, s).toContain(`${look.symbol} ${look.word}`);
    });
  });

  it("lists newest first with skill, command and the tier word", async () => {
    await show({
      station: station([row("d-old", "pending", { created_at: iso(60 * 60_000) }), row("d-new", "pending", { created_at: iso(60_000), tier: "delete", command: "cancel-order" })]),
    });
    const items = list().getAllByRole("listitem");
    expect(items[0].textContent).toContain("Draft d-new");
    expect(items[0].textContent).toContain("gcw-orders cancel-order");
    expect(items[0].textContent).toContain("Delete");
    expect(items[1].textContent).toContain("Draft d-old");
    expect(items[1].textContent).toContain("Change");
  });

  it("picking a draft shows it and marks it current", async () => {
    const a = row("d-a", "pending");
    const b = row("d-b", "done", { created_at: iso(60 * 60_000) });
    await show({ station: station([a, b]), drafts: { "d-a": draftFor(a), "d-b": draftFor(b) } });
    expect(detail().getByRole("heading", { level: 2, name: "Draft d-a" })).toBeTruthy();
    fireEvent.click(list().getByRole("button", { name: /Draft d-b/ }));
    await settle();
    expect(useGelatoUi.getState().draft).toBe("d-b");
    expect(screen.getByRole("region", { name: "Draft d-b" })).toBeTruthy();
    expect(list().getByRole("button", { name: /Draft d-b/ }).getAttribute("aria-current")).toBe("true");
  });

  it("arrow keys move between drafts", async () => {
    await show({ station: station([row("d-a", "pending"), row("d-b", "done", { created_at: iso(60 * 60_000) })]) });
    const first = list().getByRole("button", { name: /Draft d-a/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(list().getByRole("button", { name: /Draft d-b/ }));
  });

  it("shows the empty state when there are no drafts", async () => {
    await show({ station: GELATO_EMPTY_STATION });
    expect(screen.getByRole("heading", { name: "No drafts" })).toBeTruthy();
    expect(screen.getByText("When you ask Claude for a change, it appears here for you to confirm.")).toBeTruthy();
  });

  it("warns about changes Claude reported that you didn't confirm", async () => {
    await show({ station: { ...GELATO_STATION, orphans: [{ id: "d-0099", status: "done", finished_at: iso(60_000) }] } });
    expect(screen.getByText(/Claude reported a change you didn't confirm here: d-0099/)).toBeTruthy();
  });

  it("the header has no primary button", async () => {
    await show();
    expect(document.querySelectorAll(".view-header .btn.primary")).toHaveLength(0);
    expect(document.querySelectorAll(".view .btn.primary")).toHaveLength(1);
  });

  it("has no axe violations", async () => {
    const { container } = await show();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("the setup-needed state keeps Confirm the only primary", async () => {
    await show({ station: { ...GELATO_NOTINSTALLED_STATION, drafts: [GELATO_DRAFTS[0]] } });
    expect(screen.getByText("Gelato isn't installed for this Claude account.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Claude" }).className).not.toContain("primary");
    expect([...document.querySelectorAll(".view .btn.primary")].map((b) => b.textContent)).toEqual(["Confirm and run…"]);
  });

  it("a failed station load shows Try again", async () => {
    fake.routes.push([/\/gelato$/, new ApiError(500, "station broke")]);
    await show();
    const alert = await screen.findByRole("alert", {}, { timeout: 4000 });
    expect(within(alert).getByRole("heading", { name: "Couldn't load the Gelato station" })).toBeTruthy();
    expect(within(alert).getByText("station broke")).toBeTruthy();
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("draft detail", () => {
  it("what runs lists skill, command, tier sentence, facility and every arg", async () => {
    await show();
    const table = within(detail().getByRole("table", { name: "What runs" }));
    expect(table.getByText("gcw-orders")).toBeTruthy();
    expect(table.getByText("update-order")).toBeTruthy();
    expect(table.getByText("Change, needs a read and write sign-in")).toBeTruthy();
    expect(table.getByText("ABC (Acme Print)")).toBeTruthy();
    expect(table.getByRole("rowheader", { name: "--order-id" })).toBeTruthy();
    expect(table.getByText("1042")).toBeTruthy();
    const priority = table.getByRole("rowheader", { name: "--priority" }).closest("tr")!;
    expect(priority.textContent).toContain("2");
    expect(priority.textContent).toContain("number");
  });

  it("diff rows say Changed, Added or Removed", async () => {
    await show();
    const table = within(detail().getByRole("table", { name: "Changes" }));
    expect(table.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Field", "Claude's report of current values", "After", "Change"]);
    const rows = table.getAllByRole("row").slice(1);
    const change = rows.map((r) => [r.querySelector("th")!.textContent, r.lastElementChild!.textContent]);
    expect(change).toEqual([
      ["shipping.method", "Changed"],
      ["notes[0]", "Added"],
      ["notes", "Removed"],
    ]);
    for (const [, word] of change) expect(["Changed", "Added", "Removed"]).toContain(word);
  });

  it("lists every leaf of the body, changes first, then ones sent as reported", async () => {
    const r = row("d-0001", "pending");
    await show({
      station: station([r]),
      drafts: { "d-0001": draftFor(r, { body: { price: 0, shipping: { method: "express" } }, before: { price: 0, shipping: { method: "standard" } } }) },
    });
    const table = within(detail().getByRole("table", { name: "Changes" }));
    const rows = table.getAllByRole("row").slice(1).map((tr) => [tr.querySelector("th")!.textContent, tr.lastElementChild!.textContent]);
    expect(rows).toEqual([
      ["shipping.method", "Changed"],
      ["price", "Sent as reported"],
    ]);
  });

  it("says how many fields the list left out", async () => {
    const r = row("d-0001", "pending");
    const body = Object.fromEntries(Array.from({ length: 520 }, (_, i) => [`k${i}`, i]));
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r, { body, before: null }) } });
    const table = within(detail().getByRole("table", { name: "Changes" }));
    expect(table.getAllByRole("row")).toHaveLength(501);
    expect(detail().getByText("20 more fields aren't listed. Show full body has all of them.")).toBeTruthy();
  });

  it("a change past 500 fields sent as reported is still listed", async () => {
    const r = row("d-0001", "pending");
    const before = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`k${i}`, i]));
    const body = { ...before, k500: "changed" };
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r, { body, before }) } });
    const table = within(detail().getByRole("table", { name: "Changes" }));
    const first = table.getAllByRole("row")[1];
    expect(first.querySelector("th")!.textContent).toBe("k500");
    expect(first.lastElementChild!.textContent).toBe("Changed");
    expect(table.getAllByRole("row")).toHaveLength(501);
    expect(detail().getByText("1 more field isn't listed. Show full body has all of them.")).toBeTruthy();
  });

  it("the full body scrolls and isn't clipped", async () => {
    await show();
    fireEvent.click(detail().getByRole("button", { name: "Show full body" }));
    const pre = document.querySelector("pre.gelato-body")!;
    expect(pre.classList.contains("gelato-text")).toBe(false);
  });

  it("a body too big to pretty-print shows compact JSON in full", async () => {
    const r = row("d-0001", "pending");
    const body = Array.from({ length: 50_000 }, () => 1);
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r, { body, before: null }) } });
    fireEvent.click(detail().getByRole("button", { name: "Show full body" }));
    expect(document.querySelector("pre.gelato-body")!.textContent).toBe(JSON.stringify(body));
    expect(detail().queryByText("Cut at 200 KB.")).toBeNull();
  });

  it("tags non-ASCII paths and values and counts them in the Confirm modal", async () => {
    const r = row("d-0001", "pending");
    const body = { "na\u00efve": 1, plain: "caf\u00e9", rtl: "a\u202eb", ok: "fine" };
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r, { body, before: null }) } });
    const table = within(detail().getByRole("table", { name: "Changes" }));
    const line = (name: string) => table.getAllByRole("rowheader").find((th) => th.textContent!.startsWith(name))!.closest("tr")!.textContent!;
    expect(table.getAllByRole("rowheader").map((th) => th.textContent)).toContain('["na\u00efve"] non-ASCII');
    expect(line("plain")).toContain("non-ASCII");
    expect(line("rtl")).toContain("non-ASCII");
    expect(line("ok")).not.toContain("non-ASCII");
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    expect(within(screen.getByRole("dialog", { name: "Confirm this change?" })).getByText("3 fields have non-ASCII characters.")).toBeTruthy();
  });

  it("the Confirm modal has no non-ASCII note for a plain body", async () => {
    await show();
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    expect(within(screen.getByRole("dialog", { name: "Confirm this change?" })).queryByText(/non-ASCII/)).toBeNull();
  });

  it("show full body toggles a pre with the JSON as text", async () => {
    await show();
    const toggle = detail().getByRole("button", { name: "Show full body" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    const pre = document.querySelector("pre.gelato-body")!;
    expect(pre.textContent).toBe(JSON.stringify(GELATO_DRAFT.body, null, 2));
    expect(pre.children).toHaveLength(0);
    expect(detail().getByRole("button", { name: "Hide full body" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("warns when the draft is for another facility than the session", async () => {
    const r = row("d-0001", "pending", { facility: { code: "BBB", name: "Beta" } });
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r) } });
    expect(detail().getByText("This draft is for Beta (BBB). Your current session is for Acme Print (ABC). Claude will ask for a new sign-in for BBB.")).toBeTruthy();
  });

  it("notes when the draft file changed after you confirmed", async () => {
    const r = row("d-0001", "confirmed", { changed: true, decided_at: iso(60_000) });
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r) } });
    expect(detail().getByText("The draft file changed after you confirmed. Claude runs the copy you confirmed.")).toBeTruthy();
  });

  it("an invalid draft shows its problem and only Discard", async () => {
    const r = row("d-0001", "invalid", { problem: "The flag --force isn't allowed in a station draft." });
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r) } });
    expect(detail().getByText("The flag --force isn't allowed in a station draft.")).toBeTruthy();
    expect(detail().queryByRole("button", { name: "Confirm and run…" })).toBeNull();
    expect(detail().getByRole("button", { name: "Discard" })).toBeTruthy();
  });

  it("shows the outcome with its read-back table", async () => {
    const r = row("d-0001", "done", { finished_at: iso(60_000) });
    const outcome = { status: "done", message: "Order 1042 now ships express.", finished_at: iso(60_000), read_back: { columns: ["id", "shipping"], rows: [["1042", "express"]] } };
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r, { outcome }) } });
    const region = within(detail().getByRole("region", { name: "Outcome" }));
    expect(region.getByText("Order 1042 now ships express.")).toBeTruthy();
    expect(region.getByText("✓")).toBeTruthy();
    const table = within(region.getByRole("table", { name: "Read back" }));
    expect(table.getByRole("columnheader", { name: "shipping" })).toBeTruthy();
    expect(table.getByText("express")).toBeTruthy();
  });
});

describe("confirm", () => {
  it("Confirm opens the Modal with every arg and posts the sha from the GET", async () => {
    await show();
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Confirm this change?" }));
    expect(dialog.getByText("--order-id")).toBeTruthy();
    expect(dialog.getByText("1042")).toBeTruthy();
    expect(dialog.getByText("--priority")).toBeTruthy();
    expect(dialog.getByText("Change, needs a read and write sign-in")).toBeTruthy();
    expect(dialog.getByText("Claude runs it only after you also approve Gelato's sign-in in your browser.")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Back");
    const before = gets(/\/gelato\/drafts\/d-0001$/);
    fireEvent.click(dialog.getByRole("button", { name: "Confirm" }));
    await settle();
    expect(posts()).toEqual([["POST", "/api/ws/demo/gelato/drafts/d-0001/confirm", { sha: "a".repeat(64) }]]);
    expect(screen.queryByRole("dialog", { name: "Confirm this change?" })).toBeNull();
    expect(gets(/\/gelato\/drafts\/d-0001$/)).toBeGreaterThan(before);
  });

  it("Confirm posts the sha the Modal showed even after a refetch", async () => {
    await show();
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    fake.routes.unshift([/\/gelato\/drafts\/d-0001$/, { ...GELATO_DRAFT, sha: "b".repeat(64), args: { "order-id": "9999" } }]);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["gelato-draft"] });
    });
    await settle();
    const dialog = within(screen.getByRole("dialog", { name: "Confirm this change?" }));
    expect(dialog.getByText("1042")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Confirm" }));
    await settle();
    expect(posts()).toEqual([["POST", "/api/ws/demo/gelato/drafts/d-0001/confirm", { sha: "a".repeat(64) }]]);
  });

  it("a draft that changes before Confirm keeps the version shown and says so", async () => {
    await show();
    fake.routes.unshift([/\/gelato\/drafts\/d-0001$/, { ...GELATO_DRAFT, sha: "b".repeat(64), args: { "order-id": "9999" }, body: { shipping: { method: "drone" } } }]);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["gelato-draft"] });
    });
    await settle();
    expect(detail().getByText("This draft changed while you were looking.")).toBeTruthy();
    expect(detail().getByText("1042")).toBeTruthy();
    expect(detail().queryByText("9999")).toBeNull();
    expect(detail().getByText('"express"')).toBeTruthy();
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Confirm this change?" }));
    expect(dialog.getByText("1042")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Confirm" }));
    await settle();
    expect(posts()).toEqual([["POST", "/api/ws/demo/gelato/drafts/d-0001/confirm", { sha: "a".repeat(64) }]]);
  });

  it("Show the new version swaps in the changed draft", async () => {
    await show();
    fake.routes.unshift([/\/gelato\/drafts\/d-0001$/, { ...GELATO_DRAFT, sha: "b".repeat(64), args: { "order-id": "9999" } }]);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["gelato-draft"] });
    });
    await settle();
    fireEvent.click(detail().getByRole("button", { name: "Show the new version" }));
    expect(detail().getByText("9999")).toBeTruthy();
    expect(detail().queryByText("This draft changed while you were looking.")).toBeNull();
  });

  it("focus moves to the draft title when the opener goes away", async () => {
    await show();
    const heading = detail().getByRole("heading", { level: 2, name: "Raise order 1042 to express" });
    fireEvent.click(detail().getByRole("button", { name: "Discard" }));
    fake.routes.unshift([/\/gelato\/drafts\/d-0001$/, { ...GELATO_DRAFT, row: { ...GELATO_DRAFT.row, state: "discarded" } }]);
    fake.routes.unshift([/\/gelato$/, station([{ ...GELATO_DRAFTS[0], state: "discarded" }])]);
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "Discard this draft?" })).getByRole("button", { name: "Discard" }));
    await settle();
    await settle();
    expect(detail().queryByRole("button", { name: "Discard" })).toBeNull();
    expect(document.activeElement).toBe(heading);
    expect(heading.tabIndex).toBe(-1);
  });

  it("confirm dialog for a delete draft is an alertdialog", async () => {
    const r = row("d-0001", "pending", { tier: "delete", command: "cancel-order" });
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r) } });
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    const dialog = screen.getByRole("alertdialog", { name: "Confirm this change?" });
    expect(dialog.className).toContain("danger");
    expect(within(dialog).getByText("Delete or cancel, needs its own sign-in for this one command")).toBeTruthy();
  });

  it("a commit draft opens a warning dialog", async () => {
    await show();
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    expect(screen.getByRole("dialog", { name: "Confirm this change?" }).className).toContain("warning");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("the Confirm Modal is the only path to POST confirm", async () => {
    await show();
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    expect(posts()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("dialog", { name: "Confirm this change?" })).toBeNull();
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    expect(posts()).toEqual([]);
    const view = document.querySelector(".view")!;
    for (const b of view.querySelectorAll<HTMLButtonElement>("button")) {
      if (/Confirm and run|Discard/.test(b.textContent ?? "")) continue;
      fireEvent.click(b);
    }
    await settle();
    expect(posts().filter(([, p]) => /\/confirm$/.test(p as string))).toEqual([]);
  });

  it("a 409 keeps the Modal open with the reason", async () => {
    fake.fail = [/\/confirm$/, new ApiError(409, "The draft changed since you looked at it. Review it again.")];
    await show();
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await settle();
    const dialog = within(screen.getByRole("dialog", { name: "Confirm this change?" }));
    expect(dialog.getByRole("alert").textContent).toBe("The draft changed since you looked at it. Review it again.");
  });

  it("the confirmation is saved 409 closes the Modal", async () => {
    fake.fail = [/\/confirm$/, new ApiError(409, "Claude is busy. Your confirmation is saved. Press Send to Claude again when Claude is free.")];
    await show();
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await settle();
    expect(screen.queryByRole("dialog", { name: "Confirm this change?" })).toBeNull();
    expect(useToasts.getState().toasts.map((t) => t.body)).toContain("Claude is busy. Your confirmation is saved. Press Send to Claude again when Claude is free.");
  });
});

describe("discard and resend", () => {
  it("Discard asks first, then posts discard", async () => {
    await show();
    fireEvent.click(detail().getByRole("button", { name: "Discard" }));
    expect(posts()).toEqual([]);
    const dialog = within(screen.getByRole("alertdialog", { name: "Discard this draft?" }));
    fireEvent.click(dialog.getByRole("button", { name: "Discard" }));
    await settle();
    expect(posts()).toEqual([["POST", "/api/ws/demo/gelato/drafts/d-0001/discard", {}]]);
  });

  it("Send to Claude again asks first, then hides for 2 minutes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = row("d-0001", "confirmed", { ours: true, sent: false, decided_at: iso(10_000) });
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r) } });
    fireEvent.click(detail().getByRole("button", { name: "Send to Claude again" }));
    expect(posts()).toEqual([]);
    const dialog = within(screen.getByRole("dialog", { name: "Send to Claude again?" }));
    expect(dialog.getByText("Claude may already have run it. Check the Claude terminal and the Gelato account first.")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Send again" }));
    await settle();
    expect(posts()).toEqual([["POST", "/api/ws/demo/gelato/drafts/d-0001/resend", {}]]);
    expect(detail().queryByRole("button", { name: "Send to Claude again" })).toBeNull();
    expect(document.activeElement).toBe(detail().getByRole("heading", { level: 2 }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(121_000)));
    expect(detail().getByRole("button", { name: "Send to Claude again" })).toBeTruthy();
  });

  it("Send to Claude again posts nothing when you cancel", async () => {
    const r = row("d-0001", "confirmed", { ours: true, sent: false, decided_at: iso(10_000) });
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r) } });
    fireEvent.click(detail().getByRole("button", { name: "Send to Claude again" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Send to Claude again?" })).getByRole("button", { name: "Cancel" }));
    await settle();
    expect(posts()).toEqual([]);
    expect(detail().getByRole("button", { name: "Send to Claude again" })).toBeTruthy();
  });

  it("Send to Claude again waits 2 minutes after a sent prompt", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = row("d-0001", "confirmed", { ours: true, sent: true, decided_at: iso(60_000) });
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r) } });
    expect(detail().queryByRole("button", { name: "Send to Claude again" })).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(61_000)));
    expect(detail().getByRole("button", { name: "Send to Claude again" })).toBeTruthy();
  });

  it("Send to Claude again never shows for a draft another run confirmed", async () => {
    const r = row("d-0001", "confirmed", { ours: false, sent: false, decided_at: iso(10 * 60_000) });
    await show({ station: station([r]), drafts: { "d-0001": draftFor(r) } });
    expect(detail().queryByRole("button", { name: "Send to Claude again" })).toBeNull();
  });
});

describe("untrusted data", () => {
  const BIDI = "‮gnp.exe‬ order ⁦x⁩";
  const hostile = () => {
    const r = row("d-0666", "pending", { title: HOSTILE_LONG, skill: HOSTILE, facility: { code: "javascript:alert(1)", name: HOSTILE } });
    return {
      station: station([r], { orphans: [{ id: "javascript:alert(1)", status: HOSTILE, finished_at: iso(60_000) }] }),
      drafts: {
        "d-0666": draftFor(r, {
          summary: `${BIDI} ${HOSTILE}`,
          args: { note: "https://evil.example/x", count: 3 },
          body: { html: HOSTILE, bidi: BIDI, long: "y".repeat(5000) },
          before: { html: "<b>old</b>" },
          outcome: { status: HOSTILE, message: HOSTILE, finished_at: "", read_back: { columns: [HOSTILE], rows: [[HOSTILE]] } },
        }),
      },
      selected: "d-0666",
    };
  };

  it("no link roles from data", async () => {
    const { container } = await show(hostile());
    fireEvent.click(detail().getByRole("button", { name: "Show full body" }));
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.queryAllByRole("img").filter((el) => el.tagName === "IMG")).toHaveLength(0);
    expect(document.body.querySelectorAll("a, img, script, iframe")).toHaveLength(0);
    expect(container.innerHTML).not.toMatch(/<(a|img|script|iframe)[\s>]/i);
  });

  it("hostile text (bidi, very long, HTML-looking) renders as text", async () => {
    await show(hostile());
    const leafWith = (text: string) => screen.getAllByText((_, el) => !!el && el.children.length === 0 && (el.textContent ?? "").includes(text));
    expect(leafWith("<script>alert(1)</script>").length).toBeGreaterThan(2);
    expect(leafWith(HOSTILE_LONG).length).toBeGreaterThan(0);
    expect(leafWith(BIDI).length).toBeGreaterThan(0);
    expect(leafWith("y".repeat(5000)).length).toBeGreaterThan(0);
    expect(screen.getByText(/Claude reported a change you didn't confirm here: javascript:alert\(1\)/)).toBeTruthy();
    for (const el of leafWith(BIDI)) expect(el.closest(".gelato-text")).toBeTruthy();
    fireEvent.click(detail().getByRole("button", { name: "Show full body" }));
    expect(document.querySelector("pre.gelato-body")!.textContent).toContain("<script>alert(1)</script>");
  });

  it("caps an aria-label or title from data at 200 characters", async () => {
    await show(hostile());
    fireEvent.click(detail().getByRole("button", { name: "Confirm and run…" }));
    for (const el of document.querySelectorAll("[aria-label], [title]")) {
      expect((el.getAttribute("aria-label") ?? "").length).toBeLessThanOrEqual(200);
      expect((el.getAttribute("title") ?? "").length).toBeLessThanOrEqual(200);
    }
  });

  it("hostile draft has no axe violations", async () => {
    const { container } = await show(hostile());
    expect(await axeViolations(container)).toEqual([]);
  });
});
