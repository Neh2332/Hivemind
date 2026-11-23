import { GitBranch } from "lucide-react";
import { emit } from "@/lib/bus";
import { syncKind, syncWords, useGitSync } from "@/lib/gitsync";
import { useOverview } from "@/lib/queries";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { SECTIONS, type Section, VIEWS } from "@/views/registry";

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

export function Sidebar({ section }: { section: Section }) {
  const { view, setView, slug } = useApp(useShallow((s) => ({ view: s.view, setView: s.setView, slug: s.slug })));
  const { data: ov } = useOverview(slug);
  const meta = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];
  const chat = section === "chat";

  return (
    <aside className={`hv-glass hv-side ${chat ? "is-chat" : ""}`} aria-label={`${meta.title} menu`}>
      <div className="hv-side-head">
        <b>{meta.title}</b>
        <span className="truncate">{ov?.workspace.name ?? (slug ? "…" : "No workspace open")}</span>
        {section === "workspaces" && ov?.branch && (
          <button type="button" className="hv-side-branch" onClick={() => setView("git")} title="Source control">
            <GitBranch size={12} />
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
              onClick={() => setView(v.id)}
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
    </aside>
  );
}
