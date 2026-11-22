import { useEffect, useState } from "react";
import { useStatusline } from "@/lib/queries";
import { cancelResume, resumeChip, useResume } from "@/lib/resume";
import type { ClaudeUsage, UsageWindow } from "@/lib/types";

const HINT = "Usage shows here after Claude's status line runs";
const HINT_TITLE =
  "Hivemind reads Claude Code's status line. It stays empty until this folder is trusted in Claude, and it never runs when disableAllHooks is on or your organization manages the status line.";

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

const LEVEL = { ok: { cls: "", word: "" }, high: { cls: "warn", word: " ! high" }, full: { cls: "bad", word: " ! limit reached" } };

const dur = (ms: number) => {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  return h ? `${h}h ${Math.floor(s / 60) % 60}m` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

const num = (n: number) => n.toLocaleString("en-US");

function windowItem(label: string, w: UsageWindow | undefined, nowMs: number) {
  if (w?.used_percentage === undefined) return null;
  const pct = w.used_percentage;
  let text = `${label} ${Math.round(pct)}%`;
  if (w.resets_at !== undefined) {
    const left = resetsIn(w.resets_at, nowMs);
    if (left === null) return null;
    text += ` · resets in ${left}`;
  }
  const lv = LEVEL[level(pct)];
  return { text: text + lv.word, cls: lv.cls };
}

function windowLine(label: string, w: UsageWindow | undefined, nowMs: number, when: (d: Date) => string) {
  if (w?.used_percentage === undefined) return null;
  const used = `${label}: ${Math.round(w.used_percentage)}% used`;
  if (w.resets_at === undefined) return used;
  if (w.resets_at * 1000 <= nowMs) return null;
  return `${used}, ${when(new Date(w.resets_at * 1000))}`;
}

export function detailLines(u: ClaudeUsage, nowMs: number): string[] {
  const lines: (string | null)[] = [];
  const name = u.model?.display_name ?? u.model?.id;
  if (name) {
    const id = u.model?.display_name && u.model?.id ? ` (${u.model.id})` : "";
    lines.push(`Model: ${name}${id}${u.effort?.level ? `, effort ${u.effort.level}` : ""}`);
  }
  const cw = u.context_window;
  const ctx: string[] = [];
  if (cw?.total_input_tokens !== undefined && cw.context_window_size !== undefined) {
    ctx.push(`${num(cw.total_input_tokens)} of ${num(cw.context_window_size)} tokens${cw.used_percentage !== undefined ? ` (${Math.round(cw.used_percentage)}%)` : ""}`);
  } else if (cw?.used_percentage !== undefined) ctx.push(`${Math.round(cw.used_percentage)}% used`);
  if (u.exceeds_200k_tokens) ctx.push("More than 200k tokens.");
  if (ctx.length) lines.push(`Context: ${ctx.join(" ")}`);
  lines.push(
    windowLine("5-hour limit", u.rate_limits?.five_hour, nowMs, (d) => `resets at ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`),
    windowLine("Weekly limit", u.rate_limits?.seven_day, nowMs, (d) => `resets ${d.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}`),
  );
  const c = u.cost;
  const run = [
    c?.total_duration_ms !== undefined ? `Running ${dur(c.total_duration_ms)}` : null,
    c?.total_api_duration_ms !== undefined ? `${dur(c.total_api_duration_ms)} waiting on the API` : null,
    c?.total_lines_added !== undefined && c.total_lines_removed !== undefined ? `+${num(c.total_lines_added)} / -${num(c.total_lines_removed)} lines` : null,
  ].filter(Boolean);
  const cost = c?.total_cost_usd !== undefined ? `~$${c.total_cost_usd.toFixed(2)} at API list prices, estimated by Claude Code (a subscription is not billed per token).` : "";
  if (cost || run.length) lines.push(`Session: ${[cost, run.join(", ")].filter(Boolean).join(" ")}`);
  lines.push([u.version ? `Claude Code ${u.version}` : "", ageText(u.received_at, nowMs).text].filter(Boolean).join(", "));
  return lines.filter((l): l is string => !!l);
}

function ResumeChipView({ slug, now }: { slug: string; now: number }) {
  const { data } = useResume(slug);
  const chip = data ? resumeChip(data, now) : null;
  if (!data || !chip) return null;
  return (
    <div className="usage-summary" style={{ display: "flex", gap: 8, alignItems: "center" }}>
      <span className={`usage-item ${chip.cls}`} title={data.text || chip.text}>
        {chip.text}
      </span>
      {chip.cancel && (
        <button className="btn sm" onClick={() => void cancelResume(slug)}>
          {data.state === "armed" ? "Don't continue" : "Dismiss"}
        </button>
      )}
    </div>
  );
}

export function UsageBar({ slug, term }: { slug: string; term: string }) {
  const { data, isPending } = useStatusline(slug, term);
  const [now, setNow] = useState(Date.now());
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => setNow(Date.now()), [data]);

  if (isPending) return null;
  const u = data?.usage ?? null;

  if (!u) {
    return (
      <div className="usage-bar">
        <ResumeChipView slug={slug} now={now} />
        {open && <div className="usage-details">{HINT_TITLE}</div>}
        <button className="usage-summary muted" aria-expanded={open} title={HINT_TITLE} onClick={() => setOpen(!open)}>
          {HINT}
        </button>
      </div>
    );
  }

  const lines = detailLines(u, now);
  const ctxPct = u.context_window?.used_percentage;
  const ctxLv = ctxPct === undefined ? null : LEVEL[level(ctxPct)];
  const five = windowItem("5h", u.rate_limits?.five_hour, now);
  const week = windowItem("Week", u.rate_limits?.seven_day, now);
  const cost = u.cost?.total_cost_usd;
  const age = ageText(u.received_at, now);
  const name = u.model?.display_name ?? u.model?.id;

  return (
    <div className="usage-bar">
      <ResumeChipView slug={slug} now={now} />
      {open && <div className="usage-details">{lines.join("\n")}</div>}
      <button className="usage-summary" aria-expanded={open} title={lines.join("\n")} onClick={() => setOpen(!open)}>
        {name && <span className="usage-item">{name}</span>}
        {ctxPct !== undefined && ctxLv && (
          <span className={`usage-item usage-context ${ctxLv.cls}`}>
            Context {Math.round(ctxPct)}%
            <span className="usage-meter">
              <span style={{ width: `${Math.min(100, Math.max(0, ctxPct))}%` }} />
            </span>
            {ctxLv.word}
          </span>
        )}
        {five && <span className={`usage-item ${five.cls}`}>{five.text}</span>}
        {week && <span className={`usage-item ${week.cls}`}>{week.text}</span>}
        {cost !== undefined && <span className="usage-item">Session ~${cost.toFixed(2)}</span>}
        <span className={`usage-age ${age.stale ? "stale" : ""}`}>{age.text}</span>
      </button>
    </div>
  );
}
