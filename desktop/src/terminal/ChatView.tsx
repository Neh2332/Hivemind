import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DiffView } from "@/components/DiffView";
import { Menu } from "@/components/Menu";
import { Markdown } from "@/components/Markdown";
import { type ChatItem, type ToolStatus, isChange, isSlashCommand, sendToClaude, stopClaude, toUnifiedDiff, useChatStream } from "@/lib/chat";
import { on } from "@/lib/bus";
import { errorText, toast } from "@/lib/toast";
import { ChatApprovals } from "./ChatApprovals";
import { ChatChanges, type Reveal } from "./ChatChanges";
import { Composer } from "./Composer";
import { MAX_RERUN_COMMAND, TestCard } from "./TestCard";
import "./ChatView.css";

const WAIT_TEXT = "Waiting for Claude to start…";
const SLOW_TEXT = "Hivemind has not heard from this Claude session yet. The chat fills in once Claude starts; the Terminal tab shows it now.";
const LATE_TEXT = "Not in the transcript yet. Check the Terminal tab.";
const ANSWER_NOTE = "Answer the approval card above first.";
const LATE_AFTER_MS = 30_000;
const SLOW_AFTER_MS = 15_000;

const TOOL_STATUS: Record<ToolStatus, [string, string]> = {
  running: ["…", "running"],
  done: ["✓", "done"],
  error: ["✕", "error"],
  denied: ["⊘", "denied"],
  interrupted: ["■", "stopped"],
};

const OUTPUT_LINES = 20;
const INTERACTIVE = ["AskUserQuestion", "ExitPlanMode"];

function interactiveText(name: string, input: string): string | null {
  try {
    const data = JSON.parse(input) as { plan?: unknown; questions?: { question?: string; header?: string; options?: { label?: string; description?: string }[] }[] };
    if (name === "ExitPlanMode") return typeof data.plan === "string" ? data.plan : null;
    if (!Array.isArray(data.questions)) return null;
    return data.questions
      .map((q) => {
        const options = (q.options ?? []).map((o) => `- ${o.label ?? ""}${o.description ? `: ${o.description}` : ""}`).join("\n");
        return [q.header ? `**${q.header}**` : "", q.question ?? "", options].filter(Boolean).join("\n\n");
      })
      .join("\n\n---\n\n");
  } catch {
    return null;
  }
}

