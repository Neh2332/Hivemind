import { afterEach, describe, expect, it, vi } from "vitest";
import { useDialogs } from "@/lib/dialogs";
import { claimMainFocus } from "@/lib/focus";
import {
  AREA_LOOK,
  DRAFT_LOOK,
  PENDING_S,
  SKILL_TEMPLATES,
  STALE_S,
  areaState,
  capLabel,
  cellText,
  copyText,
  fillTemplate,
  flatDiff,
  hm,
  sessionState,
  useGelatoUi,
  type GelatoAreaSummary,
  type GelatoStation,
} from "@/lib/gelato";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";

const NOW = Date.parse("2026-11-24T12:00:00Z");

const area = (extra: Partial<GelatoAreaSummary> = {}): GelatoAreaSummary => ({
  id: "orders",
  title: "Orders and print jobs",
  written_at: "",
  request_id: "",
  facility: null,
  error: "",
  pending: null,
  sections: [],
  ...extra,
});

const iso = (ms: number) => new Date(ms).toISOString();

afterEach(() => {
  useGelatoUi.setState({ area: "orders", ask: null });
  useDialogs.setState({ named: null });
});

describe("areaState", () => {
  it("is empty with no result", () => {
    expect(areaState(area(), NOW)).toBe("empty");
  });

  it("is fresh right after a result and stale after STALE_S", () => {
    expect(areaState(area({ written_at: iso(NOW - 60_000) }), NOW)).toBe("fresh");
    expect(areaState(area({ written_at: iso(NOW - STALE_S * 1000) }), NOW)).toBe("fresh");
    expect(areaState(area({ written_at: iso(NOW - STALE_S * 1000 - 1000) }), NOW)).toBe("stale");
  });

  it("is refreshing at exactly 15 minutes and timed out one second past", () => {
    expect(PENDING_S).toBe(900);
    const at = (s: number) => area({ pending: { request_id: "r-1", sent_at: (NOW - s * 1000) / 1000 } });
    expect(areaState(at(10), NOW)).toBe("refreshing");
    expect(areaState(at(PENDING_S), NOW)).toBe("refreshing");
    expect(areaState(at(PENDING_S + 1), NOW)).toBe("timed-out");
  });

  it("puts pending before an error and an error before the age", () => {
    expect(areaState(area({ error: "too large", pending: { request_id: "r", sent_at: NOW / 1000 } }), NOW)).toBe("refreshing");
    expect(areaState(area({ error: "too large", written_at: iso(NOW) }), NOW)).toBe("error");
  });

  it("treats an unreadable date as stale", () => {
    expect(areaState(area({ written_at: "yesterday" }), NOW)).toBe("stale");
  });
});

describe("sessionState", () => {
  const session = (extra: Partial<GelatoStation["session"]> = {}): GelatoStation["session"] => ({ written_at: "", sessions: [], error: "", ...extra });
  const row = (expires: number) => ({ tier: "read-only" as const, facility: { code: "ABC", name: "Acme" }, expires_at: iso(expires), purpose: "", delete_command: "" });

  it("is signed out with no sessions", () => {
    expect(sessionState(session(), NOW)).toBe("signed-out");
    expect(sessionState(undefined, NOW)).toBe("signed-out");
  });

  it("is unknown when the file errored", () => {
    expect(sessionState(session({ error: "wrong format" }), NOW)).toBe("unknown");
  });

  it("is signed in while one session is still valid", () => {
    expect(sessionState(session({ sessions: [row(NOW - 1000), row(NOW + 60_000)] }), NOW)).toBe("signed-in");
  });

  it("is expired when every session has expired", () => {
    expect(sessionState(session({ sessions: [row(NOW - 1000)] }), NOW)).toBe("expired");
  });
});

