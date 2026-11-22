import { useOverview } from "@/lib/queries";
import { useReviewItems } from "@/lib/review";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { SECTIONS, type Section, sectionOf, viewMeta } from "@/views/registry";
import { IconHive } from "../icons";

interface Badge {
  text: string;
  label: string;
}

export function Rail() {
  const { view, setView, slug } = useApp(useShallow((s) => ({ view: s.view, setView: s.setView, slug: s.slug })));
  const { data: ov } = useOverview(slug);
  const reviewCount = useReviewItems(slug).length;
  const working = ov ? ov.agents.filter((a) => a.kind === "subagent" && a.status === "working").length : 0;
  const security = ov?.open_security ?? 0;
  const badges: Partial<Record<Section, Badge>> = {
    tasks: reviewCount ? { text: `◐${reviewCount > 99 ? "99+" : reviewCount}`, label: `${reviewCount} waiting for you` } : undefined,
    workspaces: working ? { text: `●${working}`, label: `${working} ${working === 1 ? "agent" : "agents"} working` } : undefined,
    dev: security ? { text: `!${security}`, label: `${security} open security ${security === 1 ? "item" : "items"}` } : undefined,
  };
  const current = sectionOf(view);
  const blocked = !slug;
  const settings = SECTIONS[SECTIONS.length - 1];

  const link = (s: (typeof SECTIONS)[number]) => {
    const disabled = viewMeta(s.firstView).needsWorkspace && blocked;
    const badge = badges[s.id];
    const Icon = s.icon;
    return (
      <button
        key={s.id}
        type="button"
        className="hv-rl"
        aria-label={badge ? `${s.title}, ${badge.label}` : s.title}
        title={disabled ? `${s.title} (open a workspace first)` : badge ? `${s.title} (${badge.label})` : s.title}
        aria-current={current === s.id ? "page" : undefined}
        disabled={disabled}
        onClick={() => current !== s.id && setView(s.firstView)}
      >
        <Icon size={20} />
        {badge && (
          <span className="hv-badge" role="img" aria-label={badge.label}>
            {badge.text}
          </span>
        )}
        <span className="hv-tip" aria-hidden="true">
          {s.title}
        </span>
      </button>
    );
  };

  return (
    <nav className="hv-glass hv-rail" aria-label="Sections">
      <button type="button" className="hv-rail-logo" aria-label="Go to Hive chat" title="Go to Hive chat" disabled={blocked} onClick={() => setView("chat")}>
        <IconHive size={26} />
      </button>
      {SECTIONS.slice(0, -1).map(link)}
      <div className="rail-spacer" />
      {link(settings)}
    </nav>
  );
}
