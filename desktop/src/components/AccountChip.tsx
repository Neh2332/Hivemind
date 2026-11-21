import { ChevronDown, UserRound } from "lucide-react";
import { accountLabel, addAccount, limitHit, switchAccount, usageHint } from "@/lib/accounts";
import { useAccounts } from "@/lib/queries";
import { useApp } from "@/store";
import { Menu, type MenuItem } from "./Menu";

export function AccountChip() {
  const { data } = useAccounts();
  const slug = useApp((s) => s.slug);
  const setView = useApp((s) => s.setView);
  const current = data?.accounts.find((a) => a.name === data.active);
  if (!data || !current) return null;
  const now = Date.now();
  const label = accountLabel(current);
  const running = data.running.find((r) => r.slug === slug);
  const runningOn = running && running.account !== data.active ? data.accounts.find((a) => a.name === running.account) : undefined;
  const pending = !!running && running.account !== data.active;
  const title = pending
    ? `Claude in this workspace still runs on ${runningOn ? accountLabel(runningOn) : running.account}. Switch or restart Claude to use ${label}.`
    : `Claude account: ${current.email || "not logged in"} (${current.name}). Click to switch.`;
  const items: MenuItem[] = [
    ...data.accounts.map((a) => ({
      label: accountLabel(a),
      hint: usageHint(a, now, a.name === data.active),
      checked: a.name === data.active,
      onClick: () => void switchAccount(a.name, slug),
    })),
    { label: "", divider: true },
    { label: "Add account…", onClick: () => void addAccount(slug) },
    { label: "Manage accounts…", onClick: () => setView("settings") },
  ];
  return (
    <Menu
      className="btn ghost sm account-chip"
      title={title}
      trigger={
        <>
          <UserRound size={15} />
          <span className="truncate">
            {pending ? "⚠ " : ""}
            {label}
            {limitHit(current, now) ? " · ⚠ limit reached" : ""}
          </span>
          <ChevronDown size={12} />
        </>
      }
      items={items}
    />
  );
}
