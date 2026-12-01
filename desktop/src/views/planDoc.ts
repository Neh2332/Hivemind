import type { PlanRow, TaskStatus } from "@/lib/types";

export interface PlanStepData {
  text: string;
  done: boolean;
}

export type PlanSegment = { kind: "md"; text: string } | { kind: "steps"; steps: PlanStepData[] };

const STEP = /^\s*(?:[-*+]|\d{1,9}[.)])\s+\[([ xX])\]\s+(\S.*?)\s*$/;
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;

export function splitPlan(markdown: string): PlanSegment[] {
  const out: PlanSegment[] = [];
  let buffer: string[] = [];
  let fence = "";

  const flush = () => {
    const text = buffer.join("\n");
    if (text.trim()) out.push({ kind: "md", text });
    buffer = [];
  };

  for (const raw of markdown.split("\n")) {
    const line = raw.replace(/\r$/, "");
    const f = FENCE.exec(line);
    if (f && !fence) fence = f[1];
    else if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = "";
    const match = fence || f ? null : STEP.exec(line);
    if (!match) {
      buffer.push(raw);
      continue;
    }
    const step = { text: match[2], done: match[1] !== " " };
    const last = out[out.length - 1];
    if (buffer.every((l) => !l.trim()) && last?.kind === "steps") {
      buffer = [];
      last.steps.push(step);
    } else {
      flush();
      out.push({ kind: "steps", steps: [step] });
    }
  }
  flush();
  return out;
}

export const planSteps = (segments: PlanSegment[]): PlanStepData[] => segments.flatMap((s) => (s.kind === "steps" ? s.steps : []));

const TIERS: TaskStatus[][] = [["in_progress", "changes_requested"], ["plan_review", "planning"], ["backlog"]];
export const RECENT_CLAUDE_PLAN_S = 7 * 24 * 3600;

const newest = (rows: PlanRow[]): PlanRow | null => rows.reduce<PlanRow | null>((a, p) => (!a || p.modified > a.modified ? p : a), null);

export function activePlan(plans: PlanRow[], nowS: number): PlanRow | null {
  for (const tier of TIERS) {
    const hit = newest(plans.filter((p) => p.source === "task" && p.task !== null && tier.includes(p.task.status)));
    if (hit) return hit;
  }
  return newest(plans.filter((p) => p.source === "claude" && !p.agent && nowS - p.modified <= RECENT_CLAUDE_PLAN_S));
}
