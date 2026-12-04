import { memo } from "react";
import { agentName, formatElapsed, relPath } from "../derive";
import { useChatEnv } from "../env";
import type { ChatItem } from "../types";
import { useNow } from "../useNow";

interface Props {
  since: number | null;
  tool: ChatItem | null;
}

const EDIT = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const SHELL = ["Bash", "PowerShell"];

const activity = (tool: ChatItem | null, root?: string): string => {
  const t = tool?.tool;
  if (!tool || !t) return "Thinking…";
  const target = relPath(t.path ?? t.detail ?? "", root);
  if (EDIT.includes(t.name)) return `Editing ${target}…`;
  if (t.name === "Read") return `Reading ${target}…`;
  if (SHELL.includes(t.name)) return `Running ${(t.command ?? t.detail ?? "").slice(0, 40)}…`;
  if (t.name === "Grep" || t.name === "Glob") return "Searching…";
  if (t.name === "WebFetch" || t.name === "WebSearch") return "Searching the web…";
  if (t.name === "Agent" || t.name === "Task") return `Waiting on ${agentName(tool)}…`;
  return `Using ${t.name}…`;
};

const Live = memo(function Live({ since, tool }: Props) {
  const now = useNow();
  const { root } = useChatEnv();
  return (
    <div className="chat-row chat-live">
      <span className="hm-hex chat-live-hex" aria-hidden="true" />
      <span className="chat-live-text">{activity(tool, root)}</span>
      {since !== null && <span className="chat-live-time">{formatElapsed(now - since)}</span>}
      <span className="chat-live-esc">esc to interrupt</span>
    </div>
  );
});

export function WorkingRow({ state, since, tool }: { state: string; since: number | null; tool: ChatItem | null }) {
  if (state === "waiting") {
    return (
      <div className="chat-row chat-live is-waiting">
        <span aria-hidden="true">?</span> <span className="chat-live-wait">Waiting for you</span>
      </div>
    );
  }
  if (state !== "starting" && state !== "running") return null;
  return <Live since={since} tool={tool} />;
}
