import type { TaskStatus } from "./types";

export const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: "Backlog",
  planning: "Planning",
  plan_review: "Plan review",
  in_progress: "In progress",
  in_review: "In review",
  needs_approval: "Needs approval",
  changes_requested: "Changes requested",
  done: "Done",
};

export const STATUS_TONE: Record<TaskStatus, "" | "accent" | "info" | "warning" | "success" | "danger"> = {
  backlog: "",
  planning: "info",
  plan_review: "info",
  in_progress: "accent",
  in_review: "warning",
  needs_approval: "warning",
  changes_requested: "danger",
  done: "success",
};

export const COLUMN_STATUS: Record<string, TaskStatus> = {
  Backlog: "backlog",
  "In progress": "in_progress",
  "In review": "in_review",
  "Needs approval": "needs_approval",
  Done: "done",
};

export const AGENT_STATUS_TONE: Record<string, string> = {
  working: "accent",
  idle: "",
  off: "",
  done: "success",
  stopped: "danger",
  blocked: "danger",
  "needs you": "warning",
  paused: "warning",
};

export const AGENT_COLORS: Record<string, string> = {
  red: "#f2615e",
  blue: "#5ba8ff",
  green: "#48c78e",
  yellow: "#ffd21f",
  purple: "#c38cff",
  orange: "#ff9a4d",
  pink: "#ff79c6",
  cyan: "#4fd1d9",
};

export function timeAgo(input: string | number | null | undefined): string {
  if (input === null || input === undefined || input === "") return "";
  const ms = typeof input === "number" ? (input < 1e12 ? input * 1000 : input) : Date.parse(input);
  if (Number.isNaN(ms)) return "";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function clockTime(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts.slice(11, 19) : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function initials(name: string): string {
  const parts = name
    .replace(/\(.*?\)/g, " ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}
