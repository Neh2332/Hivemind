import { statusLook } from "@/lib/status";
import type { Agent } from "@/lib/types";
import type { AgentStatus } from "@/ui";

const BY_TONE: Record<string, AgentStatus> = {
  working: "working",
  waiting: "waiting",
  fail: "waiting",
  paused: "paused",
  done: "done",
  queued: "queued",
  stopped: "queued",
};

export function agentLook(a: Agent): { status: AgentStatus; word: string } {
  const look = statusLook(a.paused ? "paused" : a.status, "agent");
  return { status: BY_TONE[look.tone] ?? "queued", word: look.word };
}

export const agentTask = (a: Agent): string => a.activity || a.description || (a.kind === "manager" ? "Talking with you" : "");
