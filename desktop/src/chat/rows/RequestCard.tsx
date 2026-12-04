import { memo, useEffect, useRef, useState } from "react";
import { ApprovalDetails, alwaysLabel } from "@/components/ApprovalWatcher";
import { errorText, toast } from "@/lib/toast";
import type { Approval } from "@/lib/types";
import { ApprovalCard } from "@/ui";
import { chatApi } from "../api";
import { requestId } from "../derive";
import { useChatEnv } from "../env";
import { useChat } from "../store";
import type { ChatItem } from "../types";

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

export const RequestNote = memo(function RequestNote({ item }: { item: ChatItem }) {
  const { symbol, word } = answerWord(item);
  return (
    <div className="chat-row chat-request-note" data-chat-item={item.id}>
      <span aria-hidden="true">{symbol}</span> <span className="chat-notice-word">{LABEL[item.request?.kind ?? "approval"]}:</span> {word}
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

export function ApprovalRequest({ a }: { a: Approval }) {
  const { answerApproval, focusInput } = useChatEnv();
  const { disabled, run } = useGuarded();
  const answer = (decision: "approve" | "reject", always = false) =>
    run(async () => {
      const ok = await answerApproval(a, decision, always);
      if (ok) focusInput();
      return ok;
    });
  return (
    <ApprovalCard
      title="Approval needed"
      approveLabel="Approve"
      secondaryLabel="Reject"
      tertiaryLabel={alwaysLabel(a)}
      disabled={disabled}
      onApprove={() => void answer("approve")}
      onSecondary={() => void answer("reject")}
      onTertiary={() => void answer("approve", true)}
    >
      <ApprovalDetails a={a} />
    </ApprovalCard>
  );
}

function AskRequest({ item }: { item: ChatItem }) {
  const { slug, focusInput } = useChatEnv();
  const { disabled, run } = useGuarded();
  const r = item.request!;
  const used = useChat((st) => (r.tool_use_id ? st.chats[slug]?.items[r.tool_use_id]?.tool : undefined));
  const tool = r.tool ?? used?.name;
  const detail = r.detail ?? used?.command ?? used?.detail;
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
    <ApprovalCard
      title="Claude Code asks"
      approveLabel="Allow"
      secondaryLabel="Deny"
      disabled={disabled}
      onApprove={() => void respond("allow")}
      onSecondary={() => void respond("deny")}
    >
      <div className="chat-request-body">
        <div className="chat-request-what">
          {r.agent && <span className="chat-request-agent">{r.agent}</span>}
          {tool && <span className="chat-tool-name">{tool}</span>}
        </div>
        {detail && <pre className="chat-tool-pre selectable">{detail}</pre>}
        {r.reason && <div className="chat-request-reason selectable">{r.reason}</div>}
      </div>
    </ApprovalCard>
  );
}

export const RequestCard = memo(function RequestCard({ item }: { item: ChatItem }) {
  const r = item.request;
  if (!r) return null;
  if (r.state !== "pending") return <RequestNote item={item} />;
  if (r.kind === "ask") return <AskRequest item={item} />;
  return null;
});
