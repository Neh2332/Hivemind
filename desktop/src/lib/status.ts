import { STATUS_LABEL } from "./format";
import type { TaskStatus } from "./types";

export type StatusTone = "working" | "waiting" | "queued" | "paused" | "stopped" | "done" | "fail";
export type StatusKind = "task" | "agent" | "state";
type Entry = readonly [symbol: string, tone: StatusTone];

const TASK: Record<TaskStatus, Entry> = {
  backlog: ["○", "queued"],
  planning: ["↻", "working"],
  plan_review: ["◆", "waiting"],
  in_progress: ["●", "working"],
  in_review: ["◆", "waiting"],
  needs_approval: ["!", "waiting"],
  changes_requested: ["✕", "fail"],
  done: ["✓", "done"],
};

const AGENT: Record<string, Entry> = {
  working: ["●", "working"],
  idle: ["○", "queued"],
  off: ["○", "stopped"],
  done: ["✓", "done"],
  stopped: ["✕", "fail"],
  blocked: ["✕", "fail"],
  "needs you": ["!", "waiting"],
  paused: ["⏸", "paused"],
};

const STATE: Record<string, Entry> = {
  ok: ["✓", "done"],
  warn: ["!", "waiting"],
  fail: ["✕", "fail"],
  info: ["●", "working"],
  idle: ["○", "queued"],
};

const TABLES: Record<StatusKind, Record<string, Entry>> = { task: TASK, agent: AGENT, state: STATE };
const ALL: Record<string, Entry> = { ...STATE, ...AGENT, ...TASK };
const FALLBACK: Entry = ["○", "queued"];
const WORDS: Record<string, string> = { ...STATUS_LABEL, ok: "OK", warn: "Warning", fail: "Failed", info: "Info" };

export const STATUS_SYMBOL: Record<string, string> = Object.fromEntries(
  Object.entries(ALL).map(([key, [symbol]]) => [key, symbol]),
);

function humanize(status: string): string {
  const text = status.replace(/_/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function statusLook(status: string, kind?: StatusKind): { symbol: string; word: string; tone: StatusTone } {
  const [symbol, tone] = (kind ? TABLES[kind] : ALL)[status] ?? FALLBACK;
  return { symbol, word: WORDS[status] ?? humanize(status), tone };
}
