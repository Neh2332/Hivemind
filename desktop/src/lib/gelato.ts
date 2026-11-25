import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { api, ws } from "./api";
import { useDialogs } from "./dialogs";
import { goToView } from "./focus";
import { keysFor, queryClient } from "./queries";
import { errorText, run, toast } from "./toast";
import { useToolkit } from "./toolkit";
import type { Toolkit } from "./types";

export type AreaId = "orders" | "setup" | "inventory" | "quotes";
export const AREAS: AreaId[] = ["orders", "setup", "inventory", "quotes"];
export const AREA_TITLES: Record<AreaId, string> = {
  orders: "Orders and print jobs",
  setup: "Workflows and setup",
  inventory: "Inventory and procurement",
  quotes: "Quotes and shipping",
};

export const STALE_S = 1800;
export const PENDING_S = 900;
export const ASK_MAX = 4000;
export const LABEL_MAX = 200;
export const SETUP_PLUGIN = "gelato-connect-setup";
export const APIS_PLUGIN = "gelato-connect-apis";

export interface GelatoFacility {
  code: string;
  name: string;
}
export interface GelatoSessionRow {
  tier: "read-only" | "read-write" | "delete";
  facility: GelatoFacility | null;
  expires_at: string;
  purpose: string;
  delete_command: string;
}
export interface GelatoSectionSummary {
  id: string;
  title: string;
  skill: string;
  command: string;
  status: "ok" | "error" | "skipped" | "missing";
  count: number | null;
  more: boolean;
}
export interface GelatoAreaSummary {
  id: AreaId;
  title: string;
  written_at: string;
  request_id: string;
  facility: GelatoFacility | null;
  error: string;
  pending: { request_id: string; sent_at: number } | null;
  sections: GelatoSectionSummary[];
}
export interface GelatoSection extends GelatoSectionSummary {
  columns: string[];
  rows: (string | number | boolean | null)[][];
  truncated: boolean;
  note: string;
}
export interface GelatoArea extends GelatoAreaSummary {
  sections: GelatoSection[];
}
export type DraftState = "pending" | "invalid" | "confirmed" | "done" | "failed" | "declined" | "not-run" | "discarded";
export interface GelatoDraftRow {
  id: string;
  title: string;
  skill: string;
  command: string;
  tier: "commit" | "delete";
  facility: GelatoFacility | null;
  created_at: string;
  state: DraftState;
  problem: string;
  decided_at: string;
  finished_at: string;
  changed: boolean;
  ours: boolean;
  sent: boolean;
}
export interface GelatoDraft {
  row: GelatoDraftRow;
  sha: string;
  summary: string;
  args: Record<string, string | number>;
  body: unknown;
  before: unknown;
  decision: { decision: "confirm" | "discard"; at: string; sha: string } | null;
  outcome: { status: string; message: string; finished_at: string; read_back: { columns: string[]; rows: unknown[][] } | null } | null;
}
export interface GelatoStation {
  v: 1;
  on: true;
  terminal: boolean;
  gate: string;
  plugin: { installed: boolean; version: string; enabled: "on" | "off" | "unset"; problem: string };
  session: { written_at: string; sessions: GelatoSessionRow[]; error: string };
  areas: GelatoAreaSummary[];
  drafts: GelatoDraftRow[];
  orphans: { id: string; status: string; finished_at: string }[];
}
export type GelatoAnswer = GelatoStation | { v: 1; on: false };
export interface GelatoSkills {
  plugins: { key: string; name: string; marketplace: string; version: string; installed_at: string; updated_at: string; enabled: "on" | "off" | "unset"; present: boolean }[];
  skills: {
    plugin: string;
    name: string;
    description: string;
    area: AreaId | "account" | "knowledge" | "other";
    ops: { command: string; tier: "query" | "commit" | "delete"; summary: string }[];
  }[];
  update: { installed: Record<string, string>; latest: Record<string, string>; checked_at: string; available: string[]; restart: boolean };
  catalog: { version: string; checked_at: string; operations: number } | null;
  problem: string;
}

