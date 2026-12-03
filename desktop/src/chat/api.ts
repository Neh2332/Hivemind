import { api, ws } from "@/lib/api";

export type SendMode = "start" | "queue" | "steer";

export interface SendBody {
  text: string;
  mode: SendMode;
  attachments?: string[];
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
  newChat: (slug: string) => api().post<unknown>(route(slug, "new")),
  retry: (slug: string) => api().post<unknown>(route(slug, "retry")),
  respond: (slug: string, body: RespondBody) => api().post<unknown>(route(slug, "respond"), body),
  billingDismiss: (slug: string) => api().post<unknown>(route(slug, "billing-dismiss")),
};
