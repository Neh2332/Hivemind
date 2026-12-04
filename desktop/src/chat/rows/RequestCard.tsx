import { Check, X } from "lucide-react";
import { memo, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { alwaysLabel, isCommand, RISK } from "@/components/ApprovalWatcher";
import { initials } from "@/lib/format";
import { errorText, toast } from "@/lib/toast";
import type { Approval } from "@/lib/types";
import { useApp } from "@/store";
import { Button } from "@/ui";
import { chatApi } from "../api";
import { requestId } from "../derive";
import { useChatEnv } from "../env";
import { useChat } from "../store";
import type { ChatItem } from "../types";
import { useNow } from "../useNow";

export const CARD_GUARD_MS = 1000;

const LABEL = { approval: "Approval", ask: "Claude Code asked", plan: "Plan", question: "Question" } as const;

const GOOD = ["approve", "allow"];

export function answerWord(item: ChatItem): { symbol: string; word: string } {
  const r = item.request;
  if (!r) return { symbol: "?", word: "Waiting for you" };
  if (r.state === "withdrawn") return { symbol: "○", word: "Withdrawn" };
  if (r.state === "pending") return { symbol: "?", word: "Waiting for you" };
  const decision = (r.answer as { decision?: string } | undefined)?.decision;
  if (r.kind === "question") return { symbol: "✓", word: "Answered" };
  if (r.kind === "plan") return GOOD.includes(decision ?? "") ? { symbol: "✓", word: "Approved" } : { symbol: "↺", word: "Kept planning" };
  if (r.kind === "ask") return decision === "deny" ? { symbol: "⊘", word: "Denied" } : { symbol: "✓", word: "Allowed" };
  return decision === "reject" ? { symbol: "⊘", word: "Rejected" } : { symbol: "✓", word: "Approved" };
}

const BADGE: Record<string, ReactNode> = { "✓": <Check size={12} aria-hidden="true" />, "⊘": <X size={12} aria-hidden="true" /> };

const receiptText = (item: ChatItem, what: string): string => {
  const r = item.request!;
  const decision = (r.answer as { decision?: string } | undefined)?.decision;
  if (r.state === "withdrawn") return `Approval withdrawn: ${what}`;
  if (r.kind === "ask") return `You ${decision === "deny" ? "denied" : "allowed"} ${what}`;
  return `You ${decision === "reject" ? "denied" : "approved"} ${what}`;
};

export const RequestNote = memo(function RequestNote({ item }: { item: ChatItem }) {
  const { slug } = useChatEnv();
  const { symbol, word } = answerWord(item);
  const r = item.request;
  const used = useChat((st) => (r?.tool_use_id ? st.chats[slug]?.items[r.tool_use_id]?.tool : undefined));
  const kind = r?.kind ?? "approval";
  const inline = kind === "approval" || kind === "ask";
  const what = r?.detail || used?.command || used?.detail || LABEL[kind];
  const text = inline ? receiptText(item, what) : undefined;
  return (
    <div className="chat-row chat-receipt" data-chat-item={item.id}>
      <span className={symbol === "⊘" ? "chat-receipt-badge is-bad" : symbol === "✓" ? "chat-receipt-badge is-ok" : "chat-receipt-badge"} aria-hidden="true">
        {BADGE[symbol] ?? symbol}
      </span>
      {inline ? (
        <span className="chat-receipt-text" title={text}>
          {text}
        </span>
      ) : (
        <span className="chat-receipt-text">
          <span className="chat-notice-word">{LABEL[kind]}:</span> {word}
        </span>
      )}
    </div>
  );
});

export function useArmed(): boolean {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setArmed(true), CARD_GUARD_MS);
    return () => clearTimeout(t);
  }, []);
  return armed;
}

export function useGuarded() {
  const armed = useArmed();
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = async (job: () => Promise<boolean>) => {
    if (!armed || inflight.current) return;
    inflight.current = true;
    setBusy(true);
    let done = false;
    try {
      done = await job();
    } finally {
      inflight.current = done;
      if (alive.current && !done) setBusy(false);
    }
  };
  return { disabled: !armed || busy, run };
}

interface ShellProps {
  agent: string;
  ts?: string;
  summary?: string;
  risk?: string;
  command: string;
  prompt: boolean;
  reason?: string;
  actions: ReactNode;
}