export interface Look {
  symbol: string;
  word: string;
  state: "ok" | "warn" | "fail" | "info" | "idle";
}

export type AreaState = "empty" | "fresh" | "stale" | "refreshing" | "timed-out" | "error";
export type SessionState = "signed-out" | "signed-in" | "expired" | "unknown";

export const AREA_LOOK: Record<AreaState, Look> = {
  empty: { symbol: "○", word: "No data", state: "idle" },
  fresh: { symbol: "✓", word: "Fresh", state: "ok" },
  stale: { symbol: "!", word: "Stale", state: "warn" },
  refreshing: { symbol: "↻", word: "Refreshing", state: "info" },
  "timed-out": { symbol: "!", word: "Timed out", state: "warn" },
  error: { symbol: "✕", word: "Error", state: "fail" },
};

export const SESSION_LOOK: Record<SessionState, Look> = {
  "signed-out": { symbol: "○", word: "Signed out", state: "idle" },
  "signed-in": { symbol: "✓", word: "Signed in", state: "ok" },
  expired: { symbol: "!", word: "Expired", state: "warn" },
  unknown: { symbol: "!", word: "Unknown", state: "warn" },
};

export const DRAFT_LOOK: Record<DraftState, Look> = {
  pending: { symbol: "!", word: "Waiting for you", state: "warn" },
  invalid: { symbol: "✕", word: "Can't confirm", state: "fail" },
  confirmed: { symbol: "↻", word: "Confirmed, waiting for Claude", state: "info" },
  done: { symbol: "✓", word: "Done", state: "ok" },
  failed: { symbol: "✕", word: "Failed", state: "fail" },
  declined: { symbol: "○", word: "Declined in the browser", state: "idle" },
  "not-run": { symbol: "!", word: "Not run", state: "warn" },
  discarded: { symbol: "○", word: "Discarded", state: "idle" },
};

export const draftLook = (state: string): Look => DRAFT_LOOK[state as DraftState] ?? { symbol: "?", word: state || "Unknown", state: "idle" };

export const TIER_LOOK: Record<GelatoDraftRow["tier"], Look> = {
  commit: { symbol: "●", word: "Change", state: "info" },
  delete: { symbol: "!", word: "Delete", state: "warn" },
};

export const tierLook = (tier: string): Look => TIER_LOOK[tier as GelatoDraftRow["tier"]] ?? { symbol: "?", word: tier || "Unknown", state: "idle" };

export const SKILL_RE = /^[a-z][a-z0-9:-]{1,80}$/;

export const TIER_WORD: Record<GelatoSessionRow["tier"], string> = {
  "read-only": "Read only",
  "read-write": "Read and write",
  delete: "Delete",
};

export interface SkillTemplate {
  label: string;
  text: string;
}

export const SKILL_TEMPLATES: SkillTemplate[] = [
  { label: "Show the latest", text: "Use the {skill} skill to show me the latest records, newest first, with their status." },
  { label: "Find something", text: "Use the {skill} skill to find: " },
  { label: "Explain a record", text: "Use the {skill} skill to explain the current state of: " },
  { label: "Draft a change", text: "Use the {skill} skill to prepare a draft (do not run it) that: " },
];

export const fillTemplate = (t: SkillTemplate, skill: string) => t.text.split("{skill}").join(skill);

export const capLabel = (text: string) => (text.length > LABEL_MAX ? text.slice(0, LABEL_MAX) : text);

export const hm = (input: string | number) => {
  const d = new Date(typeof input === "number" ? input * 1000 : input);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

export const cellText = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? (JSON.stringify(v) ?? "") : String(v));

export function copyText(text: string, done = "Copied") {
  const fail = (e: unknown) => toast("error", "Couldn't copy", errorText(e));
  try {
    const p = navigator.clipboard?.writeText(text);
    if (p) void p.then(() => toast("success", done, undefined, 2000), fail);
    else fail(new Error("The clipboard is not available."));
  } catch (e) {
    fail(e);
  }
}

const ageMs = (iso: string, nowMs: number) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? Infinity : nowMs - t;
};

