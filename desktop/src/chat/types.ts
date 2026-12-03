export type ChatItemKind = "user" | "assistant" | "reasoning" | "tool" | "request" | "notice" | "turn";

export type ToolStatus = "running" | "done" | "error" | "denied" | "interrupted";

export interface ChatHunk {
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  lines: string[];
}

export interface ChatToolInfo {
  name: string;
  detail?: string;
  input?: unknown;
  status: ToolStatus;
  output?: string;
  path?: string;
  created?: boolean;
  hunks?: ChatHunk[];
  test?: { framework: string; passed: number; failed: number; skipped: number; errors: number; line: string; failures: unknown[] };
  command?: string;
  progress?: string;
}

export interface ChatRequestInfo {
  kind: "approval" | "question" | "plan" | "ask";
  rid?: string;
  tool_use_id?: string;
  questions?: unknown[];
  plan?: string;
  tool?: string;
  detail?: string;
  reason?: string;
  agent?: string;
  state: "pending" | "answered" | "withdrawn";
  answer?: unknown;
}

export interface ChatQuestion {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: { label: string; description?: string }[];
}

export interface ChatItem {
  id: string;
  kind: ChatItemKind;
  ts?: string;
  turn?: string | number;
  parent?: string;
  text?: string;
  attachments?: string[];
  streaming?: boolean;
  truncated?: boolean;
  level?: "info" | "warn" | "error";
  model?: string;
  tool?: ChatToolInfo;
  request?: ChatRequestInfo;
  meta?: { duration_ms?: number; num_turns?: number; input_tokens?: number; output_tokens?: number; cost_usd?: number; terminal_reason?: string };
}

export type ChatRunState = "idle" | "starting" | "running" | "waiting" | "error";

export interface QueuedMessage {
  id: string;
  text: string;
  attachments?: string[];
}

export interface ChatState {
  state: ChatRunState;
  connected: boolean;
  model: string;
  answered_model: string | null;
  mode: string;
  session_id: string | null;
  chat_id: string | null;
  queued: QueuedMessage[];
  force_stop: boolean;
  error: string | null;
  refused: string | null;
  context: unknown;
  billing: { kind: "extra_usage" | "spend_limit"; text: string } | null;
  title: string;
  slash_commands: string[];
  restart_after_turn: boolean;
}

export const EMPTY_STATE: ChatState = {
  state: "idle",
  connected: false,
  model: "",
  answered_model: null,
  mode: "default",
  session_id: null,
  chat_id: null,
  queued: [],
  force_stop: false,
  error: null,
  refused: null,
  context: null,
  billing: null,
  title: "",
  slash_commands: [],
  restart_after_turn: false,
};

export type ChatEvent =
  | { seq: number; type: "upsert"; item: ChatItem }
  | { seq: number; type: "delta"; id: string; text: string }
  | { seq: number; type: "state"; state: Partial<ChatState> };

export interface ChatSnapshot {
  epoch: string;
  seq: number;
  items: ChatItem[] | Record<string, ChatItem>;
  order: string[];
  state: Partial<ChatState>;
}

export const STREAMED_KINDS: readonly ChatItemKind[] = ["assistant", "reasoning"];
