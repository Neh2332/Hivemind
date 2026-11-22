import { AGENT_COLORS } from "@/lib/format";
import { statusLook } from "@/lib/status";
import type { Agent } from "@/lib/types";
import { Hex, type HexTone } from "./Hex";
import "./controls.css";

const RING: Record<string, string> = {
  done: " is-done",
  idle: " is-idle",
  off: " is-idle",
  paused: " is-idle",
  stopped: " is-fail",
  blocked: " is-fail",
};

const TONE: Record<string, HexTone> = { working: "working", "needs you": "waiting", done: "done" };

export function BeeAvatar({ agent }: { agent: Agent }) {
  const { word } = statusLook(agent.status, "agent");
  return (
    <span className={`hv-ring is-full${RING[agent.status] ?? ""}`} title={word} role="img" aria-label={`${agent.name}, ${word}`}>
      <span aria-hidden="true">
        <Hex label={agent.name} tone={TONE[agent.status] ?? "idle"} dot={AGENT_COLORS[agent.color]} size="sm" />
      </span>
    </span>
  );
}
