import type { KeyboardEvent } from "react";
import { initials } from "@/lib/format";
import { nextIndex } from "@/lib/roving";
import type { ChatAgent } from "./derive";
import { usePicked, useRoot } from "./pick";

type Status = ChatAgent["status"] | "idle";

interface Props {
  slug: string;
  agents: ChatAgent[];
  managerStatus: Status;
  threadId: string;
}

const WORD: Record<Status, string> = { working: "working", waiting: "waiting for approval", done: "done", idle: "" };

export const tabId = (slug: string, id: string | null) => `chat-tab-${slug}-${id ?? "manager"}`;

export function AgentSwitcher({ slug, agents, managerStatus, threadId }: Props) {
  const picked = useRoot(slug);
  const pick = usePicked((s) => s.pick);
  if (!agents.length) return null;
  const tabs: { id: string | null; name: string; status: Status }[] = [{ id: null, name: "Manager", status: managerStatus }, ...agents];

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const nodes = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
    const to = nextIndex(e.currentTarget, nodes, nodes.indexOf(e.target as HTMLElement), e.key, "horizontal", true);
    if (to === null) return;
    e.preventDefault();
    nodes[to].focus();
    pick(slug, tabs[to].id);
  };

  return (
    <div className="chat-switch-wrap">
      <div role="tablist" aria-label="Agents in this chat" className="chat-switch" onKeyDown={onKeyDown}>
        {tabs.map((t) => {
          const selected = t.id === picked;
          return (
            <button key={t.id ?? "manager"} type="button" role="tab" id={tabId(slug, t.id)} aria-selected={selected} aria-controls={threadId} tabIndex={selected ? 0 : -1} className="chat-tab" data-status={t.status} onClick={() => pick(slug, t.id)}>
              <span className="hm-hex chat-tab-hex" aria-hidden="true">
                {initials(t.name)}
              </span>
              <span className="chat-tab-name truncate" title={t.name}>
                {t.name}
              </span>
              {t.status === "waiting" && <span className="chat-tab-dot hm-pulse" aria-hidden="true" />}
              {WORD[t.status] && <span className="sr-only">, {WORD[t.status]}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
