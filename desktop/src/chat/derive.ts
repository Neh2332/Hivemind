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
  | { type: "diff" | "test" | "request"; key: string; item: ChatItem }
  | { type: "turn"; key: string; item: ChatItem; stat: DiffStat; model: string | null };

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

export function buildRows(order: string[], items: Record<string, ChatItem>): Row[] {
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
    if (!item || item.parent) continue;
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
  return rows;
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

export function runningAgents(order: string[], items: Record<string, ChatItem>): AgentInfo[] {
  const out: AgentInfo[] = [];
  for (const id of order) {
    const it = items[id];
    if (!it || it.parent || !isAgentTool(it) || it.tool?.status !== "running") continue;
    const input = (it.tool.input ?? {}) as { subagent_type?: unknown; description?: unknown };
    const type = typeof input.subagent_type === "string" ? input.subagent_type : "";
    const desc = typeof input.description === "string" ? input.description : "";
    const name = type && desc && !desc.toLowerCase().startsWith(type.toLowerCase()) ? `${type}: ${desc}` : desc || type || "Subagent";
    const ts = it.ts ? Date.parse(it.ts) : NaN;
    out.push({ id: it.id, name, since: Number.isNaN(ts) ? null : ts });
  }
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
