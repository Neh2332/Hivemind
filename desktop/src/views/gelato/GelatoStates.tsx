import { type ReactNode, useId } from "react";
import { EmptyState } from "@/components/EmptyState";
import { IconGelato } from "@/components/icons";
import { PageHeader } from "@/components/shell/PageHeader";
import { emit } from "@/lib/bus";
import { goToView } from "@/lib/focus";
import { confirm } from "@/lib/dialogs";
import { type GelatoStation, type Look, runSetup, setupPresent, useGelatoSkills } from "@/lib/gelato";
import { errorText } from "@/lib/toast";
import { setToolEnabled } from "@/lib/toolkit";
import { useApp, type ViewId } from "@/store";
import { SegmentedControl, type SegmentOption, StatusPill, type PillStatus } from "@/ui";
import { viewMeta } from "../registry";
import "./Gelato.css";

const PILL: Record<Look["state"], PillStatus> = { ok: "done", warn: "waiting", fail: "failed", info: "queued", idle: "draft" };

export function GelatoStatus({ look }: { look: Look }) {
  return <StatusPill status={PILL[look.state]} label={
        <>
          <span aria-hidden="true">{look.symbol}</span> {look.word}
        </>
      } />;
}

const TABS: SegmentOption<ViewId>[] = [
  { value: "gelato", label: "Overview" },
  { value: "gelato-area", label: "Dashboards" },
  { value: "gelato-drafts", label: "Drafts" },
  { value: "gelato-skills", label: "Skills" },
];

export function GelatoTabs() {
  const view = useApp((s) => s.view);
  return (
    <div className="view-tabs">
      <SegmentedControl<ViewId> label="Gelato Connect sections" value={view} onChange={goToView} options={TABS} />
    </div>
  );
}

export const openClaude = () => emit("terminal:focus");

function GelatoPage({ children }: { children: ReactNode }) {
  const view = useApp((s) => s.view);
  return (
    <div className="view gelato-view">
      <PageHeader title={viewMeta(view).title} />
      <div className="view-body">{children}</div>
    </div>
  );
}

export function GelatoOff() {
  const slug = useApp((s) => s.slug);
  const setToolsOpen = useApp((s) => s.setToolsOpen);
  return (
    <GelatoPage>
      <EmptyState
        icon={<IconGelato />}
        title="Gelato is off in this workspace."
        body="Turn it on to see the Gelato Connect session, dashboards and drafts here. The Environment and tools drawer lists every tool in this workspace."
        action={{ label: "Turn on", onClick: () => void (slug && setToolEnabled(slug, "gelato", true)) }}
        secondary={{ label: "Open Environment and tools", onClick: () => setToolsOpen(true) }}
      />
    </GelatoPage>
  );
}

export function GelatoWaiting({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <GelatoPage>
      {error ? (
        <div role="alert">
          <EmptyState title="Couldn't check whether Gelato is on." body={errorText(error)} action={{ label: "Try again", onClick: retry }} />
        </div>
      ) : (
        <p className="muted" aria-busy="true">
          Loading Gelato…
        </p>
      )}
    </GelatoPage>
  );
}

export async function startSetup(slug: string) {
  const ok = await confirm({
    title: "Run Gelato setup?",
    body: "Hivemind types a request into Claude to install or update the Gelato Connect skills with the gelato-connect-setup skill. Restart Claude when it finishes.",
    confirmLabel: "Run setup",
  });
  if (ok) await runSetup(slug);
}

interface SetupNeededProps {
  plugin: Pick<GelatoStation["plugin"], "installed" | "enabled">;
  quiet?: boolean;
  problem?: string;
  step?: ReactNode;
  action?: ReactNode;
}

export function GelatoSetupNeeded({ plugin, quiet, problem, step, action }: SetupNeededProps) {
  const slug = useApp((s) => s.slug);
  const titleId = useId();
  const installed = plugin.installed;
  const { data: skills } = useGelatoSkills(installed ? null : slug);
  if (!slug || (installed && plugin.enabled !== "off")) return null;
  const setup = !installed && setupPresent(skills);
  return (
    <section className="hv-empty gelato-setup" aria-labelledby={titleId}>
      <span className="hv-empty-icon" aria-hidden="true">
        <IconGelato />
      </span>
      <h2 id={titleId}>{installed ? "Gelato is installed but turned off in Claude's plugin settings." : "Gelato isn't installed for this Claude account."}</h2>
      {problem && <p className="gelato-text muted">{problem}</p>}
      <ol className="gelato-steps">
        {installed ? (
          <li>Type /plugin and enable gelato-connect-apis.</li>
        ) : (
          <>
            <li>In the Claude panel, type /plugin and install gelato-connect-apis from the gelato-connect marketplace.</li>
            <li>Or press Run Gelato setup if the setup plugin is installed.</li>
            {step}
          </>
        )}
      </ol>
      <div className="hv-empty-actions">
        <button type="button" className={quiet ? "btn" : "btn primary"} title="Open Claude (Ctrl+`)" onClick={openClaude}>
          Open Claude
        </button>
        {setup && (
          <button type="button" className="btn" onClick={() => void startSetup(slug)}>
            Run Gelato setup…
          </button>
        )}
        {!installed && action}
        {!installed && (
          <button type="button" className="btn" onClick={() => void setToolEnabled(slug, "gelato", false)}>
            Hide Gelato here
          </button>
        )}
      </div>
    </section>
  );
}
