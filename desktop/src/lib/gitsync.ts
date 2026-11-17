import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "./api";
import { confirm } from "./dialogs";
import { timeAgo } from "./format";
import { GIT_KEYS, keysFor, queryClient } from "./queries";
import { type CommitInfo, gitBase } from "./scm";
import { errorText, toast } from "./toast";
import type { ActionResult } from "./types";

export interface SyncState {
  available: boolean;
  is_repo: boolean;
  branch: string;
  detached: boolean;
  head: string;
  no_commits: boolean;
  upstream: string;
  upstream_gone: boolean;
  upstream_branch: string;
  remote: string;
  remotes: string[];
  push_remote: string;
  push_ref: string;
  push_blocked: string;
  ahead: number;
  behind: number;
  outgoing: CommitInfo[];
  incoming: CommitInfo[];
  fetched: string;
  error: string;
}

export type SyncKind = "none" | "unborn" | "detached" | "no-remote" | "unpublished" | "gone" | "diverged" | "ahead" | "behind" | "clean";

export type SyncAction = "push" | "publish" | "pull" | "add-remote" | "branch";

export interface SyncWords {
  symbol: string;
  word: string;
  detail: string;
}

export function syncKind(s: SyncState): SyncKind {
  if (!s.available || !s.is_repo) return "none";
  if (s.no_commits) return "unborn";
  if (s.detached) return "detached";
  if (!s.remotes.length) return "no-remote";
  if (s.upstream_gone) return "gone";
  if (!s.upstream) return "unpublished";
  if (s.ahead > 0 && s.behind > 0) return "diverged";
  if (s.ahead > 0) return "ahead";
  if (s.behind > 0) return "behind";
  return "clean";
}

const commits = (n: number) => `${n} ${n === 1 ? "commit" : "commits"}`;

export function syncWords(s: SyncState, _now: number = Date.now()): SyncWords {
  const ago = s.fetched ? `as of the last fetch, ${timeAgo(s.fetched)}` : "never fetched";
  const a = s.ahead;
  const b = s.behind;
  switch (syncKind(s)) {
    case "clean":
      return { symbol: "✓", word: "Up to date", detail: `Up to date with ${s.upstream} (${ago}).` };
    case "ahead":
      return {
        symbol: "↑",
        word: `${a} to push`,
        detail: `${commits(a)} on ${s.branch} aren't on ${s.upstream} yet.${s.push_blocked ? ` ${s.push_blocked}` : ""}`,
      };
    case "behind":
      return { symbol: "↓", word: `${b} to pull`, detail: `${s.upstream} has ${b} new ${b === 1 ? "commit" : "commits"} (${ago}).` };
    case "diverged":
      return { symbol: "↕", word: `${a} to push, ${b} to pull`, detail: `${s.branch} and ${s.upstream} have both changed. Pull first, then push.` };
    case "unpublished":
      return {
        symbol: "○",
        word: "Not published",
        detail: `${s.branch} isn't on ${s.remote} yet.${a > 0 ? ` Publishing sends ${commits(a)}.` : ""}`,
      };
    case "gone":
      return { symbol: "○", word: "Upstream deleted", detail: `${s.upstream} was deleted on the remote. Publish to create it again.` };
    case "no-remote":
      return { symbol: "!", word: "No remote", detail: "This repository has no remote, so commits stay on this computer." };
    case "detached":
      return { symbol: "!", word: "Detached HEAD", detail: "You're not on a branch. Commits made here belong to no branch. Create a branch to keep them." };
    case "unborn":
      return { symbol: "○", word: "No commits yet", detail: `Make the first commit on ${s.branch}.` };
    default:
      return { symbol: "", word: "", detail: "" };
  }
}

export function primarySync(s: SyncState): { action: SyncAction; label: string } | null {
  switch (syncKind(s)) {
    case "ahead":
      return s.push_blocked ? null : { action: "push", label: `Push ${commits(s.ahead)}` };
    case "unpublished":
    case "gone":
      return { action: "publish", label: "Publish branch" };
    case "behind":
    case "diverged":
      return { action: "pull", label: `Pull ${commits(s.behind)}` };
    case "no-remote":
      return { action: "add-remote", label: "Add a remote" };
    case "detached":
      return { action: "branch", label: "Create branch here" };
    default:
      return null;
  }
}

export function trackWords(track: string, upstream: string, remote: boolean): string {
  if (/\bgone\b/.test(track)) return "○ Upstream deleted";
  const ahead = Number(/ahead (\d+)/.exec(track)?.[1] ?? 0);
  const behind = Number(/behind (\d+)/.exec(track)?.[1] ?? 0);
  if (ahead && behind) return `↑ ${ahead} to push · ↓ ${behind} to pull`;
  if (ahead) return `↑ ${ahead} to push`;
  if (behind) return `↓ ${behind} to pull`;
  if (!upstream) return remote ? "" : "○ Not published";
  return "✓ Up to date";
}

