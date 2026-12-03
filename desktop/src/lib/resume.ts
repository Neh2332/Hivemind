import { useQuery } from "@tanstack/react-query";
import { api, ws } from "./api";
import { keysFor, queryClient } from "./queries";
import { run } from "./toast";
import type { ResumeInfo } from "./types";

const FADE_MS = 15 * 60_000;

export const useResume = (slug: string | null) =>
  useQuery(
    {
      queryKey: ["resume", slug],
      queryFn: () => api().get<ResumeInfo>(`${ws(slug!)}/resume`),
      enabled: !!slug,
    },
    queryClient,
  );

export const useResumeSetting = () =>
  useQuery(
    {
      queryKey: ["resume-settings"],
      queryFn: () => api().get<{ on: boolean }>("/api/resume/settings"),
    },
    queryClient,
  );

export const setResumeOn = (on: boolean) =>
  run(() => api().post("/api/resume/settings", { on }), { invalidate: [["resume-settings"], ["resume"]] });

export const cancelResume = (slug: string) =>
  run(() => api().post(`${ws(slug)}/resume/cancel`), { success: "Hivemind won't continue this chat", invalidate: keysFor(slug, "resume") });

export interface ResumeChip {
  text: string;
  cls: "" | "warn" | "bad";
  cancel: boolean;
}

export function clock(ms: number, nowMs: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date(nowMs).toDateString() ? time : `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

export function resumeChip(r: ResumeInfo, nowMs: number): ResumeChip | null {
  if (!r.on) return null;
  switch (r.state) {
    case "armed":
      return r.due * 1000 > nowMs
        ? { text: `↻ Continues at ${clock(r.due * 1000, nowMs)}`, cls: "", cancel: true }
        : { text: `↻ Continuing · ${r.reason || "any moment"}`, cls: "", cancel: true };
    case "unknown":
      return { text: `! ${r.reason}`, cls: "warn", cancel: true };
    case "failed":
      return { text: `! ${r.reason}`, cls: "bad", cancel: true };
    case "sent":
      return nowMs - r.sent_at * 1000 < FADE_MS ? { text: `✓ Sent continue at ${clock(r.sent_at * 1000, nowMs)}`, cls: "", cancel: false } : null;
    case "skipped": {
      const at = Date.parse(r.updated);
      return Number.isFinite(at) && nowMs - at < FADE_MS ? { text: `· ${r.reason}`, cls: "", cancel: false } : null;
    }
    default:
      return null;
  }
}
