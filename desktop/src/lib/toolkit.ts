import { useQuery } from "@tanstack/react-query";
import { api, ws } from "./api";
import { emit } from "./bus";
import { keysFor, queryClient } from "./queries";
import { errorText, run, toast } from "./toast";
import type { ActionResult, Autopilot, Beads, BeadsIssue, TerminalInfo, ToolRow, Toolkit, ToolState } from "./types";

export interface StatusLook {
  symbol: string;
  word: string;
  tone: string;
}

export const TOOL_LOOK: Record<ToolState, StatusLook> = {
  ready: { symbol: "✓", word: "ready", tone: "success" },
  missing: { symbol: "✗", word: "missing", tone: "danger" },
  "needs sign-in": { symbol: "!", word: "needs sign-in", tone: "warning" },
  off: { symbol: "○", word: "off", tone: "" },
};

export const AUTOPILOT_LOOK: Record<string, StatusLook> = {
  off: { symbol: "○", word: "off", tone: "" },
  running: { symbol: "●", word: "running", tone: "accent" },
  waiting: { symbol: "◐", word: "waiting", tone: "warning" },
  done: { symbol: "✓", word: "done", tone: "success" },
  stopped: { symbol: "■", word: "stopped", tone: "" },
  open: { symbol: "✗", word: "stopped by the breaker", tone: "danger" },
};

export const BREAKER_LOOK: Record<string, StatusLook> = {
  closed: { symbol: "✓", word: "closed", tone: "success" },
  "half-open": { symbol: "◐", word: "half-open", tone: "warning" },
  open: { symbol: "✗", word: "open", tone: "danger" },
};

export const ISSUE_LOOK: Record<string, StatusLook> = {
  open: { symbol: "○", word: "open", tone: "" },
  in_progress: { symbol: "●", word: "in progress", tone: "accent" },
  blocked: { symbol: "!", word: "blocked", tone: "danger" },
  deferred: { symbol: "◌", word: "deferred", tone: "" },
  closed: { symbol: "✓", word: "closed", tone: "success" },
};

export const lookOf = (table: Record<string, StatusLook>, key: string): StatusLook => table[key] ?? { symbol: "?", word: key || "unknown", tone: "" };

export const CLAUDE_SETUP_URL = "https://code.claude.com/docs/en/setup";

export const useToolkit = (slug: string | null) =>
  useQuery({
    queryKey: ["toolkit", slug],
    queryFn: () => api().get<Toolkit>(`${ws(slug!)}/toolkit`),
    enabled: !!slug,
    refetchInterval: 60_000,
  });

export const useBeads = (slug: string | null, live: boolean) =>
  useQuery({
    queryKey: ["beads", slug],
    queryFn: () => api().get<Beads>(`${ws(slug!)}/beads`),
    enabled: !!slug,
    refetchInterval: live ? 5000 : false,
  });

export const useAutopilot = (slug: string | null) =>
  useQuery({
    queryKey: ["autopilot", slug],
    queryFn: () => api().get<Autopilot>(`${ws(slug!)}/autopilot`),
    enabled: !!slug,
    refetchInterval: (q) => (q.state.data && (q.state.data.state === "running" || q.state.data.state === "waiting") ? 3000 : 30_000),
  });

export const setToolEnabled = (slug: string, tool: string, enabled: boolean) =>
  run(() => api().patch<Toolkit>(`${ws(slug)}/toolkit`, { tool, enabled }), { failed: `Couldn't turn ${tool} ${enabled ? "on" : "off"}`, invalidate: keysFor(slug, "toolkit") });

export async function recheckTools(slug: string): Promise<void> {
  const res = await run(() => api().post<Toolkit>(`${ws(slug)}/toolkit/ensure`), { quiet: true, failed: "Couldn't check the tools", invalidate: keysFor(slug, "toolkit", "beads") });
  if (!res) return;
  const changes = res.changes ?? [];
  const warnings = res.warnings ?? [];
  if (warnings.length) toast("warning", "Tools checked with warnings", warnings.join("\n"));
  toast("success", changes.length ? "Tools updated" : "Tools checked, nothing to change", changes.join("\n") || undefined);
}

export async function installTool(slug: string, tool: ToolRow): Promise<void> {
  try {
    const info = await api().post<TerminalInfo>(`${ws(slug)}/toolkit/install/${encodeURIComponent(tool.id)}`);
    emit("terminal:attach", info);
    toast("info", `Installing ${tool.label}`, "Follow it in the terminal tab, then press Re-check.");
  } catch (e) {
    toast("error", `Couldn't install ${tool.label}`, errorText(e));
  }
}

export async function signInGitHub(slug: string): Promise<void> {
  try {
    const info = await api().post<TerminalInfo>(`${ws(slug)}/github/auth/login`);
    emit("terminal:attach", info);
  } catch (e) {
    toast("error", "Couldn't start GitHub sign-in", errorText(e));
  }
}

export const startAutopilot = (slug: string, limits: { max_loops?: number; max_per_hour?: number } = {}) =>
  run(() => api().post<Autopilot>(`${ws(slug)}/autopilot/start`, limits), { success: "Autopilot is on", failed: "Couldn't start Autopilot", invalidate: keysFor(slug, "autopilot") });

export const stopAutopilot = (slug: string) =>
  run(() => api().post<Autopilot>(`${ws(slug)}/autopilot/stop`), { success: "Autopilot is off", failed: "Couldn't stop Autopilot", invalidate: keysFor(slug, "autopilot") });

export const resetAutopilot = (slug: string) =>
  run(() => api().post<Autopilot>(`${ws(slug)}/autopilot/reset`), { success: "Autopilot reset", failed: "Couldn't reset Autopilot", invalidate: keysFor(slug, "autopilot") });

export async function toggleAutopilot(slug: string): Promise<void> {
  const cur = await api()
    .get<Autopilot>(`${ws(slug)}/autopilot`)
    .catch(() => null);
  if (cur?.on) await stopAutopilot(slug);
  else await startAutopilot(slug);
}

export interface NewBead {
  title: string;
  type: string;
  priority: number;
  description: string;
  blocked_by: string[];
}

export const createBead = (slug: string, body: NewBead) =>
  run(() => api().post<ActionResult & { issue?: BeadsIssue }>(`${ws(slug)}/beads`, body), { failed: "Couldn't create the Beads issue", invalidate: keysFor(slug, "beads") });

export const setBeadStatus = (slug: string, id: string, action: "claim" | "block" | "reopen" | "close", reason = "") =>
  run(() => api().post<ActionResult>(`${ws(slug)}/beads/${encodeURIComponent(id)}/status`, { action, reason }), {
    failed: `Couldn't ${action} ${id}`,
    invalidate: keysFor(slug, "beads"),
  });

export function reportContext(slug: string, kind: "pr" | "file" | "issue" | "none", label: string): void {
  try {
    void api()
      .post(`${ws(slug)}/context`, { kind, label: label.slice(0, 120) })
      .catch(() => undefined);
  } catch {
    return;
  }
}

export const bmadReady = (slug: string | null): boolean =>
  !!slug && queryClient.getQueryData<Toolkit>(["toolkit", slug])?.tools.find((t) => t.id === "bmad")?.state === "ready";