export function areaState(summary: GelatoAreaSummary, nowMs: number): AreaState {
  if (summary.pending) return nowMs - summary.pending.sent_at * 1000 > PENDING_S * 1000 ? "timed-out" : "refreshing";
  if (summary.error) return "error";
  if (!summary.written_at) return "empty";
  return ageMs(summary.written_at, nowMs) > STALE_S * 1000 ? "stale" : "fresh";
}

export function sessionState(session: GelatoStation["session"] | undefined, nowMs: number): SessionState {
  if (!session) return "signed-out";
  if (session.error) return "unknown";
  if (!session.sessions.length) return "signed-out";
  return session.sessions.some((s) => ageMs(s.expires_at, nowMs) < 0) ? "signed-in" : "expired";
}

export interface DiffRow {
  path: string;
  before: unknown;
  after: unknown;
  kind: "changed" | "added" | "removed";
}

const DIFF_DEPTH = 32;
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

type Segment = string | number;
type Leaf = [segments: Segment[], value: unknown];

export const diffPath = (segments: Segment[]) =>
  segments.map((s, i) => (typeof s === "number" ? `[${s}]` : IDENT.test(s) ? (i ? `.${s}` : s) : `[${JSON.stringify(s)}]`)).join("");

function flatten(value: unknown, segments: Segment[], out: Map<string, Leaf>, depth: number) {
  const entries: [Segment, unknown][] = Array.isArray(value)
    ? value.map((v, i) => [i, v])
    : value !== null && typeof value === "object"
      ? Object.entries(value as Record<string, unknown>)
      : [];
  if (!entries.length || depth >= DIFF_DEPTH) {
    out.set(JSON.stringify(segments), [segments, value]);
    return;
  }
  for (const [key, v] of entries) flatten(v, [...segments, key], out, depth + 1);
}

const leaves = (value: unknown) => {
  const out = new Map<string, Leaf>();
  if (value !== null && value !== undefined) flatten(value, [], out, 0);
  return out;
};

export function flatDiff(before: unknown, after: unknown, cap = 500): { rows: DiffRow[]; truncated: number } {
  const a = leaves(before);
  const b = leaves(after);
  const rows: DiffRow[] = [];
  let truncated = 0;
  const add = (segments: Segment[], old: unknown, value: unknown, kind: DiffRow["kind"]) => {
    if (rows.length < cap) rows.push({ path: diffPath(segments), before: old, after: value, kind });
    else truncated++;
  };
  for (const [key, [segments, old]] of a) {
    const next = b.get(key);
    if (!next) add(segments, old, undefined, "removed");
    else if (JSON.stringify(old) !== JSON.stringify(next[1])) add(segments, old, next[1], "changed");
  }
  for (const [key, [segments, value]] of b) if (!a.has(key)) add(segments, undefined, value, "added");
  return { rows, truncated };
}

const gelatoRow = (toolkit: Toolkit | undefined) => toolkit?.tools.find((t) => t.id === "gelato");

export function useGelatoOn(slug: string | null): boolean {
  const { data } = useToolkit(slug);
  return !!slug && !!gelatoRow(data)?.enabled;
}

export function gelatoOnNow(slug: string | null): boolean {
  return !!slug && !!gelatoRow(queryClient.getQueryData<Toolkit>(["toolkit", slug]))?.enabled;
}

const isStation = (data: GelatoAnswer | undefined): data is GelatoStation => !!data && data.on === true;

export const stationOf = (data: GelatoAnswer | undefined): GelatoStation | null => (isStation(data) ? data : null);

export const useGelato = (slug: string | null, on: boolean) =>
  useQuery({
    queryKey: ["gelato", slug],
    queryFn: () => api().get<GelatoAnswer>(`${ws(slug!)}/gelato`),
    enabled: !!slug && on,
    refetchInterval: (query) => {
      const s = stationOf(query.state.data);
      const busy = !!s && (s.areas.some((a) => a.pending) || s.drafts.some((d) => d.state === "confirmed"));
      return busy ? 10_000 : 60_000;
    },
  });

