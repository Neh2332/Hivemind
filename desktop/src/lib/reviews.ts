import { type QueryKey, useQuery } from "@tanstack/react-query";
import { api, ws } from "./api";
import { emit } from "./bus";
import { confirm } from "./dialogs";
import { taskKeys } from "./queries";
import { run, toast } from "./toast";
import type { ActionResult, ReviewComment, ReviewEvent, TaskComments, TaskSummary } from "./types";

export type Target = "code" | "plan";

export interface NewComment {
  body: string;
  target?: Target;
  path?: string;
  line?: number;
  side?: "old" | "new";
  line_text?: string;
  pending?: boolean;
  in_reply_to?: string;
}

type Notified = ActionResult & { notify?: string; detail?: string };

export const reviewKeys = (slug: string): QueryKey[] => [["reviews", slug]];

const base = (slug: string, tid: number) => `${ws(slug)}/tasks/${tid}`;

const tell = (res: Notified | undefined) => {
  if (res?.notify) emit("terminal:send", { text: res.notify, submit: true });
};

export const useComments = (slug: string | null, tid: number | null) =>
  useQuery({
    queryKey: ["reviews", slug, tid],
    queryFn: () => api().get<TaskComments>(`${base(slug!, tid!)}/comments`),
    enabled: !!slug && tid !== null,
  });

export async function postComment(slug: string, tid: number, c: NewComment): Promise<boolean> {
  const res = await run(() => api().post<Notified>(`${base(slug, tid)}/comments`, c), { quiet: true, invalidate: reviewKeys(slug) });
  tell(res);
  return res !== undefined;
}

export async function setResolved(slug: string, tid: number, cid: string, resolved: boolean): Promise<boolean> {
  const res = await run(() => api().post(`${base(slug, tid)}/comments/${cid}/resolve`, { resolved }), { quiet: true, invalidate: reviewKeys(slug) });
  return res !== undefined;
}

export async function deleteComment(slug: string, tid: number, cid: string): Promise<boolean> {
  const res = await run(() => api().del(`${base(slug, tid)}/comments/${cid}`), { quiet: true, invalidate: reviewKeys(slug) });
  return res !== undefined;
}

export async function submitReview(slug: string, tid: number, body: { event: ReviewEvent; body: string; target: Target; override: boolean }): Promise<boolean> {
  const res = await run(() => api().post<Notified>(`${base(slug, tid)}/review`, body), {
    quiet: true,
    invalidate: [...taskKeys(slug), ...reviewKeys(slug), ["git", slug]],
  });
  if (res) toast(res.detail ? "warning" : "success", res.message, res.detail);
  tell(res);
  return res !== undefined;
}

const RANK: Record<ReviewComment["state"], number> = { pending: 0, posted: 1, resolved: 2 };

export function threads(comments: ReviewComment[]): { root: ReviewComment; replies: ReviewComment[] }[] {
  const byTs = (a: ReviewComment, b: ReviewComment) => a.ts.localeCompare(b.ts);
  return comments
    .filter((c) => !c.in_reply_to)
    .sort((a, b) => RANK[a.state] - RANK[b.state] || byTs(a, b))
    .map((root) => ({ root, replies: comments.filter((c) => c.in_reply_to === root.id).sort(byTs) }));
}

export const planStage = (t: TaskSummary) => t.status === "planning" || t.status === "plan_review";

export function allowedEvents(t: TaskSummary, target: Target): ReviewEvent[] {
  const open = target === "code" ? t.status === "in_review" || t.status === "needs_approval" : planStage(t) && !t.plan_approved;
  return open ? ["comment", "approve", "request_changes"] : ["comment"];
}

export const who = (author: string) => (author === "user" ? "You" : author);

export function location(c: ReviewComment): string {
  if (c.target === "plan") return "plan";
  if (!c.path || c.line === null) return "general";
  return `${c.path}:${c.line}${c.side === "old" ? " (removed line)" : ""}`;
}

export async function confirmApprove(t: TaskSummary, branchMode: boolean, base?: string): Promise<{ ok: boolean; override: boolean }> {
  const override = t.verdict !== "PASS";
  const ok = await confirm({
    title: branchMode ? `Merge ${t.branch}${base ? ` into ${base}` : ""}?` : `Approve task #${t.id}?`,
    body: override ? "The review verdict is not PASS. You are approving it anyway." : undefined,
    confirmLabel: override ? "Approve anyway" : branchMode ? "Merge and approve" : "Approve",
    tone: override ? "warning" : "default",
  });
  return { ok, override };
}