export const useGitSync = (slug: string, branch = "", interval = 4000) =>
  useQuery({
    queryKey: ["git-sync", slug, branch],
    queryFn: () => api().get<SyncState>(syncPath(slug, branch)),
    enabled: !!slug,
    refetchInterval: interval,
  });

const syncPath = (slug: string, branch: string) => `${gitBase(slug)}/sync${branch ? `?branch=${encodeURIComponent(branch)}` : ""}`;

export type ScmOp = "push" | "pull" | "fetch" | "commit";

export const useScmBusy = create<{ op: ScmOp | null }>(() => ({ op: null }));

type Outcome = { ok: true; res: ActionResult | null } | { ok: false; error: unknown };

async function call(slug: string, op: ScmOp, path: string, body: unknown = {}): Promise<Outcome | null> {
  if (useScmBusy.getState().op) return null;
  useScmBusy.setState({ op });
  try {
    return { ok: true, res: await api().post<ActionResult | null>(`${gitBase(slug)}${path}`, body) };
  } catch (error) {
    return { ok: false, error };
  } finally {
    useScmBusy.setState({ op: null });
    for (const queryKey of [...keysFor(slug, ...GIT_KEYS), ["gh-pull", slug]]) void queryClient.invalidateQueries({ queryKey });
  }
}

const LABEL = { push: "Push", pull: "Pull", fetch: "Fetch" } as const;

function shownBranch(slug: string): string {
  const s = queryClient.getQueryData<SyncState>(["git-sync", slug, ""]);
  return s && !s.detached ? s.branch : "";
}

async function remoteOp(slug: string, op: keyof typeof LABEL, offerPull: boolean): Promise<boolean> {
  const branch = shownBranch(slug);
  const out = await call(slug, op, `/remote/${op}`, op !== "fetch" && branch ? { branch } : {});
  if (!out) return false;
  if (out.ok) {
    if (out.res?.message) toast("success", out.res.message);
    return true;
  }
  const text = errorText(out.error);
  if (op === "push" && offerPull && text.startsWith("Push rejected:")) {
    const yes = await confirm({ title: "Pull first?", body: text.split("\n")[0], confirmLabel: "Pull and push" });
    if (!yes) return false;
    if (!(await pullNow(slug))) return false;
    return remoteOp(slug, "push", false);
  }
  toast("error", `${LABEL[op]} failed`, text);
  return false;
}

export const pushNow = (slug: string, offerPull = true) => remoteOp(slug, "push", offerPull);
export const pullNow = (slug: string) => remoteOp(slug, "pull", false);
export const fetchNow = (slug: string) => remoteOp(slug, "fetch", false);

export interface CommitInput {
  message: string;
  all: boolean;
  amend: boolean;
}

export async function commitNow(slug: string, input: CommitInput, andPush: boolean): Promise<boolean> {
  const out = await call(slug, "commit", "/commit", input);
  if (!out) return false;
  if (!out.ok) {
    toast("error", "Commit failed", errorText(out.error));
    return false;
  }
  if (andPush && (await pushNow(slug, !input.amend))) return true;
  const s = await queryClient
    .fetchQuery({ queryKey: ["git-sync", slug, ""], queryFn: () => api().get<SyncState>(syncPath(slug, "")), staleTime: 0 })
    .catch(() => null);
  commitToast(slug, s, input.amend);
  return true;
}

function commitToast(slug: string, s: SyncState | null, amend: boolean): void {
  const verb = amend ? "Amended the last commit" : "Committed";
  if (!s) return toast("success", amend ? "Amended the last commit." : "Committed.");
  const kind = syncKind(s);
  if (kind === "detached") return toast("success", "Committed on a detached HEAD.", "Create a branch to keep this commit.");
  if (kind === "no-remote") return toast("success", `${verb} on ${s.branch}.`, "This repository has no remote, so the commit stays on this computer.");
  if (kind === "clean" || kind === "behind" || kind === "none" || kind === "unborn") return toast("success", `${verb} on ${s.branch}.`);
  const title = `${verb} on ${s.branch}. Not pushed yet.`;
  if (s.push_blocked) return toast("success", title, s.push_blocked);
  if (!s.push_remote || !s.push_ref) return toast("success", title);
  toast("success", title, `Push sends it to ${s.push_remote}/${s.push_ref}.`, undefined, { label: "Push", run: () => void pushNow(slug, !amend) });
}
