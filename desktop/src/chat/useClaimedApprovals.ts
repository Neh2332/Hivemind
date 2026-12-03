import { useCallback, useEffect, useId, useMemo, useRef } from "react";
import { decide } from "@/components/ApprovalWatcher";
import { useApprovals } from "@/lib/queries";
import { toast } from "@/lib/toast";
import type { Approval } from "@/lib/types";
import { useChatClaims } from "./claims";

export type Decision = "approve" | "reject";

const NONE: Approval[] = [];

export interface ClaimedApprovals {
  approvals: Approval[];
  answer: (a: Approval, decision: Decision, always: boolean) => Promise<boolean>;
}

export function useClaimedApprovals(slug: string, prefix: string, visible: boolean): ClaimedApprovals {
  const owner = useId();
  const { data } = useApprovals(slug, visible && !!prefix);
  const claim = useChatClaims((s) => s.claim);
  const release = useChatClaims((s) => s.release);
  const shown = useRef(new Set<string>());
  const answered = useRef(new Set<string>());

  const approvals = useMemo(() => (visible && prefix && Array.isArray(data) ? data.filter((a) => !!a.session && a.session === prefix) : NONE), [data, visible, prefix]);
  const ids = approvals.map((a) => a.id).join(",");

  useEffect(() => {
    claim(owner, slug, ids ? ids.split(",") : []);
  }, [claim, owner, slug, ids]);

  useEffect(() => () => release(owner), [release, owner]);

  useEffect(() => {
    const now = new Set(approvals.map((a) => a.id));
    const open = new Set((Array.isArray(data) ? data : NONE).map((a) => a.id));
    let closed = false;
    for (const id of shown.current) if (!now.has(id) && !open.has(id) && !answered.current.has(id)) closed = true;
    if (closed) toast("warning", "An approval closed", "It was answered elsewhere or timed out and went back to Claude's own prompt.", 4000);
    for (const id of answered.current) if (!open.has(id)) answered.current.delete(id);
    shown.current = visible ? now : new Set();
  }, [approvals, data, visible]);

  const answer = useCallback(
    async (a: Approval, decision: Decision, always: boolean): Promise<boolean> => {
      answered.current.add(a.id);
      const ok = await decide(slug, a, decision, always);
      if (!ok) answered.current.delete(a.id);
      return ok;
    },
    [slug],
  );

  return { approvals, answer };
}