function ToolOutput({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const lines = text.split("\n");
  const long = lines.length > OUTPUT_LINES;
  return (
    <>
      <pre className="chat-tool-pre selectable">{long && !all ? lines.slice(0, OUTPUT_LINES).join("\n") : text}</pre>
      {long && (
        <button type="button" className="btn sm ghost chat-tool-more" onClick={() => setAll(!all)}>
          {all ? "Show less" : `Show all (${lines.length} lines)`}
        </button>
      )}
    </>
  );
}

const NOTICE_SYMBOL = { info: "", warn: "! ", error: "✕ ", output: "" } as const;

interface Pending {
  key: number;
  text: string;
  at: number;
}

export function elapsedText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

interface RowActions {
  onShow: (id: string) => void;
  onRerun: (command: string) => void;
  onTerminal: () => void;
  locked: boolean;
}

const ToolRow = memo(function ToolRow({ item, actions, hit }: { item: ChatItem; actions: RowActions; hit: boolean }) {
  const [open, setOpen] = useState(false);
  const tool = item.tool;
  if (!tool) return null;
  const [symbol, word] = TOOL_STATUS[tool.status] ?? TOOL_STATUS.done;
  const interactive = INTERACTIVE.includes(tool.name);
  const shown = interactive ? interactiveText(tool.name, tool.input) : null;
  return (
    <div className={`chat-tool ${tool.status}${hit ? " chat-hit" : ""}`} data-item={item.id}>
      <div className="chat-tool-bar">
        <button type="button" className="chat-tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="chat-tool-status">{`${symbol} ${word}`}</span>
          <b className="chat-tool-name">{tool.name}</b>
          <span className="chat-tool-detail truncate">{tool.detail}</span>
        </button>
        {isChange(item) && (
          <button type="button" className="btn sm ghost chat-tool-show" onClick={() => actions.onShow(item.id)}>
            Show in Changes
          </button>
        )}
      </div>
      {interactive && (
        <div className="chat-tool-ask">
          {shown !== null ? <Markdown text={shown} className="chat-md" /> : <pre className="chat-tool-pre selectable">{tool.input}</pre>}
          {tool.status === "running" && (
            <button type="button" className="btn sm" onClick={actions.onTerminal}>
              Answer in terminal
            </button>
          )}
        </div>
      )}
      {tool.test && <TestCard item={item} disabled={actions.locked} onRerun={() => actions.onRerun(tool.command)} />}
      {open && (
        <div className="chat-tool-body">
          {tool.input && !interactive && <pre className="chat-tool-pre selectable">{tool.input}</pre>}
          {tool.hunks.length > 0 && <DiffView diff={toUnifiedDiff(tool.path, tool.hunks)} />}
          {tool.output && <ToolOutput text={tool.output} />}
        </div>
      )}
    </div>
  );
});

const ItemView = memo(function ItemView({ item, actions, hit }: { item: ChatItem; actions: RowActions; hit: boolean }) {
  const mark = hit ? " chat-hit" : "";
  if (item.kind === "notice" && item.level === "output") {
    return (
      <div className={`chat-output${mark}`} data-item={item.id}>
        <div className="chat-output-label">Output</div>
        <pre className="chat-output-pre selectable">{item.text}</pre>
        {item.truncated && <div className="chat-trunc">Shortened for display.</div>}
      </div>
    );
  }
  if (item.kind === "notice") {
    return (
      <div className={`chat-notice ${item.level ?? "info"}${mark}`} data-item={item.id}>
        {`${NOTICE_SYMBOL[item.level ?? "info"]}${item.text}`}
      </div>
    );
  }
  if (item.kind === "tool") return <ToolRow item={item} actions={actions} hit={hit} />;
  return (
    <div className={`chat-bubble ${item.kind}${mark}`} data-item={item.id}>
      <Markdown text={item.text} className="chat-md" copy />
      {item.truncated && <div className="chat-trunc">Shortened for display.</div>}
    </div>
  );
});

function PendingBubble({ entry }: { entry: Pending }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const wait = entry.at + LATE_AFTER_MS - Date.now();
    if (wait <= 0) {
      setLate(true);
      return;
    }
    const t = setTimeout(() => setLate(true), wait);
    return () => clearTimeout(t);
  }, [entry.at]);
  return (
    <div className="chat-bubble user pending">
      <div className="chat-pending-text">{entry.text}</div>
      <div className={`chat-pending-note${late ? " late" : ""}`}>{late ? LATE_TEXT : "Sending…"}</div>
    </div>
  );
}

const PROMPT_CHARS = 80;

export function findText(it: ChatItem): string {
  return [it.text, it.tool?.name, it.tool?.detail].filter(Boolean).join("\n").toLowerCase();
}

function promptLabel(text: string): string {
  return Array.from(text.replace(/\s+/g, " ").trim()).slice(0, PROMPT_CHARS).join("");
}

interface Props {
  sid: string;
  slug: string;
  visible?: boolean;
  onShowTerminal: () => void;
}

