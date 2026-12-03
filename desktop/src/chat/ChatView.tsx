import { QueryClientProvider } from "@tanstack/react-query";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { SplitView } from "@/components/SplitView";
import { Drawer } from "@/components/shell/Drawer";
import { Status } from "@/components/Status";
import { queryClient } from "@/lib/queries";
import { errorText, toast } from "@/lib/toast";
import { UsageBar } from "@/terminal/UsageBar";
import { Button } from "@/ui";
import { chatApi } from "./api";
import { AgentsStrip } from "./AgentsStrip";
import { BillingBanner } from "./BillingBanner";
import { useChanges } from "./changes";
import { ChangesPanel } from "./ChangesPanel";
import { Checklist } from "./Checklist";
import { ChatEnvContext, type Reveal } from "./env";
import { QuestionPanel } from "./QuestionPanel";
import { connectChat } from "./socket";
import { useChat } from "./store";
import { Timeline } from "./Timeline";
import { EMPTY_STATE } from "./types";
import { useClaimedApprovals } from "./useClaimedApprovals";
import "./ChatView.css";
import "./ChatRows.css";

interface Props {
  slug: string;
  visible: boolean;
  root?: string;
}

const NARROW = 720;
const NO_REQUESTS: string[] = [];

function useNarrow(ref: React.RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setNarrow(el.clientWidth > 0 && el.clientWidth < NARROW);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return narrow;
}

interface SendError {
  message: string;
}

export function stateLook(synced: boolean, state: string, connected: boolean, stopped: boolean) {
  if (!synced) return { status: "idle", word: "Connecting…", symbol: "○" };
  if (state === "error") return { status: "fail", word: "Error", symbol: "✕" };
  if (state === "starting") return { status: "working", word: "Starting Claude…", symbol: "◌" };
  if (state === "running") return { status: "working", word: "Working", symbol: "●" };
  if (state === "waiting") return { status: "needs you", word: "Waiting for you", symbol: "?" };
  if (!connected && stopped) return { status: "idle", word: "Stopped", symbol: "■" };
  return { status: "idle", word: "Idle", symbol: "○" };
}

export function ChatView(props: Props) {
  return (
    <QueryClientProvider client={queryClient}>
      <ChatBody {...props} />
    </QueryClientProvider>
  );
}

