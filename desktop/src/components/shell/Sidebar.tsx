import { GitBranch } from "lucide-react";
import { emit } from "@/lib/bus";
import { goToView } from "@/lib/focus";
import { syncKind, syncWords, useGitSync } from "@/lib/gitsync";
import { useOverview, useWorkspaces } from "@/lib/queries";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { type Section, VIEWS, sectionMeta } from "@/views/registry";
import { SettingsLinks } from "@/views/SettingsView";

const SYNC_SHOWN = ["ahead", "behind", "diverged", "unpublished", "gone"];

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

function RecentWorkspaces() {
  const { view, recent, openWorkspace } = useApp(useShallow((s) => ({ view: s.view, recent: s.recent, openWorkspace: s.openWorkspace })));
  const { data: all } = useWorkspaces();
  const known = recent
    .map((slug) => all?.find((w) => w.slug === slug))
    .filter((w): w is NonNullable<typeof w> => !!w && !w.archived)
    .slice(0, 8);
  return (
    <>
      {known.map((w) => (
        <button key={w.slug} type="button" className="hv-nav" title={w.path} onClick={() => openWorkspace(w.slug)}>
          <span className="truncate">{w.name}</span>
        </button>
      ))}
      <button type="button" className="hv-nav" aria-current={view === "home" ? "page" : undefined} onClick={() => goToView("home")}>
        All workspaces
      </button>
    </>
  );
}

export function Sidebar({ section }: { section: Section }) {
  const { view, slug } = useApp(useShallow((s) => ({ view: s.view, slug: s.slug })));
  const { data: ov } = useOverview(slug);
  const meta = sectionMeta(section);
  const chat = section === "chat";

  return (
    <nav className={`hv-glass hv-side ${chat ? "is-chat" : ""}`} aria-label={`${meta.title} pages`}>
      <div className="hv-side-head">
        <h2>{meta.title}</h2>
        <span className="truncate">{ov?.workspace.name ?? (slug ? "…" : "No workspace open")}</span>
        {section === "code" && ov?.branch && (
          <button type="button" className="hv-side-branch" onClick={() => goToView("git")} title="Source control">
            <GitBranch size={12} aria-hidden="true" />
            <span className="truncate">{ov.branch}</span>
          </button>
        )}
      </div>
      {chat ? (
        <>
          <button type="button" className="hv-nav" onClick={() => emit("terminal:restart", { fresh: true })}>
            New chat
          </button>
          <button type="button" className="hv-nav" onClick={() => emit("terminal:chats")}>
            Past chats
          </button>
        </>
      ) : section === "workspaces" ? (
        <RecentWorkspaces />
      ) : (
        VIEWS.filter((v) => v.section === section).map((v) => {
          const disabled = v.needsWorkspace && !slug;
          return (
            <button
              key={v.id}
              type="button"
              className="hv-nav"
              aria-current={view === v.id ? "page" : undefined}
              disabled={disabled}
              title={`${v.shortcut ? `Ctrl+${v.shortcut}\n` : ""}${disabled ? "Open a workspace first" : v.description}`}
              onClick={() => goToView(v.id)}
            >
              {v.id === "git" && slug ? (
                <span className="hv-nav-label">
                  {v.title}
                  <SyncBadge slug={slug} />
                </span>
              ) : (
                v.title
              )}
              {v.shortcut && (
                <span className="hv-count" aria-hidden="true">
                  Ctrl+{v.shortcut}
                </span>
              )}
            </button>
          );
        })
      )}
      {section === "settings" && <SettingsLinks linkClass="hv-nav settings-sub" />}
    </nav>
  );
}
