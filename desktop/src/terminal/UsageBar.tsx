import { useEffect, useState } from "react";
import { Meter } from "@/components/Meter";
import { useStatusline } from "@/lib/queries";
import type { ClaudeUsage, UsageWindow } from "@/lib/types";
import "./UsageBar.css";

const HINT = "Usage shows here after Claude's first reply";
const HINT_TITLE =
  "Hivemind reads the model, context, session cost and plan limits from the chat's Claude Code messages, so they update after each reply.";

export function resetsIn(resetsAtSec: number, nowMs: number): string | null {
  const diff = resetsAtSec * 1000 - nowMs;
  if (diff <= 0) return null;
  const mins = Math.ceil(diff / 60000);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h}h ${mins % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export function ageText(receivedAtSec: number, nowMs: number): { text: string; stale: boolean } {
  const s = nowMs / 1000 - receivedAtSec;
  const text =
    s < 60
      ? "updated just now"
      : s < 3600
        ? `updated ${Math.floor(s / 60)}m ago`
        : s < 86400
          ? `updated ${Math.floor(s / 3600)}h ago`
          : `updated ${Math.floor(s / 86400)}d ago`;
  const stale = s >= 1800;
  return { text: stale ? `${text} (old)` : text, stale };
}

export function level(pct: number): "ok" | "high" | "full" {
  return pct >= 100 ? "full" : pct >= 80 ? "high" : "ok";
}

const LEVEL = {
  ok: { tone: undefined, word: "", spoken: "" },
  high: { tone: "warn", word: " ! high", spoken: ", high" },
  full: { tone: "fail", word: " ! limit reached", spoken: ", limit reached" },
} as const;

const dur = (ms: number) => {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  return h ? `${h}h ${Math.floor(s / 60) % 60}m` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

const num = (n: number) => n.toLocaleString("en-US");

function UsageMeter({ label, limit, pct, left }: { label: string; limit: string; pct: number; left?: string }) {
  const lv = LEVEL[level(pct)];
  const shown = `${Math.round(pct)}%`;
  const resets = left ? ` · resets in ${left}` : "";
  const spoken = left ? `, resets in ${left}` : "";
  return (
    <Meter
      label={label}
      value={pct}
      max={100}
      tone={lv.tone}
      text={`${shown}${resets}${lv.word}`}
      valueText={`${shown} of the ${limit}${spoken}${lv.spoken}`}
    />
  );
}

function windowMeter(label: string, limit: string, w: UsageWindow | undefined, nowMs: number) {
  if (w?.used_percentage === undefined) return null;
  let left: string | undefined;
  if (w.resets_at !== undefined) {
    const l = resetsIn(w.resets_at, nowMs);
    if (l === null) return null;
    left = l;
  }
  return <UsageMeter label={label} limit={limit} pct={w.used_percentage} left={left} />;
}

export function detailLines(u: ClaudeUsage): string[] {
  const lines: (string | null)[] = [];
  const name = u.model?.display_name ?? u.model?.id;
  if (name) {
    const id = u.model?.display_name && u.model?.id ? ` (${u.model.id})` : "";
    lines.push(`Model: ${name}${id}${u.effort?.level ? `, effort ${u.effort.level}` : ""}`);
  }
  const c = u.cost;
  const run = [
    c?.total_duration_ms !== undefined ? `Running ${dur(c.total_duration_ms)}` : null,
    c?.total_api_duration_ms !== undefined ? `${dur(c.total_api_duration_ms)} waiting on the API` : null,
    c?.total_lines_added !== undefined && c.total_lines_removed !== undefined ? `+${num(c.total_lines_added)} / -${num(c.total_lines_removed)} lines` : null,
  ].filter(Boolean);
  if (run.length) lines.push(`Session: ${run.join(", ")}`);
  if (u.version) lines.push(`Claude Code ${u.version}`);
  return lines.filter((l): l is string => !!l);
}

export function UsageHint() {
  return (
    <p className="usage-hint" title={HINT_TITLE}>
      {HINT}
    </p>
  );
}

export function UsageDetails({ slug, term }: { slug: string; term: string }) {
  const { data, isPending } = useStatusline(slug, term);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => setNow(Date.now()), [data]);

  if (isPending) return null;
  const u = data?.usage ?? null;
  if (!u) return <UsageHint />;

  const cost = u.cost?.total_cost_usd;
  const age = ageText(u.received_at, now);

  return (
    <div className="usage-details">
      {windowMeter("5h", "5-hour limit", u.rate_limits?.five_hour, now)}
      {windowMeter("Week", "weekly limit", u.rate_limits?.seven_day, now)}
      <ul className="usage-lines">
        {detailLines(u).map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      {cost !== undefined && (
        <span className="usage-item" title="Estimated by Claude Code at API list prices. A subscription is not billed per token.">
          Session ~${cost.toFixed(2)}
        </span>
      )}
      <span className={`usage-age ${age.stale ? "stale" : ""}`}>{age.text}</span>
    </div>
  );
}
