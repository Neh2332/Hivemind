import { api, ws } from "@/lib/api";
import type { ChatItem } from "./types";

export type SendMode = "start" | "queue" | "steer";

export interface SendBody {
  text: string;
  mode: SendMode;
  attachments?: string[];
}

export type PermissionMode = "default" | "acceptEdits" | "plan" | "auto" | "bypassPermissions";

export interface UnqueueBody {
  id: string;
  send?: boolean;
  steer?: boolean;
}

export interface StoredAttachment {
  name: string;
  path: string;
  size: number;
  image: boolean;
}

export interface RespondBody {
  request_id: string;
  decision?: "allow" | "deny";
  answers?: Record<string, string>;
  message?: string;
}

const route = (slug: string, name: string) => `${ws(slug)}/chat/${name}`;

export const chatSocketPath = (slug: string) => `/api/chat/${encodeURIComponent(slug)}`;

export const chatApi = {
  send: (slug: string, body: SendBody) => api().post<unknown>(route(slug, "send"), body),
  interrupt: (slug: string, force = false) => api().post<unknown>(route(slug, "interrupt"), force ? { force: true } : {}),
  setModel: (slug: string, model: string) => api().post<unknown>(route(slug, "model"), { model }),
  setMode: (slug: string, mode: PermissionMode) => api().post<unknown>(route(slug, "permission-mode"), { mode }),
  unqueue: (slug: string, body: UnqueueBody) => api().post<unknown>(route(slug, "unqueue"), body),
  attach: (slug: string, name: string, file: Blob) => api().upload<StoredAttachment>(`${route(slug, "attachments")}?name=${encodeURIComponent(name)}`, file),
  newChat: (slug: string) => api().post<unknown>(route(slug, "new")),
  restart: (slug: string) => api().post<unknown>(route(slug, "restart")),
  resume: (slug: string, sessionId: string) => api().post<unknown>(route(slug, "resume"), { session_id: sessionId }),
  rename: (slug: string, title: string) => api().post<unknown>(route(slug, "rename"), { title }),
  retry: (slug: string) => api().post<unknown>(route(slug, "retry")),
  earlier: (slug: string, before: string, limit: number) => api().post<{ items: ChatItem[] }>(route(slug, "earlier"), { before, limit }),
  respond: (slug: string, body: RespondBody) => api().post<unknown>(route(slug, "respond"), body),
  billingDismiss: (slug: string) => api().post<unknown>(route(slug, "billing-dismiss")),
};
