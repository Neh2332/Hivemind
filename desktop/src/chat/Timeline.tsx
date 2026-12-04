import { ArrowDown } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { errorText, toast } from "@/lib/toast";
import { Button } from "@/ui";
import { chatApi } from "./api";
import { buildRows } from "./derive";
import { useChatEnv } from "./env";
import { useChat, useChatText } from "./store";
import type { ChatItem, ChatRunState } from "./types";
import { AssistantRow } from "./rows/AssistantRow";
import { DiffRow } from "./rows/DiffRow";
import { NoticeRow } from "./rows/NoticeRow";
import { PlanCard } from "./rows/PlanCard";
import { ReasoningRow } from "./rows/ReasoningRow";
import { ApprovalRequest, RequestCard, RequestNote } from "./rows/RequestCard";
import { TestResult } from "./rows/TestResult";
import { TurnMeta } from "./rows/TurnMeta";
import { UserRow } from "./rows/UserRow";
import { WorkingRow } from "./rows/WorkingRow";
import { WorkLog } from "./rows/WorkLog";

const EMPTY_ORDER: string[] = [];
const EMPTY_ITEMS: Record<string, ChatItem> = {};
const NEAR_BOTTOM = 48;
const NEAR_TOP = 48;
const TAIL = 150;
const EARLIER = 300;

interface Props {
  slug: string;
  state: ChatRunState;
  selectedModel: string;
}

export function Timeline({ slug, state, selectedModel }: Props) {
  const order = useChat((s) => s.chats[slug]?.order) ?? EMPTY_ORDER;
  const items = useChat((s) => s.chats[slug]?.items) ?? EMPTY_ITEMS;
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const rows = useMemo(() => buildRows(order, items), [order, items]);
  const { approvals } = useChatEnv();
  const loose = useMemo(() => approvals.filter((a) => !a.tool_use_id || items[a.tool_use_id]?.kind !== "tool"), [approvals, items]);

  const { since, running } = useMemo(() => {
    let since: number | null = null;
    let running: ChatItem | null = null;
    for (let i = order.length - 1; i >= 0; i--) {
      const it = items[order[i]];
      if (!it) continue;
      if (!running && it.kind === "tool" && it.tool?.status === "running") running = it;
      if (it.kind === "user") {
        const t = it.ts ? Date.parse(it.ts) : NaN;
        since = Number.isNaN(t) ? null : t;
        break;
      }
    }
    return { since, running };
  }, [order, items]);

  const [count, setCount] = useState(TAIL);
  const [atBottom, setAtBottom] = useState(true);
  const anchor = useRef<{ el: Element; top: number } | null>(null);
  const asking = useRef(false);
  const dry = useRef<string | null>(null);
  const start = Math.max(0, rows.length - count);
  const shown = start ? rows.slice(start) : rows;

  const follow = useCallback(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, []);

  const markAnchor = () => {
    const el = ref.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    for (const child of Array.from(el.children)) {
      const r = child.getBoundingClientRect();
      if (r.bottom > top) {
        anchor.current = { el: child, top: r.top - top };
        return;
      }
    }
  };

  useLayoutEffect(() => {
    const a = anchor.current;
    const el = ref.current;
    if (!a || !el) return;
    anchor.current = null;
    if (a.el.isConnected) el.scrollTop += a.el.getBoundingClientRect().top - el.getBoundingClientRect().top - a.top;
  });

  const older = () => {
    if (anchor.current) return;
    if (start > 0) {
      markAnchor();
      setCount((c) => c + TAIL);
      return;
    }
    const first = order[0];
    if (!first || asking.current || dry.current === first) return;
    asking.current = true;
    const epoch = useChat.getState().chats[slug]?.epoch;
    chatApi
      .earlier(slug, first, EARLIER)
      .then(({ items: got }) => {
        if (useChat.getState().chats[slug]?.epoch !== epoch) return;
        if (!got.length) {
          dry.current = first;
          return;
        }
        markAnchor();
        useChat.getState().prepend(slug, got);
        setCount((c) => c + TAIL);
      })
      .catch((e) => toast("error", "Couldn't load earlier messages", errorText(e)))
      .finally(() => {
        asking.current = false;
      });
  };

  const jump = () => {
    stick.current = true;
    setAtBottom(true);
    setCount(TAIL);
    follow();
  };

  useLayoutEffect(follow, [rows, loose, state, follow, count]);

  useEffect(() => {
    let frame = 0;
    const off = useChatText.subscribe(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        follow();
      });
    });
    return () => {
      off();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [follow]);

  return (
    <div className="chat-timeline-wrap">
      <div
        ref={ref}
        className="chat-timeline"
        role="log"
        aria-live="off"
        aria-label="Claude conversation"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
          stick.current = bottom;
          setAtBottom(bottom);
          if (el.scrollTop < NEAR_TOP) older();
        }}
      >
        {shown.map((row) => {
          switch (row.type) {
            case "user":
              return <UserRow key={row.key} slug={slug} item={row.item} />;
            case "assistant":
              return <AssistantRow key={row.key} slug={slug} item={row.item} />;
            case "notice":
              return <NoticeRow key={row.key} item={row.item} />;
            case "reasoning":
              return <ReasoningRow key={row.key} slug={slug} item={row.item} />;
            case "work":
              return <WorkLog key={row.key} steps={row.steps} />;
            case "diff":
              return <DiffRow key={row.key} item={row.item} />;
            case "test":
              return <TestResult key={row.key} item={row.item} />;
            case "request":
              return row.item.request?.kind === "plan" ? <PlanCard key={row.key} item={row.item} /> : row.item.request?.kind === "question" ? <RequestNote key={row.key} item={row.item} /> : <RequestCard key={row.key} item={row.item} />;
            case "turn":
              return <TurnMeta key={row.key} item={row.item} stat={row.stat} answeredBy={row.model} selectedModel={selectedModel} />;
          }
        })}
        {loose.map((a) => (
          <div key={a.id} className="chat-row">
            <ApprovalRequest a={a} />
          </div>
        ))}
        <WorkingRow state={state} since={since} tool={running} />
      </div>
      {!atBottom && (
        <Button size="sm" variant="primary" className="chat-jump" onClick={jump}>
          <ArrowDown size={14} aria-hidden="true" /> Jump to latest
        </Button>
      )}
    </div>
  );
}
