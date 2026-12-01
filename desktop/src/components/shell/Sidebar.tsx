import { useId, useRef } from "react";
import { goToView } from "@/lib/focus";
import { stationOf, useGelato, useGelatoOn } from "@/lib/gelato";
import { syncKind, syncWords, useGitSync } from "@/lib/gitsync";
import { useOverview } from "@/lib/queries";
import { useReviewItems } from "@/lib/review";
import { useRoving } from "@/lib/roving";
import { toast } from "@/lib/toast";
import { LogoSearchButton } from "@/ui/LogoSearchButton";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { GROUPS, NAV, type NavItem, viewMeta } from "@/views/registry";
import { focusSettingsSection } from "@/views/SettingsView";
import { IconBell } from "../icons";
import "./Sidebar.css";

interface Badge {
  text: string;
  label: string;
  tone?: "accent";
}

const SYNC_SHOWN = ["ahead", "behind", "diverged", "unpublished", "gone"];

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const cap = (n: number) => (n > 99 ? "99+" : String(n));

function SyncBadge({ slug }: { slug: string }) {
  const { data } = useGitSync(slug, "", 10_000);
  if (!data || !SYNC_SHOWN.includes(syncKind(data))) return null;
  const words = syncWords(data);
  return (
    <span className="shell-sync" title={words.detail}>
      <span aria-hidden="true">{words.symbol}</span> {words.word}
    </span>
  );
}

function useBadges(slug: string | null): Record<string, Badge | undefined> {
  const { data: ov } = useOverview(slug);
  const reviewCount = useReviewItems(slug).length;
  const gelatoOn = useGelatoOn(slug);
  const station = stationOf(useGelato(slug, gelatoOn).data);
  const drafts = station ? station.drafts.filter((d) => d.state === "pending").length : 0;
  const working = ov ? ov.agents.filter((a) => a.kind === "subagent" && a.status === "working").length : 0;
  const security = ov?.open_security ?? 0;
  const teamWords = [security ? plural(security, "open security item", "open security items") : "", working ? `${plural(working, "agent", "agents")} working` : ""].filter(Boolean);
  return {
    review: reviewCount ? { text: `◐${cap(reviewCount)}`, label: `${reviewCount} waiting for you` } : undefined,
    agents: teamWords.length ? { text: security ? `!${security}` : `●${working}`, label: teamWords.join(", ") } : undefined,
    gelato: drafts ? { text: `!${cap(drafts)}`, label: `${plural(drafts, "Gelato draft", "Gelato drafts")} waiting for you`, tone: "accent" } : undefined,
  };
}

interface Props {
  embedded?: boolean;
  onNavigate?: () => void;
}

export function Sidebar({ embedded = false, onNavigate }: Props) {
  const { view, slug, setPalette } = useApp(useShallow((s) => ({ view: s.view, slug: s.slug, setPalette: s.setPalette })));
  const { data: ov } = useOverview(slug);
  const gelatoOn = useGelatoOn(slug);
  const badges = useBadges(slug);
  const navRef = useRef<HTMLElement>(null);
  const { onKeyDown } = useRoving(navRef, { orientation: "vertical", selector: ".hm-nav-item" });
  const uid = useId();
  const needsWs = `${uid}-needs-ws`;
  const name = ov?.workspace.name ?? (slug ? "…" : "No workspace open");

  const row = (it: NavItem) => {
    const disabled = viewMeta(it.view).needsWorkspace && !slug;
    const active = it.views.includes(view);
    const badge = badges[it.id];
    const Icon = it.icon;
    return (
      <button
        key={it.id}
        type="button"
        className="hm-nav-item"
        aria-label={badge ? `${it.title}, ${badge.label}` : undefined}
        aria-current={active ? "page" : undefined}
        aria-disabled={disabled ? "true" : undefined}
        aria-describedby={disabled ? needsWs : undefined}
        title={disabled ? "Open a workspace first" : it.description}
        onClick={() => {
          if (disabled) {
            toast("info", "Open a workspace first.");
            return;
          }
          onNavigate?.();
          if (!active) goToView(it.view);
        }}
      >
        <Icon aria-hidden="true" />
        <span className="hm-nav-label">{it.title}</span>
        {it.id === "github" && slug && <SyncBadge slug={slug} />}
        {badge && (
          <span className="hm-badge" data-tone={badge.tone} role="img" aria-label={badge.label}>
            {badge.text}
          </span>
        )}
      </button>
    );
  };

  const openNotifications = () => {
    onNavigate?.();
    useApp.getState().setView("settings");
    setTimeout(() => focusSettingsSection("Notifications"), 0);
  };

  return (
    <div className="hm-sidebar" data-embedded={embedded ? "" : undefined}>
      <div className="hm-side-top">
        <span className="hm-wordmark">hivemind</span>
        <button type="button" className="hm-bell" aria-label="Notifications" title="Notification settings" onClick={openNotifications}>
          <IconBell aria-hidden="true" />
        </button>
      </div>
      <LogoSearchButton
        onClick={() => {
          onNavigate?.();
          setPalette("commands");
        }}
      />
      <nav ref={navRef} className="hm-nav" aria-label="Main" onKeyDown={onKeyDown}>
        {GROUPS.map((g) => {
          const items = NAV.filter((n) => n.group === g.id && (n.toolkit !== "gelato" || gelatoOn));
          if (!items.length) return null;
          return (
            <section key={g.id} className="hm-nav-group" aria-labelledby={`${uid}-${g.id}`}>
              <h3 id={`${uid}-${g.id}`} className="hm-nav-caption">
                {g.title}
              </h3>
              {items.map(row)}
            </section>
          );
        })}
        <span id={needsWs} className="sr-only">
          Open a workspace first
        </span>
      </nav>
      <button
        type="button"
        className="hm-account"
        aria-current={view === "home" ? "page" : undefined}
        title="Open and switch workspaces"
        onClick={() => {
          onNavigate?.();
          goToView("home");
        }}
      >
        <span className="hm-avatar" aria-hidden="true">
          {name.charAt(0).toUpperCase()}
        </span>
        <span className="hm-account-text">
          <span className="hm-account-name truncate">{name}</span>
          {ov?.branch && <span className="hm-account-meta truncate">{ov.branch}</span>}
        </span>
        <span className="sr-only">, open workspaces</span>
      </button>
    </div>
  );
}
