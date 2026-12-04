import { type DiffLine, parseDiff } from "@/components/DiffView";
import type { Approval } from "@/lib/types";
import type { ChatHunk, ChatItem, ChatQuestion, ToolStatus } from "./types";

export interface Step {
  item: ChatItem;
  kids: Step[];
  requests: ChatItem[];
}

export interface DiffStat {
  add: number;
  del: number;
  files: number;
}

export type Row =
  | { type: "user" | "assistant" | "notice" | "reasoning"; key: string; item: ChatItem }
  | { type: "work"; key: string; steps: Step[] }
  | { type: "diff" | "test" | "request" | "brief" | "result"; key: string; item: ChatItem }
  | { type: "pr"; key: string; item: ChatItem; pr: PrInfo }
  | { type: "turn"; key: string; item: ChatItem; stat: DiffStat; model: string | null };

export interface PrInfo {
  url: string;
  number: number;
  title?: string;
  base?: string;
  head?: string;
}

export const TOOL_STATUS: Record<ToolStatus, { symbol: string; word: string; tone: "run" | "bad" | "mute" | "ok" }> = {
  running: { symbol: "●", word: "Running", tone: "run" },
  done: { symbol: "✓", word: "Done", tone: "ok" },
  error: { symbol: "✗", word: "Failed", tone: "bad" },
  denied: { symbol: "⊘", word: "Denied", tone: "bad" },
  interrupted: { symbol: "■", word: "Interrupted", tone: "mute" },
};

const SEVERITY: ToolStatus[] = ["error", "denied", "interrupted", "running", "done"];

export const worstStatus = (statuses: ToolStatus[]): ToolStatus => SEVERITY.find((s) => statuses.includes(s)) ?? "done";

export const statusOf = (item: ChatItem): ToolStatus => item.tool?.status ?? "done";

export const isAgentTool = (item: ChatItem) => item.kind === "tool" && (item.tool?.name === "Agent" || item.tool?.name === "Task");

const SYNTHETIC_LINES = 200;

export function hunksOf(item: ChatItem): ChatHunk[] {
  const tool = item.tool;
  if (!tool) return [];
  if (tool.hunks?.length) return tool.hunks;
  const input = tool.input as { content?: unknown } | undefined;
  if (tool.created && typeof input?.content === "string") {
    const lines = input.content.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    const shown = lines.slice(0, SYNTHETIC_LINES);
    return [{ old_start: 0, old_lines: 0, new_start: 1, new_lines: shown.length, lines: shown.map((l) => `+${l}`) }];
  }
  return [];
}

export const isChange = (item: ChatItem) => item.kind === "tool" && !!item.tool?.path && (!!item.tool.created || hunksOf(item).length > 0);

export const hunkRange = (h: ChatHunk) => `@@ -${h.old_start},${h.old_lines} +${h.new_start},${h.new_lines} @@`;

export const toDiffLines = (h: ChatHunk): DiffLine[] =>
  parseDiff([hunkRange(h), ...h.lines].join("\n"))
    .slice(1)
    .filter((l) => l.kind !== "ctx" || l.a !== undefined);

export function hunkStat(hunks: ChatHunk[]): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const h of hunks)
    for (const l of h.lines) {
      if (l[0] === "+") add++;
      else if (l[0] === "-") del++;
    }
  return { add, del };
}

export function diffStat(items: ChatItem[]): DiffStat {
  const paths = new Set<string>();
  let add = 0;
  let del = 0;
  for (const it of items) {
    if (!isChange(it)) continue;
    paths.add(it.tool!.path!);
    const s = hunkStat(hunksOf(it));
    add += s.add;
    del += s.del;
  }
  return { add, del, files: paths.size };
}

export const statText = (s: DiffStat) => `+${s.add} -${s.del} in ${s.files} ${s.files === 1 ? "file" : "files"}`;

