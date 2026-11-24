import { useState } from "react";
import { goToView } from "@/lib/focus";
import { syncKind, syncWords, useGitSync } from "@/lib/gitsync";
import { untilText, useAutoApprove, useOverview } from "@/lib/queries";
import { AUTOPILOT_LOOK, lookOf, useAutopilot, useToolkit } from "@/lib/toolkit";
import { type ViewId, useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";

interface Chip {
  key: string;
  symbol: string;
  word: string;
  tone: "warn" | "bad" | "info";
  title: string;
  run: () => void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface Counts {
  approvals: number;
  security: number;
  paused: boolean;
}

function rises(before: Counts, after: Counts): string {
  const said: string[] = [];
  if (after.approvals > before.approvals) said.push(`${plural(after.approvals, "approval", "approvals")} waiting`);
  if (after.security > before.security) said.push(plural(after.security, "open security item", "open security items"));
  if (after.paused && !before.paused) said.push("Delegation paused");
  return said.join(". ");
}

function useAnnouncement(counts: Counts | null): string {
  const [prev, setPrev] = useState<Counts | null>(null);
  const [said, setSaid] = useState("");
  if (counts && (!prev || prev.approvals !== counts.approvals || prev.security !== counts.security || prev.paused !== counts.paused)) {
    if (prev) setSaid(rises(prev, counts));
    setPrev(counts);
  }
  return said;
}

export function ShellAlerts() {
  const { slug, setToolsOpen } = useApp(useShallow((s) => ({ slug: s.slug, setToolsOpen: s.setToolsOpen })));
  const { data: ov } = useOverview(slug);
  const said = useAnnouncement(ov ? { approvals: ov.approvals, security: ov.open_security, paused: !!ov.paused } : null);
  const { data: kit } = useToolkit(slug);
  const { data: ap } = useAutopilot(slug);
  const auto = useAutoApprove();
  const { data: sync } = useGitSync(slug ?? "", "", 10_000);
  const go = (view: ViewId) => () => goToView(view);
  const chips: Chip[] = [];

  if (slug && ap?.on) {
    const look = lookOf(AUTOPILOT_LOOK, ap.state);
    chips.push(
      ap.state === "open"
        ? { key: "autopilot", symbol: "!", word: "Autopilot stopped", tone: "bad", title: "Autopilot was stopped by the breaker. Open the Build view.", run: go("build") }
        : ap.state === "waiting"
          ? { key: "autopilot", symbol: "◐", word: "Autopilot waiting", tone: "warn", title: "Autopilot is waiting. Open the Build view.", run: go("build") }
          : { key: "autopilot", symbol: "↻", word: "Autopilot on", tone: "info", title: `Autopilot is on (${look.word}). Open the Build view.`, run: go("build") },
    );
  }
  if (auto.isError) {
    chips.push({ key: "auto", symbol: "!", word: "Auto-approve unknown", tone: "warn", title: "Auto-approve status could not be read. Open Security.", run: go("security") });
  } else if (auto.data?.on) {
    chips.push({ key: "auto", symbol: "!", word: "Auto-approve on", tone: "bad", title: `Auto-approve is on until ${untilText(auto.data.until)}. Open Security.`, run: go("security") });
  }
  const missing = kit?.summary?.missing ?? 0;
  if (slug && missing > 0) {
    chips.push({ key: "tools", symbol: "!", word: "Tools missing", tone: "warn", title: `${plural(missing, "tool is", "tools are")} missing. Open the environment and tools drawer.`, run: () => setToolsOpen(true) });
  }
  if (ov?.paused) {
    chips.push({ key: "paused", symbol: "⏸", word: "Paused", tone: "warn", title: "New delegation is paused. Open Team to resume.", run: go("team") });
  }
  if (ov && ov.approvals > 0) {
    chips.push({ key: "approvals", symbol: "!", word: plural(ov.approvals, "approval", "approvals"), tone: "warn", title: "Approvals waiting. Open Review.", run: go("review") });
  }
  if (ov && ov.open_security > 0) {
    chips.push({ key: "security", symbol: "!", word: `${ov.open_security} security`, tone: "bad", title: "Open security items. Open Security.", run: go("security") });
  }
  if (sync && (syncKind(sync) === "behind" || syncKind(sync) === "diverged")) {
    const words = syncWords(sync);
    const behind = syncKind(sync) === "behind";
    chips.push({ key: "sync", symbol: behind ? "↓" : "↕", word: behind ? `Behind ${sync.behind}` : "Diverged", tone: "warn", title: `${words.detail} Open Source control.`, run: go("git") });
  }

  return (
    <>
      <span className="sr-only" role="status">
        {said}
      </span>
      {chips.length > 0 && (
        <div className="shell-alerts" role="group" aria-label="Alerts">
          {chips.map((c) => (
            <button key={c.key} type="button" className={`hv-chip shell-chip is-${c.tone}`} title={c.title} onClick={c.run}>
              <span aria-hidden="true">{c.symbol}</span> {c.word}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
