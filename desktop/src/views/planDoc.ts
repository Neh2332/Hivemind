export interface PlanStepData {
  text: string;
  done: boolean;
}

export type PlanSegment = { kind: "md"; text: string } | { kind: "steps"; steps: PlanStepData[] };

const STEP = /^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*$/;
const FENCE = /^\s*(```|~~~)/;

export function splitPlan(markdown: string): PlanSegment[] {
  const out: PlanSegment[] = [];
  let buffer: string[] = [];
  let fenced = false;

  const flush = () => {
    const text = buffer.join("\n");
    if (text.trim()) out.push({ kind: "md", text });
    buffer = [];
  };

  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) fenced = !fenced;
    const match = fenced ? null : STEP.exec(line.replace(/\r$/, ""));
    if (!match) {
      buffer.push(line);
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
