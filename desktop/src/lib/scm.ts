import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { useApp } from "@/store";
import { api, ws } from "./api";
import { GH_KEYS, GIT_KEYS, keysFor } from "./queries";
import { run } from "./toast";

export interface Branch {
  name: string;
  remote: boolean;
  current: boolean;
  upstream: string;
  track: string;
  date: string;
  subject: string;
}

export interface Refs {
  current: string;
  detached: boolean;
  head: string;
  branches: Branch[];
  tags: string[];
  remotes: { name: string; url: string }[];
  stashes: { ref: string; subject: string }[];
  operation: string;
}

export interface CommitInfo {
  sha: string;
  short: string;
  author: string;
  email: string;
  date: string;
  relative: string;
  refs: string;
  subject: string;
  body: string;
  parents: string[];
}

export interface CommitDetail extends CommitInfo {
  files: { path: string; added: number; removed: number; binary: boolean }[];
}

export interface Compare {
  error: string;
  ahead: number;
  behind: number;
  files: { path: string; added: number; removed: number; binary: boolean }[];
  commits: CommitInfo[];
}

export interface GhAccount {
  available: boolean;
  logged_in: boolean;
  user: string;
  detail: string;
}

export interface Pull {
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  author: string;
  head: string;
  base: string;
  created: string;
  updated: string;
  url: string;
  review_decision: string;
  additions: number;
  deletions: number;
  changed_files: number;
  labels: string[];
  checks: { passed: number; failed: number; pending: number; total: number };
  cross_repo: boolean;
  head_owner: string;
}

export interface PullDetail extends Pull {
  body: string;
  mergeable: string;
  merge_state: string;
  merged_at: string;
  merged_by: string;
  comments: { author: string; body: string; created: string }[];
  reviews: { author: string; body: string; state: string; created: string }[];
  commits: { sha: string; subject: string; author: string; date: string }[];
  files: { path: string; added: number; removed: number }[];
  review_requests: string[];
  assignees: string[];
  head_sha: string;
}

export interface PrFile {
  path: string;
  added: number;
  removed: number;
  binary: boolean;
  shown: boolean;
}

export interface PrCheck {
  name: string;
  workflow: string;
  state: string;
  bucket: "pass" | "fail" | "pending" | "skipping" | "cancel" | string;
  link: string;
  description: string;
}

export interface RepoMeta {
  labels: { name: string; color: string; description: string }[];
  assignable: string[];
  merge_methods: ("merge" | "squash" | "rebase")[];
  default_method: string;
  delete_branch_on_merge: boolean;
  error: string;
}

export interface PrWord {
  symbol: string;
  word: string;
  tone: "" | "accent" | "info" | "warning" | "success" | "danger";
}

export const gitBase = (slug: string) => `${ws(slug)}/git`;
export const ghBase = (slug: string) => `${ws(slug)}/github`;
const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

export const useRefs = (slug: string) =>
  useQuery({ queryKey: ["git-refs", slug], queryFn: () => api().get<Refs>(`${gitBase(slug)}/refs`), refetchInterval: 6000 });

export const useHistory = (slug: string, ref: string) =>
  useQuery({ queryKey: ["git-history", slug, ref], queryFn: () => api().get<CommitInfo[]>(`${gitBase(slug)}/history?${q({ ref, limit: "400" })}`) });

export const useCommit = (slug: string, sha: string | null) =>
  useQuery({ queryKey: ["git-commit-detail", slug, sha], queryFn: () => api().get<CommitDetail>(`${gitBase(slug)}/commits/${sha}`), enabled: !!sha });

export const loadCommitDiff = (slug: string, sha: string, path: string) =>
  api().get<{ diff: string }>(`${gitBase(slug)}/commits/${sha}/diff?${q({ path })}`).then((r) => r.diff);

export const useCompare = (slug: string, base: string, head: string) =>
  useQuery({
    queryKey: ["git-compare", slug, base, head],
    queryFn: () => api().get<Compare>(`${gitBase(slug)}/compare?${q({ base, head })}`),
    enabled: !!base && !!head && base !== head,
  });

export const loadCompareDiff = (slug: string, base: string, head: string, path: string) =>
  api().get<{ diff: string }>(`${gitBase(slug)}/compare/diff?${q({ base, head, path })}`).then((r) => r.diff);

export const useAccount = () =>
  useQuery({ queryKey: ["gh-account"], queryFn: () => api().get<GhAccount>("/api/github/account"), staleTime: 60_000 });

export const useRepo = (slug: string) =>
  useQuery({
    queryKey: ["gh-repo", slug],
    queryFn: () => api().get<{ repo: { name: string; url: string; default_branch: string; visibility: string; description: string; permission: string } | null; error: string }>(`${ghBase(slug)}/repo`),
    staleTime: 120_000,
  });

export const usePulls = (slug: string, state: string, enabled = true, head = "") =>
  useQuery({
    queryKey: ["gh-pulls", slug, state, head],
    queryFn: () => api().get<{ pulls: Pull[]; error: string }>(`${ghBase(slug)}/pulls?${q(head ? { state, head } : { state })}`),
    enabled,
    refetchInterval: head ? false : 60_000,
  });

export const usePull = (slug: string, n: number | null) =>
  useQuery({ queryKey: ["gh-pull", slug, n], queryFn: () => api().get<PullDetail>(`${ghBase(slug)}/pulls/${n}`), enabled: n !== null });

