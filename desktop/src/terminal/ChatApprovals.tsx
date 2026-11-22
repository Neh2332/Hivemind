import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ApprovalDetails, alwaysLabel, decide, isInteractive, isQuestion } from "@/components/ApprovalWatcher";
import { useChatClaims } from "@/lib/chat";
import { useApprovals } from "@/lib/queries";
import { toast } from "@/lib/toast";
import type { Approval } from "@/lib/types";

export const CARD_GUARD_MS = 1000;

type Answer = (a: Approval, decision: "approve" | "reject" | "pass", always: boolean) => Promise<void>;

function ApprovalCard({ a, more, onAnswer }: { a: Approval; more: number; onAnswer: Answer }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const t = setTimeout(() => setArmed(true), CARD_GUARD_MS);
    return () => {
      alive.current = false;
      clearTimeout(t);
    };
  }, []);

  const click = async (decision: "approve" | "reject" | "pass", always = false) => {
    if (!armed || inflight.current) return;
    inflight.current = true;
    setBusy(true);
    try {
      await onAnswer(a, decision, always);
    } finally {
      inflight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const off = !armed || busy;
  return (
    <section className="chat-approval" aria-label="Approval needed">
      <div className="chat-approval-title">{`⚠ Approve this action?${more > 0 ? `  (${more} more waiting)` : ""}`}</div>
      <div className="chat-approval-body">
        <ApprovalDetails a={a} />
      </div>
      <div className="chat-approval-foot">
        <button type="button" className="btn danger" disabled={off} onClick={() => void click("reject")}>
          Deny
        </button>
        {!isInteractive(a) && (
          <button type="button" className="btn" disabled={off} onClick={() => void click("approve", true)} title="Approve now and every time this exact action comes up again">
            {alwaysLabel(a)}
          </button>
        )}
        {isQuestion(a) ? (
          <button type="button" className="btn primary" disabled={off} onClick={() => void click("pass")} title="Leave it for Claude's own dialog in the terminal">
            Answer in terminal
          </button>
        ) : (
          <button type="button" className="btn primary" disabled={off} onClick={() => void click("approve")}>
            Approve
          </button>
        )}
      </div>
    </section>
  );
}

export function ChatApprovals({ slug, prefix, onCount }: { slug: string; prefix: string; onCount?: (n: number) => void }) {
  const owner = useId();
  const { data } = useApprovals(slug);
  const claim = useChatClaims((s) => s.claim);
  const release = useChatClaims((s) => s.release);
  const shown = useRef<string | null>(null);

  const mine = useMemo(() => (prefix ? (data ?? []).filter((a) => !!a.session && a.session === prefix) : []), [data, prefix]);
  const ids = mine.map((a) => a.id).join(",");
  const first = mine[0] ?? null;

  useEffect(() => {
    claim(owner, ids ? ids.split(",") : []);
  }, [claim, owner, ids]);

  useEffect(() => () => release(owner), [release, owner]);

  useEffect(() => {
    onCount?.(mine.length);
  }, [onCount, mine.length]);

  useEffect(() => () => onCount?.(0), [onCount]);

  useEffect(() => {
    if (shown.current && !(data ?? []).some((a) => a.id === shown.current)) {
      toast("warning", "An approval closed", "It was answered elsewhere or timed out and went back to Claude's own prompt.", 4000);
    }
    shown.current = first?.id ?? null;
  }, [data, first?.id]);

  const answer: Answer = async (a, decision, always) => {
    shown.current = null;
    const ok = await decide(slug, a, decision, always);
    if (!ok) shown.current = a.id;
  };

  if (!first) return null;
  return <ApprovalCard key={first.id} a={first} more={mine.length - 1} onAnswer={answer} />;
}