export const useGelatoArea = (slug: string | null, area: AreaId) =>
  useQuery({
    queryKey: ["gelato-area", slug, area],
    queryFn: () => api().get<GelatoArea>(`${ws(slug!)}/gelato/areas/${area}`),
    enabled: !!slug,
  });

export const useGelatoDraft = (slug: string | null, id: string | null) =>
  useQuery({
    queryKey: ["gelato-draft", slug, id],
    queryFn: () => api().get<GelatoDraft>(`${ws(slug!)}/gelato/drafts/${encodeURIComponent(id!)}`),
    enabled: !!slug && !!id,
  });

export const useGelatoSkills = (slug: string | null) =>
  useQuery({
    queryKey: ["gelato-skills", slug],
    queryFn: () => api().get<GelatoSkills>(`${ws(slug!)}/gelato/skills`),
    enabled: !!slug,
  });

export const setupPresent = (skills: GelatoSkills | undefined) => !!skills?.plugins.some((p) => p.name === SETUP_PLUGIN && p.present);

export interface AskPrefill {
  text: string;
  area?: AreaId;
  skill?: string;
}

interface GelatoUi {
  area: AreaId;
  ask: AskPrefill | null;
  draft: string | null;
  openArea: (area: AreaId) => void;
  openDraft: (id: string | null) => void;
  openAsk: (prefill: AskPrefill) => void;
  closeAsk: () => void;
}

export const useGelatoUi = create<GelatoUi>((set) => ({
  area: "orders",
  ask: null,
  draft: null,
  openArea: (area) => {
    set({ area });
    goToView("gelato-area");
  },
  openDraft: (draft) => {
    set({ draft });
    goToView("gelato-drafts");
  },
  openAsk: (ask) => {
    set({ ask });
    useDialogs.getState().openNamed("gelato-ask");
  },
  closeAsk: () => set({ ask: null }),
}));

const base = (slug: string) => `${ws(slug)}/gelato`;
const stationKeys = (slug: string) => keysFor(slug, "gelato", "gelato-area", "gelato-draft");

export const refresh = (slug: string, areas: AreaId[]) =>
  run(() => api().post<GelatoStation>(`${base(slug)}/refresh`, { areas }), { failed: "Couldn't refresh Gelato", invalidate: stationKeys(slug) });

export const refreshAll = (slug: string) => refresh(slug, AREAS);

export const ask = (slug: string, body: AskPrefill) =>
  run(() => api().post<{ ok: boolean; request_id: string }>(`${base(slug)}/ask`, body), {
    success: "Sent to Claude",
    failed: "Couldn't send to Claude",
  });

export const session = (slug: string, action: "status" | "sign-in" | "sign-out", facility?: string) =>
  run(() => api().post<{ ok: boolean; request_id: string }>(`${base(slug)}/session`, facility ? { action, facility } : { action }), {
    success: "Sent to Claude",
    failed: "Couldn't send to Claude",
    invalidate: keysFor(slug, "gelato"),
  });

export const runSetup = (slug: string) =>
  run(() => api().post<{ ok: boolean; request_id: string }>(`${base(slug)}/setup`), {
    success: "Sent Gelato setup to Claude",
    failed: "Couldn't start Gelato setup",
    invalidate: keysFor(slug, "gelato-skills"),
  });

export const confirmDraft = (slug: string, id: string, sha: string) =>
  api()
    .post<GelatoDraft>(`${base(slug)}/drafts/${encodeURIComponent(id)}/confirm`, { sha })
    .finally(() => stationKeys(slug).forEach((queryKey) => void queryClient.invalidateQueries({ queryKey })));

export const discardDraft = (slug: string, id: string) =>
  run(() => api().post<GelatoDraft>(`${base(slug)}/drafts/${encodeURIComponent(id)}/discard`), {
    success: "Draft discarded",
    failed: "Couldn't discard the draft",
    invalidate: stationKeys(slug),
  });

export const resendDraft = (slug: string, id: string) =>
  run(() => api().post<GelatoDraft>(`${base(slug)}/drafts/${encodeURIComponent(id)}/resend`), {
    success: "Sent to Claude again",
    failed: "Couldn't send to Claude",
    invalidate: stationKeys(slug),
  });
