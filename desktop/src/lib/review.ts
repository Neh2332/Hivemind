import { useMemo } from "react";
import { create } from "zustand";
import { requestMainFocus } from "@/lib/focus";
import { guarded } from "@/lib/leaveGuard";
import { useApprovals, useNeeds, useTasks } from "@/lib/queries";
import type { Approval, NeedsEntry, TaskSummary } from "@/lib/types";
import { useApp } from "@/store";

export type ReviewItem =
  | { kind: "approval"; key: string; a: Approval }
  | { kind: "plan"; key: string; t: TaskSummary }
  | { kind: "code"; key: string; t: TaskSummary }
  | { kind: "needs"; key: string; text: string; task: number | null; line: string; source: NeedsEntry["kind"] };

export function reviewItems(approvals: Approval[] | undefined, tasks: TaskSummary[] | undefined, needs: NeedsEntry[] | undefined): ReviewItem[] {
  const out: ReviewItem[] = [];
  for (const a of approvals ?? []) out.push({ kind: "approval", key: `a-${a.id}`, a });
  for (const t of tasks ?? []) {
    const planWaiting = (t.status === "plan_review" || (t.status === "planning" && t.plan_review === "PASS")) && !t.plan_approved;
    if (planWaiting) out.push({ kind: "plan", key: `p-${t.id}`, t });
    if (t.status === "in_review" || t.status === "needs_approval") out.push({ kind: "code", key: `c-${t.id}`, t });
  }
  for (const n of needs ?? []) {
    if (n.kind === "tool") continue;
    out.push({ kind: "needs", key: `n-${n.kind}-${n.line || n.text}`, text: n.text, task: n.task, line: n.line, source: n.kind });
  }
  return out;
}

export function useReviewItems(slug: string | null): ReviewItem[] {
  const { data: approvals } = useApprovals(slug);
  const { data: tasks } = useTasks(slug);
  const { data: needs } = useNeeds(slug);
  return useMemo(() => reviewItems(approvals, tasks?.tasks, needs?.entries), [approvals, tasks, needs]);
}

interface ReviewNav {
  key: string | null;
  open: (key: string) => void;
  clear: () => void;
}

export const useReviewNav = create<ReviewNav>((set) => ({
  key: null,
  open: (key) => {
    if (useApp.getState().view === "review") {
      set({ key });
      return;
    }
    guarded(() => {
      requestMainFocus();
      set({ key });
      useApp.setState({ view: "review" });
    });
  },
  clear: () => set({ key: null }),
}));
