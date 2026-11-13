import { useOverview } from "@/lib/queries";
import { useReviewItems } from "@/lib/review";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { VIEWS } from "@/views/registry";

export function ActivityBar() {
  const { view, setView, slug } = useApp(useShallow((s) => ({ view: s.view, setView: s.setView, slug: s.slug })));
  const { data: ov } = useOverview(slug);
  const reviewCount = useReviewItems(slug).length;
  const badges: Partial<Record<string, { n: number; warn?: boolean }>> = {
    review: reviewCount ? { n: reviewCount } : undefined,
    security: ov?.open_security ? { n: ov.open_security, warn: true } : undefined,
    team: ov ? { n: ov.agents.filter((a) => a.kind === "subagent" && a.status === "working").length } : undefined,
  };

  const button = (v: (typeof VIEWS)[number]) => {
    const disabled = v.needsWorkspace && !slug;
    const badge = badges[v.id];
    const Icon = v.icon;
    return (
      <button
        key={v.id}
        className={`act-btn ${view === v.id ? "active" : ""}`}
        onClick={() => setView(v.id)}
        disabled={disabled}
        title={`${v.title}${v.shortcut ? `  (Ctrl+${v.shortcut})` : ""}\n${disabled ? "Open a workspace first" : v.description}`}
        aria-label={v.title}
      >
        <Icon size={20} strokeWidth={1.75} />
        {badge && badge.n > 0 && <span className={`dot ${badge.warn ? "warn" : ""}`}>{badge.n > 99 ? "99+" : badge.n}</span>}
      </button>
    );
  };

  return (
    <nav className="activitybar" aria-label="Views">
      {VIEWS.filter((v) => v.group === "main").map(button)}
      <div style={{ height: 1, width: 24, background: "var(--border)", margin: "6px 0" }} />
      {VIEWS.filter((v) => v.group === "dev").map(button)}
      <div className="spacer" />
      {VIEWS.filter((v) => v.group === "bottom").map(button)}
    </nav>
  );
}