function ChatApproval({ agent, ts, summary, risk, command, prompt, reason, actions }: ShellProps) {
  const id = useId();
  const now = useNow();
  const setView = useApp((s) => s.setView);
  const since = ts ? Date.parse(ts) : NaN;
  const mins = Math.floor((now - since) / 60_000);
  const waited = Number.isNaN(since) ? "" : mins < 1 ? "Waiting just now" : mins < 60 ? `Waiting ${mins}m` : mins < 2880 ? `Waiting ${Math.floor(mins / 60)}h` : `Waiting ${Math.floor(mins / 1440)}d`;
  const look = RISK[risk ?? ""];
  return (
    <section className="chat-row chat-approval" aria-labelledby={id}>
      <div className="chat-approval-top">
        <span className="hm-hex chat-approval-hex" aria-hidden="true">
          {initials(agent)}
        </span>
        <span id={id} className="chat-approval-title">
          {agent} needs your approval
        </span>
        {waited && <span className="chat-approval-wait">{waited}</span>}
      </div>
      {summary && (
        <p className="chat-approval-summary">
          <span className={`badge ${look?.tone ?? ""}`}>{look?.label ?? "Check this"}</span> {summary}
        </p>
      )}
      <pre className="chat-approval-cmd selectable">
        {prompt && (
          <span className="chat-approval-prompt" aria-hidden="true">
            ${" "}
          </span>
        )}
        {command}
      </pre>
      {reason && (
        <p className="chat-approval-reason selectable" title={reason}>
          {reason}
        </p>
      )}
      <div className="chat-approval-actions">
        {actions}
        <Button className="chat-approval-inbox" onClick={() => setView("inbox")}>
          Open in Inbox
        </Button>
      </div>
    </section>
  );
}

export function ApprovalRequest({ a }: { a: Approval }) {
  const { answerApproval, focusInput } = useChatEnv();
  const { disabled, run } = useGuarded();
  const answer = (decision: "approve" | "reject", always = false) =>
    run(async () => {
      const ok = await answerApproval(a, decision, always);
      if (ok) focusInput();
      return ok;
    });
  const detail = a.detail || "(no details)";
  const command = isCommand(a);
  return (
    <ChatApproval
      agent={a.agent ?? "manager"}
      ts={a.ts}
      summary={a.summary}
      risk={a.risk}
      command={command ? detail : `${a.tool}: ${detail}`}
      prompt={command}
      reason={a.reason}
      actions={
        <>
          <Button variant="primary" className="chat-approve" disabled={disabled} onClick={() => void answer("approve")}>
            Approve
          </Button>
          <Button className="chat-deny" disabled={disabled} onClick={() => void answer("reject")}>
            Deny
          </Button>
          <Button className="chat-always" disabled={disabled} onClick={() => void answer("approve", true)}>
            {alwaysLabel(a)}
          </Button>
        </>
      }
    />
  );
}

function AskRequest({ item }: { item: ChatItem }) {
  const { slug, focusInput } = useChatEnv();
  const { disabled, run } = useGuarded();
  const r = item.request!;
  const used = useChat((st) => (r.tool_use_id ? st.chats[slug]?.items[r.tool_use_id]?.tool : undefined));
  const tool = r.tool ?? used?.name;
  const detail = r.detail ?? used?.command ?? used?.detail ?? "(no details)";
  const command = isCommand({ id: "", tool });
  const respond = (decision: "allow" | "deny") =>
    run(async () => {
      try {
        await chatApi.respond(slug, { request_id: requestId(item), decision });
        focusInput();
        return true;
      } catch (e) {
        toast("error", "Couldn't answer Claude Code", errorText(e));
        return false;
      }
    });
  return (
    <ChatApproval
      agent={r.agent ?? "manager"}
      ts={item.ts}
      command={command || !tool ? detail : `${tool}: ${detail}`}
      prompt={command}
      reason={r.reason}
      actions={
        <>
          <Button variant="primary" className="chat-approve" disabled={disabled} onClick={() => void respond("allow")}>
            Approve
          </Button>
          <Button className="chat-deny" disabled={disabled} onClick={() => void respond("deny")}>
            Deny
          </Button>
        </>
      }
    />
  );
}

export const RequestCard = memo(function RequestCard({ item }: { item: ChatItem }) {
  const r = item.request;
  if (!r) return null;
  if (r.state !== "pending") return <RequestNote item={item} />;
  if (r.kind === "ask") return <AskRequest item={item} />;
  return null;
});
