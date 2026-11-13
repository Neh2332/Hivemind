import { useQuery } from "@tanstack/react-query";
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
  cross_repo: boolean;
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

export const usePulls = (slug: string, state: string, enabled = true) =>
  useQuery({
    queryKey: ["gh-pulls", slug, state],
    queryFn: () => api().get<{ pulls: Pull[]; error: string }>(`${ghBase(slug)}/pulls?${q({ state })}`),
    enabled,
    refetchInterval: 60_000,
  });

export const usePull = (slug: string, n: number | null) =>
  useQuery({ queryKey: ["gh-pull", slug, n], queryFn: () => api().get<PullDetail>(`${ghBase(slug)}/pulls/${n}`), enabled: n !== null });

export function gitAct(slug: string, path: string, body: unknown = {}, success?: string) {
  return run(() => api().post(`${gitBase(slug)}${path}`, body), { ...(success ? { success } : {}), invalidate: keysFor(slug, ...GIT_KEYS) });
}

export function ghAct(slug: string, path: string, body: unknown = {}, success?: string) {
  return run(() => api().post(`${ghBase(slug)}${path}`, body), { ...(success ? { success } : {}), invalidate: [...keysFor(slug, ...GH_KEYS), ["git", slug]] });
}