export const usePullDiff = (slug: string, n: number | null, enabled = true) =>
  useQuery({
    queryKey: ["gh-pull-diff", slug, n],
    queryFn: () => api().get<{ diff: string; files: PrFile[]; total: number }>(`${ghBase(slug)}/pulls/${n}/diff`),
    enabled: enabled && n !== null,
    retry: false,
  });

export const usePullChecks = (slug: string, n: number | null, enabled = true) =>
  useQuery({
    queryKey: ["gh-pull-checks", slug, n],
    queryFn: () => api().get<{ checks: PrCheck[]; error: string }>(`${ghBase(slug)}/pulls/${n}/checks`),
    enabled: enabled && n !== null,
    retry: false,
  });

export const useRepoMeta = (slug: string, enabled = true) =>
  useQuery({
    queryKey: ["gh-repo-meta", slug],
    queryFn: () => api().get<RepoMeta>(`${ghBase(slug)}/repo/meta`),
    enabled,
    staleTime: 5 * 60_000,
  });

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function prWords(p: Pull, _me?: string): PrWord[] {
  const words: PrWord[] = [];
  if (p.state === "merged") words.push({ symbol: "✓", word: "Merged", tone: "accent" });
  else if (p.state === "closed") words.push({ symbol: "✗", word: "Closed", tone: "danger" });
  else if (p.draft) words.push({ symbol: "◌", word: "Draft", tone: "" });
  else words.push({ symbol: "●", word: "Open", tone: "success" });
  if (p.review_decision === "approved") words.push({ symbol: "✓", word: "Approved", tone: "success" });
  else if (p.review_decision === "changes_requested") words.push({ symbol: "✗", word: "Changes requested", tone: "danger" });
  else if (p.review_decision === "review_required") words.push({ symbol: "•", word: "Review required", tone: "warning" });
  if (p.checks.total > 0) {
    if (p.checks.failed > 0) words.push({ symbol: "✗", word: `${plural(p.checks.failed, "check")} failing`, tone: "danger" });
    else if (p.checks.pending > 0) words.push({ symbol: "○", word: "Checks running", tone: "warning" });
    else words.push({ symbol: "✓", word: "Checks passing", tone: "success" });
  }
  return words;
}

export type PrPrimary = "reopen" | "ready" | "review" | "merge" | null;

export function prPrimary(p: Pick<Pull, "state" | "draft" | "author" | "review_decision">, me: string): PrPrimary {
  if (p.state === "closed") return "reopen";
  if (p.state === "merged") return null;
  if (p.draft) return me === p.author ? "ready" : "review";
  if (p.review_decision === "review_required" && me !== p.author) return "review";
  return "merge";
}

export type GitHubTab = "pulls" | "actions";

interface ScmNav {
  pr: number | null;
  tab: GitHubTab;
  openPr: (n: number) => void;
  setTab: (tab: GitHubTab) => void;
  clear: () => void;
}

export const useScmNav = create<ScmNav>((set) => ({
  pr: null,
  tab: "pulls",
  openPr: (pr) => {
    set({ pr, tab: "pulls" });
    useApp.getState().setView("github");
  },
  setTab: (tab) => set({ tab }),
  clear: () => set({ pr: null }),
}));

const GIT_FAILED: Record<string, string> = {
  "/stage": "Couldn't stage the file",
  "/stage-all": "Couldn't stage the changes",
  "/unstage": "Couldn't unstage the file",
  "/unstage-all": "Couldn't unstage the changes",
  "/discard": "Couldn't discard the changes",
  "/stash": "Couldn't stash the changes",
  "/stash/action": "Couldn't change the stash",
  "/undo-commit": "Couldn't undo the commit",
  "/checkout": "Couldn't switch branches",
  "/checkout-commit": "Couldn't check out the commit",
  "/branch": "Couldn't create the branch",
  "/branch/rename": "Couldn't rename the branch",
  "/branch/delete": "Couldn't delete the branch",
  "/merge": "Couldn't merge the branch",
  "/rebase": "Couldn't rebase the branch",
  "/publish": "Couldn't publish the branch",
  "/tags": "Couldn't create the tag",
  "/push-tags": "Couldn't push the tags",
  "/remotes": "Couldn't add the remote",
  "/cherry-pick": "Couldn't cherry-pick the commit",
  "/revert": "Couldn't revert the commit",
  "/reset": "Couldn't reset the branch",
  "/operation/continue": "Couldn't continue",
  "/operation/abort": "Couldn't abort",
};

export const gitFailed = (path: string) => GIT_FAILED[path] ?? "Git couldn't finish that";

export function gitAct(slug: string, path: string, body: unknown = {}, success?: string) {
  return run(() => api().post(`${gitBase(slug)}${path}`, body), { ...(success ? { success } : {}), failed: gitFailed(path), invalidate: keysFor(slug, ...GIT_KEYS) });
}

export function ghAct(slug: string, path: string, body: unknown = {}, success?: string) {
  return run(() => api().post(`${ghBase(slug)}${path}`, body), { ...(success ? { success } : {}), failed: "Couldn't update the pull request", invalidate: keysFor(slug, ...new Set([...GH_KEYS, ...GIT_KEYS])) });
}
