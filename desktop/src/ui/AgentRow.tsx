import { initials } from "@/lib/format";
import "./AgentRow.css";

export type AgentStatus = "working" | "waiting" | "done" | "queued" | "paused" | "idle";

const LABEL: Record<AgentStatus, string> = {
  working: "Working",
  waiting: "Waiting",
  done: "Done",
  queued: "Queued",
  paused: "Paused",
  idle: "Idle",
};

interface Props {
  name: string;
  task?: string;
  status: AgentStatus;
  label?: string;
  selected?: boolean;
  onSelect?: () => void;
}

export function AgentAvatar({ name, active }: { name: string; active: boolean }) {
  return (
    <span className={active ? "hm-hex hm-agent-avatar is-active" : "hm-hex hm-agent-avatar"} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

export function AgentRow({ name, task, status, label, selected, onSelect }: Props) {
  const active = status === "working" || status === "waiting";
  return (
    <button type="button" className="hm-agent" data-status={status} aria-pressed={!!selected} onClick={onSelect}>
      <AgentAvatar name={name} active={active} />
      <span className="hm-agent-text">
        <span className="hm-agent-name">{name}</span>
        {task && <span className="hm-agent-meta">{task}</span>}
      </span>
      <span className={status === "working" ? "hm-agent-dot hm-pulse" : "hm-agent-dot"} aria-hidden="true" />
      <span className={status === "waiting" ? "hm-agent-meta is-waiting" : "hm-agent-meta"}>{label ?? LABEL[status]}</span>
    </button>
  );
}
