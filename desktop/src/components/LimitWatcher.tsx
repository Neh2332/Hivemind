import { useEffect } from "react";
import { accountLabel, leastUsed, limitHit, switchAccount, windowPct } from "@/lib/accounts";
import { useAccounts } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { resetsIn } from "@/terminal/UsageBar";
import { useApp } from "@/store";

const shown = new Set<string>();

export function LimitWatcher() {
  const { data } = useAccounts();
  useEffect(() => {
    const current = data?.accounts.find((a) => a.name === data.active);
    if (!data || !current) return;
    const now = Date.now();
    const hit = limitHit(current, now);
    const resets = hit && current.usage?.[hit]?.resets_at;
    const other = hit && resets ? leastUsed(data, now) : null;
    if (!hit || !resets || !other) return;
    const key = `${current.name}:${hit}:${resets}`;
    if (shown.has(key)) return;
    shown.add(key);
    const u = other.usage;
    const otherLabel = accountLabel(other);
    const usage = u ? `has used 5h ${Math.round(windowPct(u.five_hour, now))}%, week ${Math.round(windowPct(u.seven_day, now))}%` : "has no usage seen yet";
    toast(
      "warning",
      `${accountLabel(current)} reached its ${hit === "five_hour" ? "5-hour" : "weekly"} limit`,
      `It resets in ${resetsIn(resets, now)}. ${otherLabel} ${usage}.`,
      0,
      { label: `Switch to ${otherLabel}`, run: () => void switchAccount(other.name, useApp.getState().slug) },
    );
  }, [data]);
  return null;
}