describe("flatDiff", () => {
  it("lists nested and array changes by path", () => {
    const before = { a: { b: 1, c: [1, 2] }, d: "x" };
    const after = { a: { b: 2, c: [1, 3] }, d: "x" };
    expect(flatDiff(before, after)).toEqual({
      rows: [
        { path: "a.b", before: 1, after: 2, kind: "changed" },
        { path: "a.c[1]", before: 2, after: 3, kind: "changed" },
      ],
      truncated: 0,
    });
  });

  it("marks added and removed fields", () => {
    expect(flatDiff({ a: 1, gone: true }, { a: 1, extra: null }).rows).toEqual([
      { path: "gone", before: true, after: undefined, kind: "removed" },
      { path: "extra", before: undefined, after: null, kind: "added" },
    ]);
  });

  it("treats a missing before as all added", () => {
    expect(flatDiff(null, { x: 1 }).rows).toEqual([{ path: "x", before: undefined, after: 1, kind: "added" }]);
  });

  it("flatDiff reports how many rows the cap dropped", () => {
    const after = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i]));
    const small = flatDiff(null, after, 10);
    expect(small.rows).toHaveLength(10);
    expect(small.truncated).toBe(20);
    const big = Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`k${i}`, i]));
    const capped = flatDiff({ gone: 1 }, big);
    expect(capped.rows).toHaveLength(500);
    expect(capped.truncated).toBe(401);
    expect(flatDiff(null, after).truncated).toBe(0);
  });

  it("keeps empty containers as values", () => {
    expect(flatDiff({ a: [1] }, { a: [] }).rows).toEqual([
      { path: "a[0]", before: 1, after: undefined, kind: "removed" },
      { path: "a", before: undefined, after: [], kind: "added" },
    ]);
  });

  it("a dotted key and a nested key never collide", () => {
    expect(flatDiff({ "a.b": 1, a: { b: 2 } }, { "a.b": 1, a: { b: 3 } }).rows).toEqual([{ path: "a.b", before: 2, after: 3, kind: "changed" }]);
    expect(flatDiff({ "a.b": 1, a: { b: 2 } }, { "a.b": 5, a: { b: 2 } }).rows).toEqual([{ path: '["a.b"]', before: 1, after: 5, kind: "changed" }]);
    expect(flatDiff({ x: [1] }, { x: { 0: 1 } }).rows.map((r) => [r.path, r.kind])).toEqual([
      ["x[0]", "removed"],
      ['x["0"]', "added"],
    ]);
    expect(flatDiff(null, { "order-id": { "a b": 1, ok_1: 2 } }).rows.map((r) => r.path)).toEqual(['["order-id"]["a b"]', '["order-id"].ok_1']);
  });

  it("a nested object and a dotted key of equal value still show a difference", () => {
    expect(flatDiff({ "a.b": 1 }, { a: { b: 1 } }).rows).toEqual([
      { path: '["a.b"]', before: 1, after: undefined, kind: "removed" },
      { path: "a.b", before: undefined, after: 1, kind: "added" },
    ]);
  });
});

