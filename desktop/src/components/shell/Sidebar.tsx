import { emit } from "@/lib/bus";
import { useOverview } from "@/lib/queries";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { SECTIONS, type Section, VIEWS } from "@/views/registry";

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
              {v.title}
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
