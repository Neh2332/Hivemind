import { QueryClient, type QueryKey, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { api, ws } from "./api";
import type {
  AccountsSnapshot,
  Agent,
  AppUpdate,
  Approval,
  Channel,
  ClaudeUsage,
  HiveEvent,
  MemoryEntry,
  NeedsEntry,
  Overview,
  PlanDetail,
  PlanList,
  SecurityItem,
  Shell,
  TaskDetail,
  TaskList,
  WatchNotes,
  Workspace,
} from "./types";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: false },
  },
});

const TOPIC_KEYS: Record<string, string[]> = {
  tasks: ["tasks", "task", "overview", "needs", "task-diff", "task-diff-file", "plans", "plan"],
  events: ["events", "task", "overview", "agents", "beads", "reviews"],
  agents: ["agents", "overview"],
  team: ["team", "overview", "agents"],
  channels: ["channels", "task"],
  approvals: ["approvals", "always", "overview", "needs"],
  security: ["security", "overview", "needs"],
  control: ["overview", "agents"],
  session: ["overview"],
  workers: ["agents"],
  memory: ["memory"],
  notes: ["notes"],
  shells: ["shells"],
  watch: ["watch"],
  toolkit: ["toolkit", "gelato"],
  gelato: ["gelato", "gelato-area", "gelato-draft", "gelato-skills"],
  autopilot: ["autopilot"],
  reviews: ["reviews"],
  statusline: ["statusline"],
  resume: ["resume"],
};

export const keysFor = (slug: string, ...names: string[]): QueryKey[] => names.map((n) => [n, slug]);
export const TASK_KEYS = ["tasks", "task", "overview", "needs", "task-diff", "task-diff-file"];
export const GIT_KEYS = ["git", "git-refs", "git-history", "git-compare", "git-diff", "git-commit-detail", "stash-show", "gh-pulls", "git-sync"];
export const GH_KEYS = ["gh-pulls", "gh-pull", "gh-pull-diff", "gh-runs", "gh-jobs", "gh-log", "gh-repo", "gh-pull-checks", "gh-repo-meta"];
export const taskKeys = (slug: string): QueryKey[] => [...keysFor(slug, ...TASK_KEYS), ["workspaces"]];

export function applyChange(workspace: string | null, topics: string[]): void {
  if (topics.includes("*")) {
    queryClient.invalidateQueries();
    return;
  }
  if (workspace === null) {
    if (topics.includes("workspaces")) queryClient.invalidateQueries({ queryKey: ["workspaces"] });
    if (topics.includes("accounts")) queryClient.invalidateQueries({ queryKey: ["accounts"] });
    return;
  }
  const keys = new Set<string>();
  for (const t of topics) for (const k of TOPIC_KEYS[t] ?? []) keys.add(k);
  if (topics.includes("tasks") || topics.includes("approvals")) keys.add("workspaces");
  if (topics.includes("statusline")) queryClient.invalidateQueries({ queryKey: ["accounts"] });
  for (const k of keys) {
    queryClient.invalidateQueries({ queryKey: k === "workspaces" ? ["workspaces"] : [k, workspace] });
  }
}

export const useWorkspaces = (archived = false) =>
  useQuery({
    queryKey: ["workspaces", archived],
    queryFn: () => api().get<Workspace[]>(`/api/workspaces${archived ? "?archived=true" : ""}`),
  });

export const useWorkspaceRoot = (slug: string | null) =>
  useQuery(
    {
      queryKey: ["workspaces", false],
      queryFn: () => api().get<Workspace[]>("/api/workspaces"),
      select: (list) => (Array.isArray(list) ? list.find((w) => w.slug === slug)?.path : undefined),
    },
    queryClient,
  );

export const useOverview = (slug: string | null) =>
  useQuery({
    queryKey: ["overview", slug],
    queryFn: () => api().get<Overview>(`${ws(slug!)}/overview`),
    enabled: !!slug,
    refetchInterval: 5000,
  });

export const useManagerMeta = (slug: string | null) =>
  useQuery(
    {
      queryKey: ["overview", slug],
      queryFn: () => api().get<Overview>(`${ws(slug!)}/overview`),
      enabled: !!slug,
      select: (o) => ({ model: o.manager_model, context: o.context_tokens }),
    },
    queryClient,
  );

export const useAgents =(slug: string | null) =>
  useQuery({
    queryKey: ["agents", slug],
    queryFn: () => api().get<Agent[]>(`${ws(slug!)}/agents`),
    enabled: !!slug,
    refetchInterval: 3000,
  });

export const useTasks = (slug: string | null) =>
  useQuery({
    queryKey: ["tasks", slug],
    queryFn: () => api().get<TaskList>(`${ws(slug!)}/tasks`),
    enabled: !!slug,
  });

export const useTask = (slug: string | null, id: number | null) =>
  useQuery({
    queryKey: ["task", slug, id],
    queryFn: () => api().get<TaskDetail>(`${ws(slug!)}/tasks/${id}`),
    enabled: !!slug && id !== null,
  });

export const usePlans = (slug: string | null) =>
  useQuery({ queryKey: ["plans", slug], queryFn: () => api().get<PlanList>(`${ws(slug!)}/plans`), enabled: !!slug, refetchOnWindowFocus: true });

