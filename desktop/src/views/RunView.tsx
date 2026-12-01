import { CircleStop, Copy, Eraser, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { timeAgo } from "@/lib/format";
import { useShells } from "@/lib/queries";
import type { Shell } from "@/lib/types";
import { useApp } from "@/store";
import { Button, Card, StatusPill, type PillStatus } from "@/ui";
import { EmptyCard } from "./EmptyCard";
import { clearShells, copyCommand, removeShell, SHELL_STATUS, sortShells, stopShell } from "./team/shells";
import { useShellOutput } from "./team/ShellPanel";
import "./pages.css";

const PILL: Record<Shell["status"], PillStatus> = { running: "running", finished: "done", stopped: "done", unknown: "queued" };

const LAST_LINES = 6;

const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

function ProcessCard({ slug, shell }: { slug: string; shell: Shell }) {
  const running = shell.status === "running";
  const out = useShellOutput(slug, shell.id, running);
  const last = out.text.trimEnd().split("\n").slice(-LAST_LINES).join("\n");
  return (
    <Card as="li" className="pg-card">
      <div className="pg-head">
        <h3 className="pg-title truncate" title={shell.title}>
          {shell.title}
        </h3>
        <StatusPill status={PILL[shell.status]} label={cap(SHELL_STATUS[shell.status].word)} />
      </div>
      <code className="pg-command selectable">{shell.command}</code>
      <p className="pg-meta">{[shell.label, shell.agent === "manager" ? "" : shell.agent, timeAgo(shell.started)].filter(Boolean).join(" · ")}</p>
      <pre className="pg-output selectable" role="region" aria-label={`Last output of ${shell.title}`} tabIndex={0}>
        {out.error ? `Couldn't read the output: ${out.error}` : out.missing ? "The output is no longer available." : last || (running ? "Waiting for output…" : "Nothing was printed.")}
      </pre>
      <div className="pg-actions">
        {running ? (
          <Button size="sm" onClick={() => void stopShell(slug, shell)} aria-label={`Stop ${shell.title}`}>
            <CircleStop size={13} aria-hidden="true" /> Stop
          </Button>
        ) : (
          <Button size="sm" onClick={() => void removeShell(slug, shell)} aria-label={`Remove ${shell.title}`}>
            <Trash2 size={13} aria-hidden="true" /> Remove
          </Button>
        )}
        <Button size="sm" onClick={() => copyCommand(shell)} aria-label={`Copy the command of ${shell.title}`}>
          <Copy size={13} aria-hidden="true" /> Copy command
        </Button>
      </div>
    </Card>
  );
}

export function RunView() {
  const slug = useApp((s) => s.slug)!;
  const { data } = useShells(slug);
  const shells = sortShells(data ?? []);
  const running = shells.filter((s) => s.status === "running").length;
  return (
    <div className="view">
      <PageHeader
        title="Run & preview"
        subtitle={data ? `${running} running, ${shells.length - running} ended` : undefined}
        actions={
          <Button size="lg" onClick={() => void clearShells(slug)} disabled={shells.length === running} title="Remove every shell that has ended from the list">
            <Eraser size={14} aria-hidden="true" /> Clear ended
          </Button>
        }
      />
      <div className="view-body wide pg-stack">
        <section aria-labelledby="run-processes">
          <h2 id="run-processes" className="pg-section">
            Processes
          </h2>
          {shells.length === 0 ? (
            <EmptyCard
              title={data ? "No shells yet" : "Loading shells…"}
              body="Shells Claude starts in the background show up here while they run: dev servers, Metro, workers, databases and emulators. Hivemind can stop them but doesn't start them."
            />
          ) : (
            <ul className="pg-grid" aria-label="Processes">
              {shells.map((s) => (
                <ProcessCard key={s.id} slug={slug} shell={s} />
              ))}
            </ul>
          )}
        </section>
        <div className="pg-grid">
          <EmptyCard title="Tests" body="No test runner is connected to the desktop yet." />
          <EmptyCard title="Preview" body="Preview isn't available yet." />
        </div>
      </div>
    </div>
  );
}
