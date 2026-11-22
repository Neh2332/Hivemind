export type TaskStatus =
  | "backlog"
  | "planning"
  | "plan_review"
  | "in_progress"
  | "in_review"
  | "needs_approval"
  | "changes_requested"
  | "done";

export interface Workspace {
  slug: string;
  name: string;
  path: string;
  color: string;
  icon: string;
  priority: string;
  paused: boolean;
  archived: boolean;
  created: string;
  ready?: boolean;
  tasks?: number;
  active?: number;
  needs_you?: number;
  warnings?: string[];
}

export interface Agent {
  id: string;
  name: string;
  status: string;
  kind: "manager" | "team" | "subagent";
  variant: string;
  task: number | null;
  activity: string;
  last_ts: number | null;
  recent: string[];
  runs_today: Record<string, number>;
  color: string;
  running: boolean;
  paused: boolean;
  worker: boolean;
  model: string;
  description: string;
  agent_type: string;
}

export interface Overview {
  workspace: Workspace;
  root: string;
  branch: string;
  manager_model: string;
  memory: string;
  approve_plans: boolean;
  use_branches: boolean;
  paused: boolean;
  stopped: boolean;
  counts: Record<TaskStatus, number>;
  needs_you: string[];
  approvals: number;
  open_security: number;
  agents: Agent[];
  team_errors: string[];
  task_errors: string[];
  context_tokens: number | null;
  session_id: string | null;
}

export interface TaskSummary {
  id: number;
  title: string;
  status: TaskStatus;
  kind: "dev" | "quick";
  assignee: string;
  branch: string;
  created: string;
  plan_review: string;
  review: string;
  verdict: string;
  plan_approved: boolean;
  needs_you: string[];
  last_status: string;
}

export interface HiveEvent {
  ts: string;
  type: string;
  agent: string;
  task: number | null;
  tool: string;
  detail: string;
  text: string;
  via: string | null;
}

export interface ChannelMessage {
  ts: string;
  sender: string;
  recipient: string;
  task: number | null;
  body: string;
  channel: string;
  signed: boolean;
  flags: string[];
}

export interface TaskDetail extends TaskSummary {
  sections: Record<string, string>;
  log: string[];
  path: string;
  markdown: string;
  plan: string | null;
  plan_path: string | null;
  events: HiveEvent[];
  messages: ChannelMessage[];
}

export interface BoardColumn {
  title: string;
  statuses: TaskStatus[];
}

export interface TaskList {
  tasks: TaskSummary[];
  columns: BoardColumn[];
  errors: string[];
}

export interface Approval {
  id: string;
  ts?: string;
  agent?: string;
  tool?: string;
  detail?: string;
  reason?: string;
  summary?: string;
  risk?: "low" | "medium" | "high" | string;
  task?: number | null;
  session?: string;
  kind?: string;
  questions?: { question: string; header?: string }[];
  plan?: string;
  planTruncated?: boolean;
  [key: string]: unknown;
}

export interface SecurityItem {
  id: string;
  index: number;
  ts?: string;
  kind?: string;
  agent?: string;
  source?: string;
  detail?: string;
  status?: string;
  task?: number | null;
}

export interface Channel {
  name: string;
  count: number;
  messages: ChannelMessage[];
}

export interface MemoryEntry {
  id: string;
  title: string;
  type: string;
  path: string;
  task: number | null;
  date: string;
  trust: string;
  snippet: string;
  body: string;
}

export interface TerminalInfo {
  id: string;
  workspace: string;
  kind: "manager" | "shell" | "command";
  title: string;
  argv: string[];
  rows: number;
  cols: number;
  created: number;
  alive: boolean;
  exit_code: number | null;
  error: string;
  remote_control: boolean;
  account?: string;
}

export interface ActionResult {
  ok: boolean;
  message: string;
}

export type StreamMessage =
  | { type: "hello"; version: string }
  | { type: "subscribed"; workspaces: string[]; refused: string[] }
  | { type: "changed"; workspace: string | null; topics: string[] }
  | { type: "pong" };

export type FileKind = "text" | "markdown" | "image" | "pdf" | "audio" | "video" | "binary";

export interface FileEntry {
  name: string;
  path: string;
  dir: boolean;
}

export interface FileInfo {
  path: string;
  name: string;
  kind: FileKind;
  size: number;
  mtime_ns: string;
  mime: string;
  text: string;
  note: string;
  editable: boolean;
  writable: boolean;
  eol: "lf" | "crlf";
  bom: boolean;
  truncated: boolean;
}

export interface FileWriteResult {
  ok: boolean;
  path: string;
  size: number;
  mtime_ns: string;
}

export type ShellStatus = "running" | "finished" | "stopped" | "unknown";

export interface Shell {
  id: string;
  tool: string;
  command: string;
  description: string;
  title: string;
  kind: string;
  label: string;
  session_id: string;
  cwd: string;
  agent: string;
  task: number | null;
  started: number;
  stopped: number | null;
  stopped_by: string | null;
  ended: number | null;
  status: ShellStatus;
  pids: number[];
  processes: { pid: number; name: string }[];
  has_output: boolean;
  size: number;
  can_stop: boolean;
}

export interface ShellOutput {
  text: string;
  offset: number;
  size: number;
  start: number;
  more: boolean;
  missing: boolean;
}

export interface WatchNote {
  id: string;
  ts: number;
  status: "queued" | "delivered" | "expired" | "dropped";
  target: string;
  rule: string;
  source: "rule" | "manager" | "watcher";
  task: number | null;
  text: string;
}

export interface WatchNotes {
  enabled: boolean;
  pending: number;
  notes: WatchNote[];
}

export type AppUpdateMode = "build" | "install" | "restart";

