import { Archive, ArchiveRestore, Plus, Sparkles } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { api } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { AGENT_COLORS } from "@/lib/format";
import { useWorkspaces } from "@/lib/queries";
import { errorText, run, toast } from "@/lib/toast";
import type { Workspace } from "@/lib/types";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import "./HomeView.css";

async function setArchived(w: Workspace, archived: boolean): Promise<boolean> {
  const ok = await run(() => api().patch(`/api/workspaces/${w.slug}`, { archived }).then(() => true), {
    quiet: true,
    failed: archived ? `Couldn't archive ${w.name}` : `Couldn't unarchive ${w.name}`,
    invalidate: [["workspaces"]],
  });
  return ok === true;
}

async function unarchive(w: Workspace) {
  if (await setArchived(w, false)) toast("success", `${w.name} is back`);
}

async function archive(w: Workspace): Promise<boolean> {
  if (!(await setArchived(w, true))) return false;
  toast("success", `Archived ${w.name}`, undefined, undefined, { label: "Undo", run: () => void unarchive(w) });
  return true;
}

function Badge({ tone, symbol, word }: { tone?: string; symbol?: string; word: string }) {
  return (
    <span className={`badge${tone ? ` ${tone}` : ""}`}>
      {symbol && <span aria-hidden="true">{symbol} </span>}
      {word}
    </span>
  );
}

function Card({ w, current, onArchive }: { w: Workspace; current: boolean; onArchive: () => void }) {
  const openWorkspace = useApp((s) => s.openWorkspace);
  const reason = useId();
  const color = AGENT_COLORS[w.color] ?? "var(--accent)";
  return (
    <li className={`ws-card card${current ? " current" : ""}`}>
      <button type="button" className="ws-open" data-slug={w.slug} onClick={() => openWorkspace(w.slug)} disabled={w.archived} aria-describedby={w.archived ? reason : undefined}>
        <span className="ws-card-top">
          <span className="ws-hex" style={{ color }} aria-hidden="true">
            ⬢
          </span>
          <span className="ws-text">
            <span className="ws-name truncate">{w.name}</span>
            <span className="ws-path truncate mono">{w.path}</span>
          </span>
        </span>
        <span className="ws-stats">
          {w.archived && <Badge symbol="○" word="Archived" />}
          {w.ready === false ? (
            <Badge tone="danger" symbol="✕" word="Folder missing" />
          ) : (
            <>
              <Badge word={`${w.tasks ?? 0} tasks`} />
              {!!w.active && <Badge tone="accent" symbol="●" word={`${w.active} active`} />}
              {!!w.needs_you && <Badge tone="warning" symbol="!" word={`${w.needs_you} need you`} />}
              {w.paused && <Badge tone="warning" symbol="⏸" word="Paused" />}
              {current && <Badge tone="info" symbol="●" word="Open" />}
            </>
          )}
        </span>
      </button>
      <button
        type="button"
        className="btn ghost icon sm ws-archive"
        aria-label={`${w.archived ? "Unarchive" : "Archive"} ${w.name}`}
        title={w.archived ? "Unarchive: put it back in the list so you can open it" : "Archive: hide it from the list. Nothing is deleted."}
        onClick={() => (w.archived ? void unarchive(w) : onArchive())}
      >
        {w.archived ? <ArchiveRestore size={14} aria-hidden="true" /> : <Archive size={14} aria-hidden="true" />}
      </button>
      {w.archived && (
        <span id={reason} className="ws-reason">
          Archived. Unarchive it to open it.
        </span>
      )}
    </li>
  );
}

export function HomeView() {
  const [archived, setShowArchived] = useState(false);
  const { data, isLoading, isError, error, refetch } = useWorkspaces(archived);
  const { slug, recent } = useApp(useShallow((s) => ({ slug: s.slug, recent: s.recent })));
  const openNamed = useDialogs((s) => s.openNamed);
  const sorted = [...(data ?? [])].sort((a, b) => {
    const ra = recent.indexOf(a.slug);
    const rb = recent.indexOf(b.slug);
    return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb) || a.name.localeCompare(b.name);
  });
  const root = useRef<HTMLDivElement>(null);
  const gone = useRef<{ slug: string; next: string | null } | null>(null);

  useEffect(() => {
    const g = gone.current;
    if (!g || !data || data.some((w) => w.slug === g.slug)) return;
    gone.current = null;
    const next = [...(root.current?.querySelectorAll<HTMLElement>(".ws-open") ?? [])].find((el) => el.dataset.slug === g.next);
    (next ?? root.current?.querySelector<HTMLElement>("h1"))?.focus();
  }, [data]);

  const archiveCard = async (w: Workspace) => {
    const i = sorted.findIndex((x) => x.slug === w.slug);
    gone.current = { slug: w.slug, next: (sorted[i + 1] ?? sorted[i - 1])?.slug ?? null };
    if (!(await archive(w))) gone.current = null;
  };

  return (
    <div ref={root} className="view hex-bg">
      <PageHeader
        title="Workspaces"
        actions={
          <button type="button" className="btn primary" onClick={() => openNamed("new-workspace")} title="Create a workspace, or add Hivemind to a project folder you already have">
            <Plus size={14} aria-hidden="true" /> Add a workspace…
          </button>
        }
      />
      <div className="view-body">
        <p className="home-lead">Your hives. Each workspace is a project with its own Claude manager, team, tasks and memory.</p>
        {isLoading && (
          <div className="home-loading" aria-busy="true">
            <span className="sr-only">Loading Workspaces…</span>
            <div className="spinner" aria-hidden="true" />
          </div>
        )}
        {isError && (
          <div role="alert" className="hv-pane home-error">
            <p>Couldn't load your workspaces. {errorText(error)}</p>
            <button type="button" className="btn" onClick={() => void refetch()}>
              Try again
            </button>
          </div>
        )}
        {!isLoading && !isError && sorted.length === 0 && (
          <EmptyState
            icon={<Sparkles />}
            title="Start your first hive"
            body="Use Add a workspace… to create one or to add Hivemind to a project folder. Claude starts in the panel on the right, already connected to Hivemind."
          />
        )}
        {sorted.length > 0 && (
          <ul className="ws-grid" aria-label="Workspaces">
            {sorted.map((w) => (
              <Card key={w.slug} w={w} current={w.slug === slug} onArchive={() => void archiveCard(w)} />
            ))}
          </ul>
        )}
        <label className="home-archived">
          <input type="checkbox" checked={archived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
        </label>
      </div>
    </div>
  );
}
