import { api, ws } from "@/lib/api";

export type SendMode = "start" | "queue" | "steer";

export interface SendBody {
  text: string;
  mode: SendMode;
  attachments?: string[];
}

const route = (slug: string, name: string) => `${ws(slug)}/chat/${name}`;

export const chatSocketPath = (slug: string) => `/api/chat/${encodeURIComponent(slug)}`;

export const chatApi = {
  send: (slug: string, body: SendBody) => api().post<unknown>(route(slug, "send"), body),
  interrupt: (slug: string, force = false) => api().post<unknown>(route(slug, "interrupt"), force ? { force: true } : {}),
  newChat: (slug: string) => api().post<unknown>(route(slug, "new")),
  retry: (slug: string) => api().post<unknown>(route(slug, "retry")),
  billingDismiss: (slug: string) => api().post<unknown>(route(slug, "billing-dismiss")),
};