export const usePlan = (slug: string | null, source: string | null, name: string | null) =>
  useQuery({
    queryKey: ["plan", slug, source, name],
    queryFn: () => api().get<PlanDetail>(`${ws(slug!)}/plans/${source}/${encodeURIComponent(name!)}`),
    enabled: !!slug && !!source && !!name,
    refetchOnWindowFocus: true,
    retry: false,
  });

export const useEvents = (slug: string | null, params: { limit?: number; agent?: string; task?: number } = {}) =>
  useQuery({
    queryKey: ["events", slug, params],
    queryFn: () => {
      const q = new URLSearchParams();
      q.set("limit", String(params.limit ?? 300));
      if (params.agent) q.set("agent", params.agent);
      if (params.task !== undefined) q.set("task", String(params.task));
      return api().get<HiveEvent[]>(`${ws(slug!)}/events?${q}`);
    },
    enabled: !!slug,
  });

export const useChannels = (slug: string | null) =>
  useQuery({
    queryKey: ["channels", slug],
    queryFn: () => api().get<Channel[]>(`${ws(slug!)}/channels`),
    enabled: !!slug,
  });

export const useApprovals = (slug: string | null, active = true) =>
  useQuery({
    queryKey: ["approvals", slug],
    queryFn: () => api().get<Approval[]>(`${ws(slug!)}/approvals`),
    enabled: !!slug && active,
    refetchInterval: 4000,
  });

export const useSecurity = (slug: string | null) =>
  useQuery({
    queryKey: ["security", slug],
    queryFn: () => api().get<SecurityItem[]>(`${ws(slug!)}/security`),
    enabled: !!slug,
  });

export interface AlwaysRule {
  id: string;
  tool: string;
  detail: string;
  length: number;
}

export interface AutoApproveState {
  on: boolean;
  until: number;
}

export const AUTO_KEY: QueryKey = ["auto-approve"];

export const useAlwaysRules = (slug: string | null) =>
  useQuery({
    queryKey: ["always", slug],
    queryFn: () => api().get<{ rules: AlwaysRule[] }>(`${ws(slug!)}/approvals/always`),
    enabled: !!slug,
    staleTime: 0,
  });

export const useVersion = () =>
  useQuery(
    {
      queryKey: ["health"],
      queryFn: () => api().get<{ version: string }>("/api/health"),
      staleTime: Infinity,
      retry: false,
    },
    queryClient,
  );

export const untilText =(until: number) => new Date(until * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

export const useAutoApprove = () => {
  const q = useQuery({
    queryKey: AUTO_KEY,
    queryFn: () => api().get<AutoApproveState>("/api/approvals/auto"),
    retry: false,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    staleTime: 0,
  });
  const until = q.data?.on ? q.data.until : 0;
  const { refetch } = q;
  useEffect(() => {
    if (!until) return;
    const delay = until * 1000 - Date.now() + 1000;
    if (delay <= 0) return;
    const id = setTimeout(() => void refetch(), delay);
    return () => clearTimeout(id);
  }, [until, refetch]);
  return q;
};

export const useNeeds = (slug: string | null) =>
  useQuery({
    queryKey: ["needs", slug],
    queryFn: () => api().get<{ items: string[]; entries: NeedsEntry[]; approvals: Approval[]; security: number }>(`${ws(slug!)}/needs`),
    enabled: !!slug,
  });

export const useMemory = (slug: string | null, q: string, type?: string) =>
  useQuery({
    queryKey: ["memory", slug, q, type],
    queryFn: () => {
      const p = new URLSearchParams({ q, limit: "60" });
      if (type) p.set("type", type);
      return api().get<MemoryEntry[]>(`${ws(slug!)}/memory?${p}`);
    },
    enabled: !!slug,
  });

export const useShells = (slug: string | null) =>
  useQuery({
    queryKey: ["shells", slug],
    queryFn: () => api().get<Shell[]>(`${ws(slug!)}/shells`),
    enabled: !!slug,
    refetchInterval: 3000,
  });

export const useWatchNotes = (slug: string | null) =>
  useQuery({
    queryKey: ["watch", slug],
    queryFn: () => api().get<WatchNotes>(`${ws(slug!)}/watch/notes?limit=1`),
    enabled: !!slug,
    refetchInterval: 3000,
  });

export const useStatusline = (slug: string | null, term: string | null) =>
  useQuery(
    {
      queryKey: ["statusline", slug, term],
      queryFn: () => api().get<{ usage: ClaudeUsage | null }>(`${ws(slug!)}/statusline?term=${encodeURIComponent(term!)}`),
      enabled: !!slug && !!term,
    },
    queryClient,
  );

export const useAppUpdate = () =>
  useQuery({
    queryKey: ["app-update"],
    queryFn: () => api().get<AppUpdate>("/api/app/update"),
    refetchInterval: (q) => (q.state.data?.running ? 3000 : 60_000),
  });

export const useAccounts = () =>
  useQuery({
    queryKey: ["accounts"],
    queryFn: () => api().get<AccountsSnapshot>("/api/accounts"),
    refetchInterval: 60_000,
    staleTime: 5_000,
  });
