import { useMemo } from "react";
import { Button } from "@/ui";
import { formatElapsed, runningAgents } from "./derive";
import { useChat } from "./store";
import type { ChatItem } from "./types";
import { useNow } from "./useNow";

const EMPTY_ITEMS: Record<string, ChatItem> = {};
const EMPTY_ORDER: string[] = [];

function Strip({ agents, onPick }: { agents: ReturnType<typeof runningAgents>; onPick: (id: string) => void }) {
  const now = useNow();
  return (
    <div className="chat-agents" role="group" aria-label="Running subagents">
      {agents.map((a) => (
        <Button key={a.id} size="sm" onClick={() => onPick(a.id)} title="Show this subagent in the conversation">
          <span className="chat-tool-mark is-running" aria-hidden="true">
            ●
          </span>
          {a.name}
          <span className="sr-only">, running</span>
          {a.since !== null && <span className="chat-agents-time"> {formatElapsed(now - a.since)}</span>}
        </Button>
      ))}
    </div>
  );
}

export function AgentsStrip({ slug, busy, onPick }: { slug: string; busy: boolean; onPick: (id: string) => void }) {
  const items = useChat((s) => s.chats[slug]?.items) ?? EMPTY_ITEMS;
  const order = useChat((s) => s.chats[slug]?.order) ?? EMPTY_ORDER;
  const agents = useMemo(() => runningAgents(order, items), [order, items]);
  if (!busy || !agents.length) return null;
  return <Strip agents={agents} onPick={onPick} />;
}
