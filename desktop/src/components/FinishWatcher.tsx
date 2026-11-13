import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api, ws } from "@/lib/api";
import { playPromptFinished } from "@/lib/chime";
import type { HiveEvent } from "@/lib/types";
import { useApp } from "@/store";

export function FinishWatcher() {
  const slug = useApp((s) => s.slug);
  const on = useApp((s) => s.finishChime);
  const seen = useRef<{ slug: string | null; ts: string | null }>({ slug: null, ts: null });
  const q = useQuery({
    queryKey: ["events", slug, "stop"],
    queryFn: () => api().get<HiveEvent[]>(`${ws(slug!)}/events?limit=1&type=stop`),
    enabled: !!slug && on,
  });
  const ts = q.data ? (q.data[q.data.length - 1]?.ts ?? "") : null;

  useEffect(() => {
    if (ts === null) return;
    const prev = seen.current;
    if (prev.slug !== slug || prev.ts === null) {
      seen.current = { slug, ts };
      return;
    }
    if (ts !== prev.ts) {
      seen.current = { slug, ts };
      if (useApp.getState().finishChime) playPromptFinished();
    }
  }, [slug, ts]);

  useEffect(() => {
    if (!on) seen.current = { slug: null, ts: null };
  }, [on]);

  return null;
}
