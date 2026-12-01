import { type ReactNode } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Switch } from "@/components/Switch";
import { useOverview } from "@/lib/queries";
import { setToolEnabled, TOOL_LOOK, useToolkit } from "@/lib/toolkit";
import type { ToolRow } from "@/lib/types";
import { useApp } from "@/store";
import { Card, SegmentedControl, StatTile, StatusPill, type PillStatus } from "@/ui";
import { EmptyCard } from "./EmptyCard";
import { MemoryView } from "./MemoryView";
import { NotesView } from "./NotesView";
import "./pages.css";

type Tab = "context" | "memory" | "notes";

const PILL: Record<ToolRow["state"], PillStatus> = { ready: "ready", missing: "failed", "needs sign-in": "needs-you", off: "queued" };

const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

function Tools({ slug }: { slug: string }) {
  const { data, isError } = useToolkit(slug);
  return (
    <Card as="section" aria-labelledby="context-tools" className="pg-card">
      <h2 id="context-tools" className="pg-title">
        Tools
      </h2>
      {isError && !data ? (
        <p className="pg-meta" role="alert">
          Couldn't load the tools. Hivemind's server didn't answer.
        </p>
      ) : !data ? (
        <p className="pg-meta" aria-busy="true">
          Loading the tools…
        </p>
      ) : (
        <ul className="pg-rows" aria-label="Tools">
          {data.tools.map((t) => (
            <li key={t.id} className="pg-row">
              <div className="pg-row-text">
                <span className="pg-row-title">{t.label}</span>
                <span className="pg-meta">{t.purpose}</span>
              </div>
              <StatusPill status={PILL[t.state]} label={cap(TOOL_LOOK[t.state].word)} />
              {t.toggle && <Switch label={`${t.label} for this workspace`} checked={!!t.enabled} onChange={(on) => void setToolEnabled(slug, t.id, on)} />}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Workspace({ slug }: { slug: string }) {
  const { data: ov } = useOverview(slug);
  return (
    <>
      <div className="pg-tiles">
        <StatTile label="Workspace" value={ov?.workspace.name ?? "…"} caption={ov ? `${ov.root} on ${ov.branch || "no branch"}` : undefined} />
        <StatTile label="Manager model" value={ov?.manager_model ?? "…"} caption={ov ? `Memory: ${ov.memory}` : undefined} />
        <StatTile label="Manager context" value={ov?.context_tokens != null ? `${Math.round(ov.context_tokens / 1000)}k` : "—"} caption={ov?.context_tokens != null ? "tokens in the manager's session" : "The manager has no session yet."} />
      </div>
      <Tools slug={slug} />
      <div className="pg-grid">
        <EmptyCard title="Skills" body="Hivemind doesn't read Claude Code's skills list yet." />
        <EmptyCard title="CLAUDE.md" body="Hivemind doesn't read CLAUDE.md. It stays read-only here and is edited in your own editor." />
      </div>
    </>
  );
}

export function ContextView() {
  const slug = useApp((s) => s.slug)!;
  const view = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  const tab: Tab = view === "memory" ? "memory" : view === "notes" ? "notes" : "context";
  const tabs: ReactNode = (
    <div className="view-tabs">
      <SegmentedControl<Tab>
        label="Context sections"
        compact
        value={tab}
        onChange={setView}
        options={[
          { value: "context", label: "Context" },
          { value: "memory", label: "Memory" },
          { value: "notes", label: "Notepad" },
        ]}
      />
    </div>
  );
  if (tab === "memory") return <MemoryView title="Context" tabs={tabs} />;
  if (tab === "notes") return <NotesView title="Context" tabs={tabs} />;
  return (
    <div className="view">
      <PageHeader title="Context" />
      {tabs}
      <div className="view-body wide pg-stack">
        <Workspace slug={slug} />
      </div>
    </div>
  );
}
