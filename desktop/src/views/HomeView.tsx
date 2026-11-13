import { Archive, ArchiveRestore, FolderPlus, Plus, Sparkles } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { AGENT_COLORS } from "@/lib/format";
import { useWorkspaces } from "@/lib/queries";
import { run } from "@/lib/toast";
import type { Workspace } from "@/lib/types";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import "./HomeView.css";

function Card({ w, current }: { w: Workspace; current: boolean }) {
  const openWorkspace = useApp((s) => s.openWorkspace);
  const color = AGENT_COLORS[w.color] ?? "var(--accent)";
  const toggleArchive = (e: React.MouseEvent) => {
    e.stopPropagation();
    void run(() => api().patch(`/api/workspaces/${w.slug}`, { archived: !w.archived }), {
      success: w.archived ? `${w.name} is back` : `${w.name} archived`,
      invalidate: [["workspaces"]],
    });
  };
  return (
    <button className={`ws-card card ${current ? "current" : ""}`} onClick={() => !w.archived && openWorkspace(w.slug)} disabled={w.archived}>
      <div className="ws-card-top">
        <span className="ws-hex" style={{ color }}>
          ⬢
        </span>
        <div className="grow" style={{ textAlign: "left", minWidth: 0 }}>
          <div className="ws-name truncate">{w.name}</div>
          <div className="ws-path truncate mono">{w.path}</div>
        </div>
        <span className="btn ghost icon sm" role="button" onClick={toggleArchive} title={w.archived ? "Unarchive" : "Archive"}>
          {w.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
        </span>
      </div>
      <div className="ws-stats">
        {w.ready === false ? (
          <span className="badge danger">folder missing</span>
        ) : (
          <>
            <span className="badge">{w.tasks ?? 0} tasks</span>
            {!!w.active && <span className="badge accent">{w.active} active</span>}
            {!!w.needs_you && <span className="badge warning">{w.needs_you} need you</span>}
            {w.paused && <span className="badge warning">paused</span>}
            {current && <span className="badge info">open</span>}
          </>
        )}
      </div>
    </button>
  );
}

export function HomeView() {
  const [archived, setArchived] = useState(false);
  const { data, isLoading } = useWorkspaces(archived);
  const { slug, recent } = useApp(useShallow((s) => ({ slug: s.slug, recent: s.recent })));
  const openNamed = useDialogs((s) => s.openNamed);
  const sorted = [...(data ?? [])].sort((a, b) => {
    const ra = recent.indexOf(a.slug);
    const rb = recent.indexOf(b.slug);
    return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb) || a.name.localeCompare(b.name);
  });

  return (
    <div className="view hex-bg">
      <div className="view-body">
        <div className="home">
          <div className="home-hero">
            <img src="/logo.png" alt="" />
            <div>
              <h1>Your hives</h1>
              <p className="muted">Each workspace is a project with its own Claude manager, team, tasks and memory.</p>
            </div>
            <div className="grow" />
            <button className="btn" onClick={() => openNamed("new-workspace")} title="Add Hivemind to a project you already have">
              <FolderPlus size={14} /> Add a folder
            </button>
            <button className="btn primary" onClick={() => openNamed("new-workspace")}>
              <Plus size={14} /> New workspace
            </button>
          </div>
          {isLoading && <div className="spinner" />}
          {!isLoading && sorted.length === 0 && !archived && (
            <div className="home-empty card">
              <Sparkles size={22} color="var(--accent)" />
              <h2>Start your first hive</h2>
              <p className="muted">Create a workspace, or add Hivemind to a project folder. Claude starts in the panel on the right, already connected to Hivemind.</p>
              <button className="btn primary" onClick={() => openNamed("new-workspace")}>
                <Plus size={14} /> New workspace
              </button>
            </div>
          )}
          <div className="ws-grid">
            {sorted.map((w) => (
              <Card key={w.slug} w={w} current={w.slug === slug} />
            ))}
          </div>
          <label className="row muted" style={{ marginTop: 16, cursor: "pointer", width: "fit-content" }}>
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Show archived
          </label>
        </div>
      </div>
    </div>
  );
}
