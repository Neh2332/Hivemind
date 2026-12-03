import { api } from "./api";
import { emit } from "./bus";
import { confirm, prompt } from "./dialogs";
import { queryClient } from "./queries";
import { run, toast } from "./toast";
import type { Account, AccountsSnapshot, AccountSwitchResult, AccountUsage, TerminalInfo, UsageWindow } from "./types";
import { ageText, level } from "@/terminal/UsageBar";

const NAME_RE = /^[a-z][a-z0-9-]{0,23}$/;
const NAME_RULE = "Lowercase letters, digits and dashes; start with a letter; at most 24 characters.";
const NOT_LOGGED_IN = "Not logged in yet.";

export const accountLabel = (a: Account) => a.email || a.name;

export function windowPct(w: UsageWindow | undefined, nowMs: number): number {
  if (w?.used_percentage === undefined) return 0;
  if (w.resets_at !== undefined && w.resets_at * 1000 <= nowMs) return 0;
  return w.used_percentage;
}

export function limitHit(a: Account, nowMs: number): "five_hour" | "seven_day" | null {
  for (const k of ["five_hour", "seven_day"] as const) {
    const w = a.usage?.[k];
    if (w?.resets_at !== undefined && w.resets_at * 1000 > nowMs && level(w.used_percentage ?? 0) === "full") return k;
  }
  return null;
}

const notLoggedIn = (a: Account) => !a.default && !a.email;
export const needsRepair = (a: Account) => !a.exists || a.problems.some((p) => p !== NOT_LOGGED_IN);

export function leastUsed(s: AccountsSnapshot, nowMs: number): Account | null {
  let best: Account | null = null;
  let low = 100;
  for (const a of s.accounts) {
    if (a.name === s.active || !a.exists || notLoggedIn(a)) continue;
    const score = Math.max(windowPct(a.usage?.five_hour, nowMs), windowPct(a.usage?.seven_day, nowMs));
    if (score < low) {
      best = a;
      low = score;
    }
  }
  return best;
}

export function statusWord(a: Account, active: string): string {
  if (!a.exists) return "⚠ Folder missing";
  if (notLoggedIn(a)) return "⚠ Not logged in";
  if (needsRepair(a)) return "⚠ Needs repair";
  return a.name === active ? "● Active" : "✓ Ready";
}

function usageText(u: AccountUsage, nowMs: number): string {
  const parts = [
    u.five_hour && `5h ${Math.round(windowPct(u.five_hour, nowMs))}%`,
    u.seven_day && `week ${Math.round(windowPct(u.seven_day, nowMs))}%`,
  ].filter(Boolean);
  if (!parts.length) return "usage not seen yet";
  return `${parts.join(" · ")} (${ageText(u.received_at, nowMs).text.replace(/^updated | \(old\)$/g, "")})`;
}

export function usageHint(a: Account, nowMs: number, active = false): string {
  const tail = !a.exists ? "⚠ folder missing" : notLoggedIn(a) ? "⚠ not logged in" : a.usage ? usageText(a.usage, nowMs) : "usage not seen yet";
  return [active ? "Active" : null, a.name, tail].filter(Boolean).join(" · ");
}

const accountsKey = ["accounts"];
const names = (rows: { workspace: string }[]) => rows.map((r) => r.workspace).join(", ");

let switching = false;