export function ChatView({ sid, slug, visible = false, onShowTerminal }: Props) {
  const { state, items, more, before, send, typedArrivals, resets, resetTyped } = useChatStream(sid);
  const [pending, setPending] = useState<Pending[]>([]);
  const [slow, setSlow] = useState(false);
  const [away, setAway] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [cards, setCards] = useState(0);
  const [changesOpen, setChangesOpen] = useState(false);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const anchor = useRef<{ first: string; height: number; top: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const handled = useRef(0);
  const seq = useRef(0);
  const busySince = useRef(Date.now());
  const ignored = useRef("");
  const findRef = useRef<HTMLInputElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const [findSeq, setFindSeq] = useState(0);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  useEffect(() => {
    setSlow(false);
    if (state.state !== "waiting") return;
    const t = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(t);
  }, [state.state]);

  useEffect(() => {
    if (!state.busy) return;
    busySince.current = Date.now();
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [state.busy]);

  useEffect(() => {
    const delta = typedArrivals - handled.current;
    handled.current = typedArrivals;
    if (delta > 0) setPending((p) => p.slice(delta));
  }, [typedArrivals]);

  useEffect(() => {
    if (!resets) return;
    const seen = new Set(resetTyped);
    setPending((p) => p.filter((x) => !seen.has(x.text.trim())));
  }, [resets, resetTyped]);

  useEffect(() => {
    setLoadingEarlier(false);
    anchor.current = null;
  }, [before, resets]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const held = anchor.current;
    if (held && items[0]?.id !== held.first) {
      el.scrollTop = el.scrollHeight - held.height + held.top;
      anchor.current = null;
    } else if (!held && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, pending, state.busy, state.state]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return findOpen && q ? items.filter((it) => findText(it).includes(q)) : [];
  }, [items, query, findOpen]);
  const hitIndex = matches.length ? Math.min(at, matches.length - 1) : 0;
  const hitId = matches.length ? matches[hitIndex].id : "";

  const scrollToItem = (id: string) => {
    stick.current = false;
    listRef.current?.querySelector(`[data-item="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center" });
  };

  useEffect(() => {
    if (hitId) scrollToItem(hitId);
  }, [hitId]);

  const openFind = () => {
    setFindOpen(true);
    setFindSeq((n) => n + 1);
  };

  useEffect(() => {
    if (!findSeq) return;
    findRef.current?.focus();
    findRef.current?.select();
  }, [findSeq]);

  useEffect(() => on("chat:find", () => visibleRef.current && openFind()), []);

  const closeFind = () => {
    setFindOpen(false);
    setQuery("");
    setAt(0);
  };

  const step = (by: number) => {
    if (matches.length) setAt((hitIndex + by + matches.length) % matches.length);
  };

  const prompts = useMemo(
    () =>
      items
        .filter((it) => it.kind === "user")
        .reverse()
        .map((it) => ({ label: promptLabel(it.text) || "(empty)", onClick: () => scrollToItem(it.id) })),
    [items],
  );

  const loadEarlier = () => {
    const el = listRef.current;
    if (loadingEarlier || !send({ t: "earlier", before })) return;
    anchor.current = { first: items[0]?.id ?? "", height: el?.scrollHeight ?? 0, top: el?.scrollTop ?? 0 };
    stick.current = false;
    setLoadingEarlier(true);
  };

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    stick.current = near;
    setAway(!near);
  };

  const jump = () => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    stick.current = true;
    setAway(false);
  };

  const working = useMemo(() => {
    let tool = "";
    let since = NaN;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (!tool && it.kind === "tool" && it.tool?.status === "running") tool = it.tool.detail || it.tool.name;
      if (it.kind === "user" || it.kind === "notice") {
        since = Date.parse(it.ts);
        break;
      }
    }
    return { tool, since };
  }, [items]);

  const submit = async (text: string): Promise<boolean> => {
    const entry = { key: ++seq.current, text, at: Date.now() };
    const track = !isSlashCommand(text);
    if (track) setPending((p) => [...p, entry]);
    try {
      await sendToClaude(sid, text);
      return true;
    } catch (e) {
      if (track) setPending((p) => p.filter((x) => x.key !== entry.key));
      toast("error", "Couldn't send to Claude", errorText(e));
      return false;
    }
  };

  const submitRef = useRef(submit);
  submitRef.current = submit;

  const showChange = useCallback((id: string) => {
    setChangesOpen(true);
    setReveal((r) => ({ id, seq: (r?.seq ?? 0) + 1 }));
  }, []);

  const rerun = useCallback((command: string) => {
    void submitRef.current(`Run the tests again with: ${command.slice(0, MAX_RERUN_COMMAND)}`);
  }, []);

  const stop = () => {
    void stopClaude(sid).catch((e) => toast("error", "Couldn't stop Claude", errorText(e)));
  };

  const prefix = state.session_id.slice(0, 8);
  const showCards = visible && !!prefix;
  const raw = state.attention;
  const answering = showCards && cards > 0 && raw?.type === "permission_prompt";
  const attention = raw && !answering && raw.ts && raw.ts === ignored.current ? null : raw;
  const locked = !!attention;
  useEffect(() => {
    if (answering && raw) ignored.current = raw.ts;
  }, [answering, raw]);
  const actions = useMemo<RowActions>(() => ({ onShow: showChange, onRerun: rerun, onTerminal: onShowTerminal, locked }), [showChange, rerun, onShowTerminal, locked]);

  const base = Number.isFinite(working.since) ? working.since : busySince.current;
  const workingText = ["● Working", working.tool, elapsedText((now - base) / 1000)].filter(Boolean).join(" · ");

  return (
    <div
      className="chat-view"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") {
          e.preventDefault();
          openFind();
        }
      }}
    >
      <div className="chat-bar">
        <button type="button" className="btn sm ghost" title="Find in chat (Ctrl+F)" aria-pressed={findOpen} onClick={() => (findOpen ? closeFind() : openFind())}>
          Find
        </button>
        {findOpen && (
          <>
            <input
              ref={findRef}
              className="chat-find-input"
              placeholder="Find in chat"
              aria-label="Find in chat"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setAt(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  step(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  e.stopPropagation();
                  closeFind();
                }
              }}
            />
            {query.trim() && (
              <span className="chat-find-count muted" role="status">
                {matches.length ? `${hitIndex + 1} of ${matches.length}` : "No matches"}
              </span>
            )}
          </>
        )}
        <Menu trigger="Prompts" title="Prompts" align="left" items={prompts.length ? prompts : [{ label: "No prompts yet" }]} />
      </div>
      <ChatChanges sid={sid} items={items} busy={state.busy} open={changesOpen} onToggle={() => setChangesOpen((o) => !o)} reveal={reveal} />
      <div className="chat-list-wrap">
        <div className="chat-list" ref={listRef} onScroll={onScroll} role="log" aria-label="Claude conversation">
          {state.state === "waiting" && (
            <div className="chat-state" role="status">
              <div>{WAIT_TEXT}</div>
              {slow && (
                <>
                  <div className="muted">{SLOW_TEXT}</div>
                  <button type="button" className="btn" onClick={onShowTerminal}>
                    Show terminal
                  </button>
                </>
              )}
            </div>
          )}
          {state.state === "unavailable" && (
            <div className="chat-state" role="status">
              <div>{state.reason || "The chat is not available for this session."}</div>
              <button type="button" className="btn" onClick={onShowTerminal}>
                Show terminal
              </button>
            </div>
          )}
          {more && (
            <button type="button" className="btn sm chat-earlier" disabled={loadingEarlier} onClick={loadEarlier}>
              {loadingEarlier ? "Loading earlier messages…" : "Load earlier messages"}
            </button>
          )}
          {items.map((it) => (
            <ItemView key={it.id} item={it} actions={actions} hit={it.id === hitId} />
          ))}
          {pending.map((p) => (
            <PendingBubble key={p.key} entry={p} />
          ))}
          {state.busy && (
            <div className="chat-working" role="status">
              {workingText}
            </div>
          )}
        </div>
        {away && (
          <button type="button" className="btn chat-jump" onClick={jump}>
            Jump to latest
          </button>
        )}
      </div>
      {showCards && <ChatApprovals slug={slug} prefix={prefix} onCount={setCards} />}
      {attention && !answering && (
        <div className="chat-attention" role="status">
          <span>⚠ Claude is asking something in the terminal.</span>
          <button type="button" className="btn sm" onClick={onShowTerminal}>
            Open terminal
          </button>
        </div>
      )}
      <Composer slug={slug} busy={state.busy} disabled={locked} note={answering ? ANSWER_NOTE : undefined} onSend={submit} onStop={stop} />
    </div>
  );
}