export interface AppUpdateRemote {
  upstream: string;
  behind: number;
  ahead: number;
  checked: number;
  error: string;
  subjects: string[];
}

export interface AppUpdate {
  phase: "idle" | "building" | "built" | "installing" | "restarting" | "done" | "failed";
  mode: AppUpdateMode | "full";
  head: string;
  installed_commit: string;
  desktop_changes: number;
  desktop_dirty: boolean;
  python_stale: boolean;
  remote: AppUpdateRemote | null;
  busy: string[];
  whats_new: string[];
  available: boolean;
  reason: string;
  running: boolean;
  started: number | null;
  finished: number | null;
  exit_code: number | null;
  log: string;
  log_path: string;
  message?: string;
}

export interface NeedsEntry {
  text: string;
  task: number | null;
  line: string;
  kind: "log" | "approval" | "plan" | "attention" | "paused" | "tool";
}

export type ToolState = "ready" | "missing" | "needs sign-in" | "off";

export interface ToolRow {
  id: string;
  label: string;
  purpose: string;
  state: ToolState;
  version: string;
  detail: string;
  installable: boolean;
  toggle: boolean;
  enabled: boolean | null;
}

export interface Toolkit {
  tools: ToolRow[];
  restart_needed: boolean;
  summary: { ready: number; missing: number };
  changes?: string[];
  warnings?: string[];
}

export interface BeadsIssue {
  id: string;
  title: string;
  status: string;
  priority: number | null;
  type: string;
  labels: string[];
  assignee: string;
  description: string;
  blocked_by: string[];
}

export interface Beads {
  available: boolean;
  initialized: boolean;
  error: string | null;
  ready: BeadsIssue[];
  issues: BeadsIssue[];
  counts: { open: number; in_progress: number; blocked: number; closed: number; total: number };
}

export type AutopilotState = "off" | "running" | "waiting" | "done" | "stopped" | "open";
export type BreakerState = "closed" | "half-open" | "open";

export interface Autopilot {
  on: boolean;
  state: AutopilotState;
  breaker: BreakerState;
  loops: number;
  max_loops: number;
  hour: string;
  sent_this_hour: number;
  max_per_hour: number;
  no_progress: number;
  same_error: number;
  last_error: string;
  missing_status: number;
  last_status: string;
  last_reason: string;
  last_stop_ts: string;
  baseline: { tree: string; closed: number };
  started: string | null;
  updated: string;
  history: { ts: string; loop: number; from: string; to: string; reason: string }[];
  terminal: boolean;
}

export type CommentState = "pending" | "posted" | "resolved";
export type ReviewEvent = "comment" | "approve" | "request_changes";

export interface ReviewComment {
  id: string;
  author: string;
  ts: string;
  target: "code" | "plan";
  path: string;
  line: number | null;
  side: "old" | "new" | "";
  line_text: string;
  body: string;
  state: CommentState;
  in_reply_to: string;
  review: string;
  resolved_by: string;
  outdated: boolean;
}

export interface TaskReview {
  id: string;
  ts: string;
  event: ReviewEvent;
  target: "code" | "plan";
  body: string;
  comments: string[];
}

export interface TaskComments {
  task: number;
  comments: ReviewComment[];
  reviews: TaskReview[];
  pending: number;
  open: number;
  resolved: number;
}

export interface UsageWindow { used_percentage?: number; resets_at?: number }
export interface ClaudeUsage {
  v: number; term: string; received_at: number; session_id?: string; version?: string;
  model?: { id?: string; display_name?: string };
  effort?: { level?: string };
  context_window?: { used_percentage?: number; context_window_size?: number; total_input_tokens?: number; total_output_tokens?: number };
  cost?: { total_cost_usd?: number; total_duration_ms?: number; total_api_duration_ms?: number; total_lines_added?: number; total_lines_removed?: number };
  exceeds_200k_tokens?: boolean;
  rate_limits?: { five_hour?: UsageWindow; seven_day?: UsageWindow };
}

export interface PlanTask {
  id: number;
  title: string;
  status: TaskStatus;
  plan_review: string;
  plan_approved: boolean;
}

export interface PlanRow {
  source: "task" | "claude";
  name: string;
  title: string;
  heading: boolean;
  path: string;
  display_path: string;
  modified: number;
  size: number;
  agent: boolean;
  task: PlanTask | null;
  task_missing: boolean;
}

export interface PlanList {
  plans: PlanRow[];
  truncated: boolean;
  claude: { folders: string[]; partial: boolean };
}

export interface PlanDetail extends PlanRow {
  markdown: string;
  truncated: boolean;
}

export interface AccountUsage { received_at: number; five_hour?: UsageWindow; seven_day?: UsageWindow }

export interface Account {
  name: string;
  dir: string;
  default: boolean;
  exists: boolean;
  email: string;
  problems: string[];
  usage: AccountUsage | null;
}

export interface RunningManager { slug: string; workspace: string; term: string; account: string; busy: boolean }

export interface AccountsSnapshot {
  active: string;
  home: string;
  env_override: boolean;
  accounts: Account[];
  running: RunningManager[];
}

export interface AccountSwitchResult {
  active: string;
  restarted: TerminalInfo[];
  failed: { workspace: string; error: string }[];
  snapshot: AccountsSnapshot;
}

export type ResumeState = "idle" | "armed" | "sent" | "skipped" | "unknown" | "failed";

export interface ResumeInfo {
  v: 1;
  state: ResumeState;
  stop_ts: string;
  session_id: string;
  term: string;
  account: string;
  window: "five_hour" | "seven_day" | "";
  resets_at: number;
  due: number;
  text: string;
  reason: string;
  sent_for: number;
  sent_at: number;
  updated: string;
  on: boolean;
  terminal: boolean;
}
