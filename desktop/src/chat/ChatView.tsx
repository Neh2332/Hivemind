import { QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { SplitView } from "@/components/SplitView";
import { Drawer } from "@/components/shell/Drawer";
import { queryClient } from "@/lib/queries";
import { errorText, toast } from "@/lib/toast";
import { chatApi } from "./api";
import { AgentsStrip } from "./AgentsStrip";
import { onAnnounce } from "./announce";
import { BannerStack } from "./BannerStack";
import { useChanges } from "./changes";
import { ChangesPanel } from "./ChangesPanel";
import { Checklist } from "./Checklist";
import { Composer } from "./Composer";
import { ChatEnvContext, type Reveal } from "./env";
import { QuestionPanel } from "./QuestionPanel";
import { QueuedList } from "./QueuedList";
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

export function ChatView(props: Props) {
  return (
    <QueryClientProvider client={queryClient}>
      <ChatBody {...props} />
    </QueryClientProvider>
  );
}

function ChatBody({ slug, visible, root }: Props) {
  const state = useChat((s) => s.chats[slug]?.state) ?? EMPTY_STATE;
  const stoppedFlag = useChat((s) => s.chats[slug]?.stopped) ?? false;
  const empty = useChat((s) => !s.chats[slug]?.order.length);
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

  useEffect(() => {
    if (!visible) return;
    return onAnnounce((message) => setAnnounce((cur) => (cur === message ? `${message}\u00a0` : message)));
  }, [visible]);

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

  const stop = async () => {
    useChat.getState().markStopped(slug);
    try {
      await chatApi.interrupt(slug);
    } catch (e) {
      toast("error", "Couldn't stop Claude", errorText(e));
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

  const main = (
    <section className="chat">
      {empty && !busy ? (
        <div className="chat-empty">
          <EmptyState title="Chat with Claude" body="Ask the manager anything about this workspace. Claude runs here on your Claude login and keeps the conversation." />
        </div>
      ) : (
        <Timeline slug={slug} state={state.state} selectedModel={state.model} />
      )}
      {sendError && (
        <div className="chat-alert" role="alert">
          <span className="selectable">
            <span aria-hidden="true">✕</span> {sendError.message}
          </span>
        </div>
      )}
      <AgentsStrip slug={slug} busy={busy} onPick={pickAgent} />
      <Checklist slug={slug} busy={busy} />
      <QuestionPanel slug={slug} returnFocus={focusInput} />
      <QueuedList slug={slug} queued={state.queued} busy={busy} onEdited={focusInput} />
      <BannerStack slug={slug} state={state} returnFocus={focusInput} />
      <Composer slug={slug} state={state} busy={busy} inputRef={input} onStop={() => void stop()} onSendError={(message) => setSendError(message ? { message } : null)} />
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