describe("looks and templates", () => {
  it("gives every draft state a symbol and a word", () => {
    expect(DRAFT_LOOK.pending).toMatchObject({ symbol: "!", word: "Waiting for you" });
    expect(DRAFT_LOOK.invalid).toMatchObject({ symbol: "✕", word: "Can't confirm" });
    expect(DRAFT_LOOK.confirmed).toMatchObject({ symbol: "↻", word: "Confirmed, waiting for Claude" });
    expect(DRAFT_LOOK.done).toMatchObject({ symbol: "✓", word: "Done" });
    expect(DRAFT_LOOK.failed).toMatchObject({ symbol: "✕", word: "Failed" });
    expect(DRAFT_LOOK.declined).toMatchObject({ symbol: "○", word: "Declined in the browser" });
    expect(DRAFT_LOOK["not-run"]).toMatchObject({ symbol: "!", word: "Not run" });
    expect(DRAFT_LOOK.discarded).toMatchObject({ symbol: "○", word: "Discarded" });
  });

  it("gives every area state a symbol and a word", () => {
    expect(Object.fromEntries(Object.entries(AREA_LOOK).map(([k, v]) => [k, `${v.symbol} ${v.word}`]))).toEqual({
      empty: "○ No data",
      fresh: "✓ Fresh",
      stale: "! Stale",
      refreshing: "↻ Refreshing",
      "timed-out": "! Timed out",
      error: "✕ Error",
    });
  });

  it("fills the four templates with the skill name", () => {
    expect(SKILL_TEMPLATES.map((t) => t.label)).toEqual(["Show the latest", "Find something", "Explain a record", "Draft a change"]);
    expect(fillTemplate(SKILL_TEMPLATES[0], "gcw-orders")).toBe("Use the gcw-orders skill to show me the latest records, newest first, with their status.");
    expect(fillTemplate(SKILL_TEMPLATES[1], "gcw-orders")).toBe("Use the gcw-orders skill to find: ");
    expect(fillTemplate(SKILL_TEMPLATES[2], "gcw-orders")).toBe("Use the gcw-orders skill to explain the current state of: ");
    expect(fillTemplate(SKILL_TEMPLATES[3], "gcw-orders")).toBe("Use the gcw-orders skill to prepare a draft (do not run it) that: ");
  });

  it("caps a label from data at 200 characters", () => {
    expect(capLabel("x".repeat(500))).toHaveLength(200);
    expect(capLabel("short")).toBe("short");
  });
});

describe("useGelatoUi", () => {
  it("openArea sets the area and the view", () => {
    useApp.setState({ slug: "demo", view: "gelato" });
    useGelatoUi.getState().openArea("quotes");
    expect(useGelatoUi.getState().area).toBe("quotes");
    expect(useApp.getState().view).toBe("gelato-area");
    expect(claimMainFocus()).toBe(true);
  });

  it("openDraft sets the draft and the view and asks for focus", () => {
    useApp.setState({ slug: "demo", view: "gelato" });
    useGelatoUi.getState().openDraft("d-1");
    expect(useGelatoUi.getState().draft).toBe("d-1");
    expect(useApp.getState().view).toBe("gelato-drafts");
    expect(claimMainFocus()).toBe(true);
  });

  it("openAsk sets the prefill and opens gelato-ask", () => {
    useGelatoUi.getState().openAsk({ text: "hello", skill: "gcw-orders" });
    expect(useGelatoUi.getState().ask).toEqual({ text: "hello", skill: "gcw-orders" });
    expect(useDialogs.getState().named).toBe("gelato-ask");
  });

  it("closeAsk clears the prefill", () => {
    useGelatoUi.getState().openAsk({ text: "x" });
    useGelatoUi.getState().closeAsk();
    expect(useGelatoUi.getState().ask).toBeNull();
  });
});

describe("shared helpers", () => {
  it("hm reads seconds and ISO text and is empty for junk", () => {
    expect(hm(NOW / 1000)).toBe(hm(iso(NOW)));
    expect(hm(iso(NOW))).toMatch(/\d{2}.\d{2}/);
    expect(hm("not a date")).toBe("");
  });

  it("cellText turns any cell into text", () => {
    expect(cellText(null)).toBe("");
    expect(cellText(undefined)).toBe("");
    expect(cellText(3)).toBe("3");
    expect(cellText(false)).toBe("false");
    expect(cellText({ a: [1] })).toBe('{"a":[1]}');
  });

  it("copyText writes the text and toasts", async () => {
    useToasts.setState({ toasts: [] });
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    copyText("a b", "Copied the commands");
    await Promise.resolve();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith("a b");
    expect(useToasts.getState().toasts.map((t) => t.title)).toEqual(["Copied the commands"]);
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    copyText("x");
    expect(useToasts.getState().toasts.map((t) => t.title)).toContain("Couldn't copy");
    vi.unstubAllGlobals();
  });
});
