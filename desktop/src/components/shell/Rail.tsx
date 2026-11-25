import { useRef, useState } from "react";
import { goToView } from "@/lib/focus";
import { stationOf, useGelato, useGelatoOn } from "@/lib/gelato";
import { useOverview } from "@/lib/queries";
import { useReviewItems } from "@/lib/review";
import { useRoving } from "@/lib/roving";
import { toast } from "@/lib/toast";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { SECTIONS, type Section, type SectionMeta, sectionOf, viewMeta } from "@/views/registry";
import { IconHive } from "../icons";

interface Badge {
  text: string;
  label: string;
}

const NEEDS_WS = "rail-needs-ws";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function Rail() {
  const { view, slug } = useApp(useShallow((s) => ({ view: s.view, slug: s.slug })));
  const { data: ov } = useOverview(slug);
  const reviewCount = useReviewItems(slug).length;
  const gelatoOn = useGelatoOn(slug);
  const station = stationOf(useGelato(slug, gelatoOn).data);
  const drafts = station ? station.drafts.filter((d) => d.state === "pending").length : 0;
  const navRef = useRef<HTMLElement>(null);
  const { onKeyDown } = useRoving(navRef, { orientation: "vertical", selector: ".hv-rl" });
  const [tip, setTip] = useState<Section | null>(null);
  const working = ov ? ov.agents.filter((a) => a.kind === "subagent" && a.status === "working").length : 0;
  const security = ov?.open_security ?? 0;
  const teamWords = [security ? plural(security, "open security item", "open security items") : "", working ? `${plural(working, "agent", "agents")} working` : ""].filter(Boolean);
  const badges: Partial<Record<Section, Badge>> = {
    tasks: reviewCount ? { text: `◐${reviewCount > 99 ? "99+" : reviewCount}`, label: `${reviewCount} waiting for you` } : undefined,
    gelato: drafts ? { text: `!${drafts > 99 ? "99+" : drafts}`, label: `${plural(drafts, "Gelato draft", "Gelato drafts")} waiting for you` } : undefined,
    team: teamWords.length ? { text: security ? `!${security}` : `●${working}`, label: teamWords.join(", ") } : undefined,
  };
  const current = sectionOf(view);
  const shown = SECTIONS.filter((s) => s.toolkit !== "gelato" || gelatoOn);

  const link = (s: SectionMeta) => {
    const disabled = viewMeta(s.firstView).needsWorkspace && !slug;
    const badge = badges[s.id];
    const Icon = s.icon;
    const tipId = `rail-tip-${s.id}`;
    const hide = () => setTip((t) => (t === s.id ? null : t));
    return (
      <button
        key={s.id}
        type="button"
        className="hv-rl"
        aria-label={badge ? `${s.title}, ${badge.label}` : s.title}
        aria-current={current === s.id ? "page" : undefined}
        aria-disabled={disabled ? "true" : undefined}
        aria-describedby={disabled ? `${NEEDS_WS} ${tipId}` : tipId}
        onFocus={() => setTip(s.id)}
        onBlur={hide}
        onMouseEnter={() => setTip(s.id)}
        onMouseLeave={hide}
        onKeyDown={(e) => e.key === "Escape" && hide()}
        onClick={() => {
          if (disabled) toast("info", "Open a workspace first.");
          else if (current !== s.id) goToView(s.firstView);
        }}
      >
        <Icon size={20} />
        <span className="hv-rl-label">{s.title}</span>
        {badge && (
          <span className="hv-badge" role="img" aria-label={badge.label}>
            {badge.text}
          </span>
        )}
        <span id={tipId} role="tooltip" className={`hv-tip${tip === s.id ? " is-shown" : ""}`}>
          {s.description}
        </span>
      </button>
    );
  };

  return (
    <nav ref={navRef} className="hv-glass hv-rail" aria-label="Sections" onKeyDown={onKeyDown}>
      <span className="hv-rail-logo" aria-hidden="true">
        <IconHive size={26} />
      </span>
      {shown.filter((s) => !s.bottom).map(link)}
      <div role="group" aria-label="App" className="hv-rail-app">
        {shown.filter((s) => s.bottom).map(link)}
      </div>
      <span id={NEEDS_WS} className="sr-only">
        Open a workspace first
      </span>
    </nav>
  );
}
