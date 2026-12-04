import { ArrowDown } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { initials } from "@/lib/format";
import { errorText, toast } from "@/lib/toast";
import { Button } from "@/ui";
import { chatApi } from "./api";
import { tabId } from "./AgentSwitcher";
import { agentName, buildRows, inSubtree, type Row } from "./derive";
import { useChatEnv } from "./env";
import { splitMarkdownBlocks } from "./markdownBlocks";
import { useRoot } from "./pick";
import { useChat, useChatText } from "./store";
import type { ChatItem, ChatRunState } from "./types";
import { AssistantRow } from "./rows/AssistantRow";
import { DiffRow } from "./rows/DiffRow";
import { MarkdownBlock } from "./rows/MarkdownBlock";
import { NoticeRow } from "./rows/NoticeRow";
import { PlanCard } from "./rows/PlanCard";
import { PrCard } from "./rows/PrCard";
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
// shortcut: duplicates --dur-fast, read the token if it changes
const FADE_MS = 160;

interface Props {
  slug: string;
  state: ChatRunState;
  selectedModel: string;
  tabbed: boolean;
  threadId: string;
}

export type Entry = { type: "day"; key: string; label: string } | { type: "head"; key: string; model: string | null; latest: boolean } | { type: "row"; row: Row };

const stamp = (ts: string | undefined) => {
  const t = ts ? Date.parse(ts) : NaN;
  return Number.isNaN(t) ? null : t;
};

const rowTs = (row: Row) => (row.type === "work" ? row.steps[0]?.item.ts : row.item.ts);