function ChatBody({ slug, visible, root }: Props) {
  const state = useChat((s) => s.chats[slug]?.state) ?? EMPTY_STATE;
  const synced = useChat((s) => s.chats[slug]?.synced) ?? false;
  const stoppedFlag = useChat((s) => s.chats[slug]?.stopped) ?? false;
  const empty = useChat((s) => !s.chats[slug]?.order.length);
  const infoNoticeLast = useChat((s) => {
    const c = s.chats[slug];
    const last = c?.items[c.order[c.order.length - 1]];
    return last?.kind === "notice" && last.text === "Stopped.";
  });
  const [text, setText] = useState("");
  const [sendError, setSendError] = useState<SendError | null>(null);
  const [announce, setAnnounce] = useState("");
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const prev = useRef(state.state);
  const claimed = useClaimedApprovals(slug, (state.session_id ?? "").slice(0, 8), visible);
  const pending = useChat((s) => s.chats[slug]?.requests) ?? NO_REQUESTS;
  const heard = useRef(new Set<string>());
  const input = useRef<HTMLTextAreaElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(shell);
  const changesOpen = useChanges((s) => !!s.open[slug]);

  useEffect(() => connectChat(slug), [slug]);

  const busy = state.state === "starting" || state.state === "running" || state.state === "waiting";
  const stopped = stoppedFlag || infoNoticeLast;
  const look = stateLook(synced, state.state, state.connected, stopped);

  useEffect(() => {
    const was = prev.current;
    prev.current = state.state;
    if (!visible || state.state !== "idle" || (was !== "running" && was !== "waiting")) return;
    setAnnounce(stoppedFlag ? "Stopped" : "Claude replied");
  }, [state.state, stoppedFlag, visible]);

  useEffect(() => {
    if (!visible) return;
    const items = useChat.getState().chats[slug]?.items ?? {};
    const hear = (key: string, message: string) => {
      if (heard.current.has(key)) return;
      heard.current.add(key);
      setAnnounce(message);
    };
    for (const id of pending) {
      const r = items[id]?.request;
      if (!r) continue;
      if (r.kind === "question" || r.kind === "plan") hear(id, "Claude needs your answer");
      else hear(r.rid || id, `Approval needed: ${r.tool ?? items[r.tool_use_id ?? ""]?.tool?.name ?? "a tool"}`);
    }
    for (const a of claimed.approvals) hear(a.id, `Approval needed: ${a.tool ?? "a tool"}`);
  }, [pending, claimed.approvals, slug, visible]);

  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setText("");
    setSendError(null);
    try {
      await chatApi.send(slug, { text: body, mode: "queue" });
    } catch (e) {
      setText((t) => t || body);
      setSendError({ message: errorText(e) });
    }
  };

  const stop = async () => {
    useChat.getState().markStopped(slug);
    try {
      await chatApi.interrupt(slug);
    } catch (e) {
      toast("error", "Couldn't stop Claude", errorText(e));
    }
  };

  const forceStop = async () => {
    try {
      await chatApi.interrupt(slug, true);
    } catch (e) {
      toast("error", "Couldn't force stop Claude", errorText(e));
    }
  };

  const retry = async () => {
    try {
      await chatApi.retry(slug);
    } catch (e) {
      toast("error", "Couldn't restart Claude", errorText(e));
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    } else if (e.key === "Escape" && busy && !text) {
      e.preventDefault();
      void stop();
    }
  };

  const closeChanges = useCallback(() => useChanges.getState().setOpen(slug, false), [slug]);
  const focusInput = useCallback(() => input.current?.focus(), []);
  const env = useMemo(
    () => ({
      slug,
      root,
      reveal,
      openChanges: (path?: string) => (path ? useChanges.getState().openAt(slug, path) : useChanges.getState().setOpen(slug, true)),
      focusInput,
      approvals: claimed.approvals,
      answerApproval: claimed.answer,
    }),
    [slug, root, reveal, focusInput, claimed.approvals, claimed.answer],
  );
  const pickAgent = useCallback((id: string) => setReveal((r) => ({ id, n: (r?.n ?? 0) + 1 })), []);

  const failure = state.state === "error" ? (state.refused ?? state.error ?? "Claude stopped with an error.") : null;

  const main = (
    <section className="chat">
      <div className="chat-bar">
        <Status status={look.status} word={look.word} symbol={look.symbol} />
        {state.queued.length > 0 && <span className="chat-queued">{state.queued.length} queued</span>}
      </div>
      {empty && !busy ? (
        <div className="chat-empty">
          <EmptyState title="Chat with Claude" body="Ask the manager anything about this workspace. Claude runs here on your Claude login and keeps the conversation." />
        </div>
      ) : (
        <Timeline slug={slug} state={state.state} selectedModel={state.model} />
      )}
      {failure && (
        <div className="chat-alert" role="alert">
          <span className="selectable">
            <span aria-hidden="true">✕</span> {failure}
          </span>
          <span className="chat-alert-actions">
            <Button size="sm" onClick={() => void retry()}>
              Retry
            </Button>
            {state.force_stop && (
              <Button size="sm" onClick={() => void forceStop()}>
                Force stop
              </Button>
            )}
          </span>
        </div>
      )}
      {sendError && (
        <div className="chat-alert" role="alert">
          <span className="selectable">
            <span aria-hidden="true">✕</span> {sendError.message}
          </span>
        </div>
      )}
      {state.billing && <BillingBanner slug={slug} billing={state.billing} returnFocus={() => input.current?.focus()} />}
      <AgentsStrip slug={slug} busy={busy} onPick={pickAgent} />
      <Checklist slug={slug} busy={busy} />
      <QuestionPanel slug={slug} returnFocus={focusInput} />
      {state.queued.length > 0 && (
        <section className="chat-queue" aria-label="Queued messages">
          <span className="chat-queued">Queued, sent after Claude finishes</span>
          <ol className="chat-queue-list">
            {state.queued.map((q) => (
              <li key={q.id} className="chat-queue-item selectable">
                {q.text}
              </li>
            ))}
          </ol>
        </section>
      )}
      <div className="chat-composer">
        <textarea
          ref={input}
          className="textarea chat-input"
          rows={2}
          aria-label="Message to Claude"
          placeholder="Message Claude. Enter sends, Shift+Enter adds a line."
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="chat-composer-actions">
          {busy && (
            <Button onClick={() => void stop()} title="Stop Claude (Esc)">
              Stop
            </Button>
          )}
          <Button variant="primary" disabled={!text.trim()} onClick={() => void send()}>
            {busy ? "Queue" : "Send"}
          </Button>
        </div>
      </div>
      {state.chat_id && <UsageBar slug={slug} term={state.chat_id} />}
      <div className="sr-only" role="status" aria-live="polite">
        {announce}
      </div>
    </section>
  );

  return (
    <ChatEnvContext.Provider value={env}>
      <div className="chat-shell" ref={shell}>
        <SplitView id="chat-changes" className="chat-split" end hidden={!changesOpen || narrow} defaultWidth={420} min={280} label="Resize the changes panel. Arrow keys move it, Home and End go to the ends, Enter resets.">
          {main}
          {changesOpen && !narrow && <ChangesPanel slug={slug} onClose={closeChanges} />}
        </SplitView>
        <Drawer open={changesOpen && narrow} onClose={closeChanges} title="Changes" side="right">
          <ChangesPanel slug={slug} bare />
        </Drawer>
      </div>
    </ChatEnvContext.Provider>
  );
}