export async function switchAccount(name: string): Promise<boolean> {
  if (switching) {
    toast("info", "Switching accounts…");
    return false;
  }
  switching = true;
  try {
    const snap = await run(() => api().get<AccountsSnapshot>("/api/accounts"), { quiet: true });
    if (!snap) return false;
    queryClient.setQueryData(accountsKey, snap);
    const to = snap.accounts.find((a) => a.name === name);
    const label = to ? accountLabel(to) : name;
    if (snap.active === name && snap.running.every((r) => r.account === name)) {
      toast("info", `Already using ${label}`);
      return false;
    }
    const moving = snap.running.filter((r) => r.account !== name);
    const busy = moving.filter((r) => r.busy);
    if (busy.length) {
      const ok = await confirm({
        title: `Switch Claude to ${label}?`,
        body: `Claude restarts in ${names(moving)} and resumes the same chat on ${label}.\n\nClaude is working in: ${names(busy)}. A running turn stops.`,
        confirmLabel: "Switch",
        tone: "warning",
      });
      if (!ok) return false;
    }
    const res = await run(() => api().post<AccountSwitchResult>("/api/accounts/switch", { name }), { quiet: true });
    if (!res) return false;
    queryClient.setQueryData(accountsKey, res.snapshot);
    void queryClient.invalidateQueries({ queryKey: ["statusline"] });
    const now =res.snapshot.accounts.find((a) => a.name === res.active);
    const nowLabel = now ? accountLabel(now) : res.active;
    const where = res.restarted.map((t) => snap.running.find((r) => r.slug === t.workspace)?.workspace ?? t.workspace).join(", ");
    toast("success", `Switched to ${nowLabel}`, where ? `Claude in ${where} now uses ${nowLabel}. Your next message continues the same chat.` :"Claude uses this account from its next start.");
    for (const f of res.failed) toast("error", `Claude didn't restart in ${f.workspace}`, f.error);
    return true;
  } finally {
    switching = false;
  }
}

export async function loginAccount(name: string, slug: string): Promise<boolean> {
  const info = await run(() => api().post<TerminalInfo>(`/api/accounts/${name}/login`, { slug }), { quiet: true });
  if (!info) return false;
  emit("terminal:attach", info);
  toast("success", `Log in to ${name}`, "Finish the login in the terminal that opened.");
  return true;
}

export async function addAccount(slug: string | null): Promise<boolean> {
  const name = await prompt({
    title: "Add a Claude account",
    body: "Hivemind creates ~/.claude-<name> and shares your chats, Claude's memory, plans, plugins, skills, agents, commands and CLAUDE.md with it. Then you log in to the new account in the terminal that opens.",
    confirmLabel: "Add",
    input: { label: "Name", placeholder: "work" },
  });
  if (!name) return false;
  if (!NAME_RE.test(name)) {
    toast("error", "That name doesn't work", NAME_RULE);
    return false;
  }
  const added = await run(() => api().post(`/api/accounts`, { name }), { quiet: true, invalidate: [accountsKey] });
  if (!added) return false;
  if (slug) return loginAccount(name, slug);
  toast("success", `Added ${name}`, "Open a workspace, then click Log in again in Settings > Accounts.");
  return true;
}

export async function renameAccount(name: string): Promise<boolean> {
  const next = await prompt({ title: `Rename ${name}`, confirmLabel: "Rename", input: { label: "Name", placeholder: name } });
  if (!next || next === name) return false;
  if (!NAME_RE.test(next)) {
    toast("error", "That name doesn't work", NAME_RULE);
    return false;
  }
  const res = await run(() => api().post(`/api/accounts/${name}/rename`, { new_name: next }), { quiet: true, invalidate: [accountsKey] });
  if (res) toast("success", `Renamed ${name} to ${next}`);
  return !!res;
}

export async function removeAccount(a: Account): Promise<boolean> {
  const label = accountLabel(a);
  const ok = await confirm({
    title: `Remove ${label}?`,
    body: `Hivemind forgets this account and removes its shared-folder links. The folder ${a.dir} and its login stay; delete it yourself if you no longer need it. Close Claude on this account in every Hivemind window first.`,
    confirmLabel: "Remove",
    tone: "danger",
  });
  if (!ok) return false;
  const res = await run(() => api().del(`/api/accounts/${a.name}`), { quiet: true, invalidate: [accountsKey] });
  if (res) toast("success", `Removed ${label}`);
  return !!res;
}

export async function repairAccount(name: string): Promise<boolean> {
  const res = await run(() => api().post(`/api/accounts/${name}/repair`), { quiet: true, invalidate: [accountsKey] });
  if (res) toast("success", `Repaired ${name}`);
  return !!res;
}