export function relPath(path: string, root?: string): string {
  const p = path.replace(/\\/g, "/");
  if (!root) return p;
  const r = root.replace(/\\/g, "/").replace(/\/+$/, "");
  return p.toLowerCase().startsWith(`${r.toLowerCase()}/`) ? p.slice(r.length + 1) : p;
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

export function sameModel(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return true;
  return a === b || a.includes(b) || b.includes(a);
}

const sameStep = (a: Step, b: Step): boolean =>
  a.item === b.item && a.requests.length === b.requests.length && a.requests.every((r, i) => r === b.requests[i]) && a.kids.length === b.kids.length && a.kids.every((k, i) => sameStep(k, b.kids[i]));

export const sameSteps = (a: Step[], b: Step[]) => a.length === b.length && a.every((s, i) => sameStep(s, b[i]));

const walk = (s: Step): ChatItem[] => [s.item, ...s.kids.flatMap(walk)];

export const INLINE_REQUESTS = ["approval", "ask"];

export const inlineTarget = (it: ChatItem, items: Record<string, ChatItem>): string | null => {
  const r = it.request;
  if (it.kind !== "request" || !r?.tool_use_id || !INLINE_REQUESTS.includes(r.kind)) return null;
  return items[r.tool_use_id]?.kind === "tool" ? r.tool_use_id : null;
};

export function inSubtree(items: Record<string, ChatItem>, id: string, root: string): boolean {
  if (id === root) return true;
  const first = items[id];
  let cur: string | undefined = first?.kind === "request" && first.request?.tool_use_id ? first.request.tool_use_id : id;
  for (let hops = 0; cur && hops < 64; hops++) {
    if (cur === root) return true;
    cur = items[cur]?.parent;
  }
  return false;
}

const PR_URL = /https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/pull\/(\d+)/;

const BODY_FLAG = /(?:^|\s)(?:--body|-b)(?:\s+|=)("[^"]*"|'[^']*'|\S+)/g;

const flag = (command: string, names: string): string | undefined => {
  const m = new RegExp(`(?:^|\\s)(?:${names})(?:\\s+|=)("[^"]*"|'[^']*'|\\S+)`).exec(command);
  return m?.[1].replace(/^(["'])(.*)\1$/, "$2");
};

export function prOf(item: ChatItem): PrInfo | null {
  const tool = item.tool;
  if (item.kind !== "tool" || !tool || (tool.name !== "Bash" && tool.name !== "PowerShell") || tool.status === "error") return null;
  const full = tool.command ?? "";
  const m = full.includes("gh pr create") ? PR_URL.exec(tool.output ?? "") : null;
  if (!m) return null;
  const command = full.replace(BODY_FLAG, " ");
  const pr: PrInfo = { url: m[0], number: Number(m[1]) };
  const title = flag(command, "--title|-t");
  const base = flag(command, "--base|-B");
  const head = flag(command, "--head|-H");
  if (title) pr.title = title;
  if (base) pr.base = base;
  if (head) pr.head = head;
  return pr;
}

export function buildRows(order: string[], items: Record<string, ChatItem>, root: string | null = null): Row[] {
  const kidsOf = new Map<string, ChatItem[]>();
  const requestsOf = new Map<string, ChatItem[]>();
  for (const id of order) {
    const it = items[id];
    const target = it ? inlineTarget(it, items) : null;
    if (target) {
      const list = requestsOf.get(target);
      if (list) list.push(it);
      else requestsOf.set(target, [it]);
    }
    if (it?.parent) {
      const list = kidsOf.get(it.parent);
      if (list) list.push(it);
      else kidsOf.set(it.parent, [it]);
    }
  }
  const step = (item: ChatItem, depth = 0): Step => ({
    item,
    requests: requestsOf.get(item.id) ?? [],
    kids: depth > 4 ? [] : (kidsOf.get(item.id) ?? []).filter((k) => k.kind === "tool").map((k) => step(k, depth + 1)),
  });

  const rows: Row[] = [];
  let run: ChatItem[] = [];
  let spanTools: ChatItem[] = [];
  let spanModel: string | null = null;

  const flush = () => {
    if (!run.length) return;
    const first = run[0].id;
    if (run.some((i) => i.kind === "tool")) {
      const steps = run.map((i) => step(i));
      rows.push({ type: "work", key: `work:${first}`, steps });
      for (const s of steps) {
        const pr = prOf(s.item);
        if (pr) rows.push({ type: "pr", key: `${s.item.id}:pr`, item: s.item, pr });
      }
      for (const i of steps.flatMap(walk)) {
        if (i.kind !== "tool") continue;
        spanTools.push(i);
        if (isChange(i)) rows.push({ type: "diff", key: `diff:${i.id}`, item: i });
        if (i.tool?.test) rows.push({ type: "test", key: `test:${i.id}`, item: i });
      }
    } else {
      for (const i of run) rows.push({ type: "reasoning", key: i.id, item: i });
    }
    run = [];
  };

  for (const id of order) {
    const item = items[id];
    if (!item) continue;
    const top = item.kind === "request" ? !root || inSubtree(items, id, root) : (item.parent ?? null) === root;
    if (!top) continue;
    if (inlineTarget(item, items)) continue;
    if (item.kind === "tool" || item.kind === "reasoning") {
      run.push(item);
      continue;
    }
    flush();
    if (item.kind === "user") {
      spanTools = [];
      spanModel = null;
      rows.push({ type: "user", key: id, item });
    } else if (item.kind === "assistant") {
      if (item.model) spanModel = item.model;
      rows.push({ type: "assistant", key: id, item });
    } else if (item.kind === "notice") {
      rows.push({ type: "notice", key: id, item });
    } else if (item.kind === "request") {
      rows.push({ type: "request", key: id, item });
    } else if (item.kind === "turn") {
      rows.push({ type: "turn", key: id, item, stat: diffStat(spanTools), model: spanModel });
      spanTools = [];
      spanModel = null;
    }
  }
  flush();
  const rootItem = root ? items[root] : undefined;
  if (!root || !rootItem) return rows;
  const spoke = order.some((id) => items[id]?.kind === "assistant" && inSubtree(items, id, root));
  const tail: Row[] = rootItem.tool?.status !== "running" && !spoke ? [{ type: "result", key: `${root}:result`, item: rootItem }] : [];
  return [{ type: "brief", key: `${root}:brief`, item: rootItem }, ...rows, ...tail];
}

export interface Todo {
  content: string;
  status: "pending" | "in_progress" | "completed";
  activeForm: string;
}

export function latestTodos(order: string[], items: Record<string, ChatItem>): Todo[] {
  for (let i = order.length - 1; i >= 0; i--) {
    const it = items[order[i]];
    if (it?.kind !== "tool" || it.tool?.name !== "TodoWrite" || it.parent) continue;
    const list = (it.tool.input as { todos?: unknown } | undefined)?.todos;
    if (!Array.isArray(list)) return [];
    return list
      .filter((t): t is Record<string, unknown> => !!t && typeof t === "object" && typeof (t as Record<string, unknown>).content === "string")
      .map((t) => ({
        content: String(t.content),
        status: t.status === "completed" || t.status === "in_progress" ? t.status : "pending",
        activeForm: typeof t.activeForm === "string" && t.activeForm ? t.activeForm : String(t.content),
      }));
  }
  return [];
}

export interface AgentInfo {
  id: string;
  name: string;
  since: number | null;
}

const agentInput = (item: ChatItem) => (item.tool?.input ?? {}) as { subagent_type?: unknown; description?: unknown };

export function agentName(item: ChatItem): string {
  const input = agentInput(item);
  const type = typeof input.subagent_type === "string" ? input.subagent_type : "";
  const desc = typeof input.description === "string" ? input.description : "";
  return type && desc && !desc.toLowerCase().startsWith(type.toLowerCase()) ? `${type}: ${desc}` : desc || type || "Subagent";
}

const sinceOf = (item: ChatItem): number | null => {
  const ts = item.ts ? Date.parse(item.ts) : NaN;
  return Number.isNaN(ts) ? null : ts;
};

export function runningAgents(order: string[], items: Record<string, ChatItem>): AgentInfo[] {
  const out: AgentInfo[] = [];
  for (const id of order) {
    const it = items[id];
    if (!it || it.parent || !isAgentTool(it) || it.tool?.status !== "running") continue;
    out.push({ id: it.id, name: agentName(it), since: sinceOf(it) });
  }
  return out;
}

export const managerStatus = (state: string): "working" | "waiting" | "idle" => (state === "running" ? "working" : state === "waiting" ? "waiting" : "idle");

export function workingText(running: number): string {
  const n = 1 + running;
  return `${n} ${n === 1 ? "agent" : "agents"} working`;
}

export interface ChatAgent {
  id: string;
  name: string;
  task: string;
  status: "working" | "waiting" | "done";
  since: number | null;
}

export function chatAgents(order: string[], items: Record<string, ChatItem>, approvals: Approval[], keep: string | null = null): ChatAgent[] {
  let lastUser = -1;
  order.forEach((id, i) => {
    if (items[id]?.kind === "user") lastUser = i;
  });
  const asks = [...order.filter((id) => items[id] && isPending(items[id])), ...approvals.map((a) => a.tool_use_id).filter((id): id is string => !!id)];
  const seen = new Map<string, number>();
  const out: ChatAgent[] = [];
  order.forEach((id, i) => {
    const it = items[id];
    if (!it || !isAgentTool(it)) return;
    const status = asks.some((a) => inSubtree(items, a, id)) ? "waiting" : it.tool?.status === "running" ? "working" : "done";
    if (i <= lastUser && status === "done" && id !== keep) return;
    const desc = agentInput(it).description;
    const text = typeof desc === "string" ? desc : "";
    const base = agentName(it);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.push({ id, name: n > 1 ? `${base} ${n}` : base, task: /^[^:]+:\s*(.+)$/s.exec(text)?.[1] ?? text, status, since: sinceOf(it) });
  });
  return out;
}

export interface FileChange {
  path: string;
  edits: ChatItem[];
  stat: { add: number; del: number };
}

export function fileChanges(order: string[], items: Record<string, ChatItem>, scope: "turn" | "chat"): FileChange[] {
  let start = 0;
  if (scope === "turn") {
    for (let i = order.length - 1; i >= 0; i--) {
      if (items[order[i]]?.kind === "user") {
        start = i + 1;
        break;
      }
    }
  }
  const groups = new Map<string, ChatItem[]>();
  for (let i = order.length - 1; i >= start; i--) {
    const it = items[order[i]];
    if (!it || !isChange(it)) continue;
    const path = it.tool!.path!;
    const list = groups.get(path);
    if (list) list.push(it);
    else groups.set(path, [it]);
  }
  return [...groups].map(([path, edits]) => ({
    path,
    edits,
    stat: edits.reduce((acc, e) => {
      const s = hunkStat(hunksOf(e));
      return { add: acc.add + s.add, del: acc.del + s.del };
    }, { add: 0, del: 0 }),
  }));
}

export const isPending = (it: ChatItem) => it.kind === "request" && it.request?.state === "pending";

export const requestId = (it: ChatItem) => it.request?.rid || it.id;

export function questionsOf(list: unknown[] | undefined): ChatQuestion[] {
  const out: ChatQuestion[] = [];
  for (const raw of list ?? []) {
    if (!raw || typeof raw !== "object") continue;
    const q = raw as Record<string, unknown>;
    if (typeof q.question !== "string" || !q.question || !Array.isArray(q.options)) continue;
    const options = q.options
      .filter((o): o is Record<string, unknown> => !!o && typeof o === "object" && typeof (o as Record<string, unknown>).label === "string")
      .map((o) => ({ label: String(o.label), description: typeof o.description === "string" ? o.description : undefined }));
    out.push({ question: q.question, header: typeof q.header === "string" ? q.header : undefined, multiSelect: q.multiSelect === true, options });
  }
  return out;
}

export function waiting(steps: Step[], approvals: Approval[]): boolean {
  return steps.some((s) => s.requests.some(isPending) || approvals.some((a) => a.tool_use_id === s.item.id) || waiting(s.kids, approvals));
}