function dayLabel(d: Date): string {
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "Today";
  if (d.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

function entriesOf(rows: Row[]): Entry[] {
  const out: Entry[] = [];
  let day = "";
  let afterAsk = false;
  let lastHead = -1;
  rows.forEach((row, i) => {
    const t = stamp(rowTs(row));
    if (t !== null) {
      const d = new Date(t);
      if (d.toDateString() !== day) {
        day = d.toDateString();
        out.push({ type: "day", key: `day:${row.key}`, label: dayLabel(d) });
      }
    }
    if (row.type === "user" || row.type === "brief") afterAsk = true;
    else if (afterAsk && row.type !== "turn") {
      afterAsk = false;
      const end = rows.slice(i).find((r) => r.type === "turn" || r.type === "user");
      lastHead = out.length;
      out.push({ type: "head", key: `head:${row.key}`, model: end?.type === "turn" ? end.model : null, latest: false });
    }
    out.push({ type: "row", row });
  });
  const last = out[lastHead];
  if (last?.type === "head") last.latest = true;
  return out;
}

export function sliceFrom(entries: Entry[], first: Row): number {
  let i = entries.findIndex((e) => e.type === "row" && e.row === first);
  while (i > 0 && entries[i - 1].type !== "row") i--;
  return Math.max(0, i);
}

function BriefRow({ item }: { item: ChatItem }) {
  const input = (item.tool?.input ?? {}) as { prompt?: unknown; description?: unknown };
  const text = typeof input.prompt === "string" && input.prompt ? input.prompt : typeof input.description === "string" ? input.description : "";
  return (
    <div className="chat-row chat-brief">
      <span className="chat-brief-label" aria-hidden="true">
        Manager
      </span>
      <span className="sr-only">Manager asked: </span>
      <div className="chat-brief-text selectable">{text}</div>
    </div>
  );
}

function ResultRow({ item }: { item: ChatItem }) {
  const text = item.tool?.output ?? "";
  if (!text.trim()) return null;
  return (
    <div className="chat-row chat-assistant chat-result selectable">
      <span className="sr-only">{agentName(item)}: </span>
      {splitMarkdownBlocks(text).map((block, i) => (
        <MarkdownBlock key={i} text={block} />
      ))}
    </div>
  );
}

export function Timeline({ slug, state, selectedModel, tabbed, threadId }: Props) {
  const order = useChat((s) => s.chats[slug]?.order) ?? EMPTY_ORDER;
  const items = useChat((s) => s.chats[slug]?.items) ?? EMPTY_ITEMS;
  const epoch = useChat((s) => s.chats[slug]?.epoch);
  const root = useRoot(slug);
  const [shownRoot, setShownRoot] = useState(root);
  const [leaving, setLeaving] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const known = useRef(new WeakSet<Element>());
  const quiet = useRef(true);
  const seen = useRef({ count: 0, epoch, root: shownRoot });
  const rows = useMemo(() => buildRows(order, items, shownRoot), [order, items, shownRoot]);
  const entries = useMemo(() => entriesOf(rows), [rows]);
  const { approvals } = useChatEnv();
  const loose = useMemo(() => (shownRoot ? [] : approvals.filter((a) => !a.tool_use_id || items[a.tool_use_id]?.kind !== "tool")), [approvals, items, shownRoot]);

  const { since, running } = useMemo(() => {
    let since: number | null = null;
    let running: ChatItem | null = null;
    for (let i = order.length - 1; i >= 0; i--) {
      const it = items[order[i]];
      if (!it) continue;
      if (!running && it.kind === "tool" && it.tool?.status === "running" && (!shownRoot || (it.id !== shownRoot && inSubtree(items, it.id, shownRoot)))) running = it;
      if (!shownRoot && it.kind === "user") {
        since = stamp(it.ts);
        break;
      }
    }
    if (shownRoot) since = stamp(items[shownRoot]?.ts);
    return { since, running };
  }, [order, items, shownRoot]);
  const live: ChatRunState = shownRoot && items[shownRoot]?.tool?.status !== "running" ? "idle" : state;

  const [count, setCount] = useState(TAIL);
  const [atBottom, setAtBottom] = useState(true);
  const anchor = useRef<{ el: Element; top: number } | null>(null);
  const asking = useRef(false);
  const dry = useRef<string | null>(null);
  const start = Math.max(0, rows.length - count);
  const shown = start ? entries.slice(sliceFrom(entries, rows[start])) : entries;
  const lastTurn = useMemo(() => rows.findLast((r) => r.type === "turn")?.key, [rows]);

  useEffect(() => {
    if (root === shownRoot) {
      setLeaving(false);
      return;
    }
    const swap = () => {
      stick.current = true;
      setCount(TAIL);
      setShownRoot(root);
      setLeaving(false);
    };
    if (document.documentElement.dataset.motion === "reduce") {
      swap();
      return;
    }
    setLeaving(true);
    const timer = window.setTimeout(swap, FADE_MS);
    return () => window.clearTimeout(timer);
  }, [root, shownRoot]);

  const follow = useCallback(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, []);

  const markAnchor = () => {
    const el = ref.current;
    if (!el) return;
    quiet.current = true;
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

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const was = seen.current;
    if (was.count !== count || was.epoch !== epoch || was.root !== shownRoot) quiet.current = true;
    seen.current = { count, epoch, root: shownRoot };
    const kids = Array.from(el.children);
    if (!kids.length) return;
    for (const child of kids) {
      if (known.current.has(child)) continue;
      if (!quiet.current) child.classList.add("is-entering");
      known.current.add(child);
    }
    quiet.current = false;
  });

  const older = () => {
    if (anchor.current) return;
    if (start > 0) {
      markAnchor();
      setCount((c) => c + TAIL);
      return;
    }
    // shortcut: subagent thread shows only loaded items, fetch by parent if users need older subagent history
    if (shownRoot) return;
    const first = order[0];
    if (!first || asking.current || dry.current === first) return;
    asking.current = true;
    const askEpoch = useChat.getState().chats[slug]?.epoch;
    chatApi
      .earlier(slug, first, EARLIER)
      .then(({ items: got }) => {
        if (useChat.getState().chats[slug]?.epoch !== askEpoch) return;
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

  const name = shownRoot && items[shownRoot] ? agentName(items[shownRoot]) : "Manager";
  const headLive = live === "running" || live === "waiting";

  const render = (row: Row) => {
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
      case "brief":
        return <BriefRow key={row.key} item={row.item} />;
      case "result":
        return <ResultRow key={row.key} item={row.item} />;
      case "pr":
        return <PrCard key={row.key} pr={row.pr} />;
      case "request":
        return row.item.request?.kind === "plan" ? <PlanCard key={row.key} item={row.item} /> : row.item.request?.kind === "question" ? <RequestNote key={row.key} item={row.item} /> : <RequestCard key={row.key} item={row.item} />;
      case "turn":
        return <TurnMeta key={row.key} item={row.item} stat={row.stat} answeredBy={row.model} selectedModel={selectedModel} latest={row.key === lastTurn} />;
    }
  };

  return (
    <div className={leaving ? "chat-timeline-wrap is-leaving" : "chat-timeline-wrap"} id={threadId} role={tabbed ? "tabpanel" : undefined} aria-labelledby={tabbed ? tabId(slug, root) : undefined}>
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
        {shown.map((e) =>
          e.type === "day" ? (
            <div key={e.key} className="chat-day" role="separator" aria-label={e.label}>
              <span aria-hidden="true">{e.label}</span>
            </div>
          ) : e.type === "head" ? (
            <div key={e.key} className="chat-turn-head" aria-hidden="true">
              <span className={e.latest && headLive ? "hm-hex chat-turn-hex is-live" : "hm-hex chat-turn-hex"}>{initials(name)}</span>
              <span className="chat-turn-name">{name}</span>
              <span className="chat-turn-model">{e.model ?? selectedModel}</span>
            </div>
          ) : (
            <Fragment key={e.row.key}>{render(e.row)}</Fragment>
          ),
        )}
        {loose.map((a) => (
          <div key={a.id} className="chat-row">
            <ApprovalRequest a={a} />
          </div>
        ))}
        <WorkingRow state={live} since={since} tool={running} />
      </div>
      {!atBottom && (
        <Button size="sm" variant="primary" className="chat-jump" onClick={jump}>
          <ArrowDown size={14} aria-hidden="true" /> Jump to latest
        </Button>
      )}
    </div>
  );
}
