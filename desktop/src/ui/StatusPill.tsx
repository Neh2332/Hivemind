import type { ReactNode } from "react";
import "./StatusPill.css";

type Tone = "run" | "wait" | "neutral" | "bad";

interface State {
  tone: Tone;
  label: string;
  dot?: boolean;
}

const STATES = {
  working: { tone: "run", label: "Working", dot: true },
  running: { tone: "run", label: "Running", dot: true },
  live: { tone: "run", label: "Live", dot: true },
  connected: { tone: "run", label: "Connected", dot: true },
  waiting: { tone: "wait", label: "Waiting" },
  "needs-you": { tone: "wait", label: "Needs you" },
  ready: { tone: "wait", label: "Ready" },
  done: { tone: "neutral", label: "Done" },
  queued: { tone: "neutral", label: "Queued" },
  paused: { tone: "neutral", label: "Paused" },
  draft: { tone: "neutral", label: "Draft" },
  "in-review": { tone: "neutral", label: "In review" },
  failed: { tone: "bad", label: "Failed" },
} as const satisfies Record<string, State>;

export type PillStatus = keyof typeof STATES;

interface Props {
  status: PillStatus;
  label?: ReactNode;
}

export function StatusPill({ status, label }: Props) {
  const s: State = STATES[status];
  return (
    <span className={`hm-pill hm-pill--${s.tone}`}>
      {s.dot && <span className="hm-pill-dot" aria-hidden="true" />}
      {label ?? s.label}
    </span>
  );
}
