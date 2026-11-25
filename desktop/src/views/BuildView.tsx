import { PageHeader } from "@/components/shell/PageHeader";
import { Bot, Check, ClipboardList, GitPullRequestArrow, Hammer, Plus, Power, RotateCcw, SearchCheck, Wrench } from "lucide-react";
import { useEffect, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { Tabs } from "@/components/Tabs";
import { prompt, useDialogs } from "@/lib/dialogs";
import {
  AUTOPILOT_LOOK,
  BREAKER_LOOK,
  ISSUE_LOOK,
  lookOf,
  reportContext,
  resetAutopilot,
  setBeadStatus,
  startAutopilot,
  stopAutopilot,
  type StatusLook,
  useAutopilot,
  useBeads,
  useToolkit,
} from "@/lib/toolkit";
import type { Beads, BeadsIssue } from "@/lib/types";
import { BMAD_MISSING_HINT, askPlanFeature, buildNext, buildOne, seniorReview, sendPrompt, shipPr } from "@/lib/workflows";
import { useApp } from "@/store";
import "./BuildView.css";

type Tab = "ready" | "in_progress" | "blocked" | "all";

function Look({ look, label }: { look: StatusLook; label?: string }) {
  return (
    <span className={`badge ${look.tone}`}>
      {look.symbol} {label ? `${label} ${look.word}` : look.word}
    </span>
  );
}

function Workflows({ bmadReady, known }: { bmadReady: boolean; known: boolean }) {
  return (
    <section className="card build-card">
      <h2 className="section-title">Workflows</h2>
      <div className="row build-workflows">
        <button className="btn" onClick={() => void askPlanFeature(bmadReady)} title="Describe a feature; Claude writes the PRD and architecture and turns the stories into Beads issues">
          <ClipboardList size={14} /> Plan feature (BMAD)
        </button>
        <button className="btn primary" onClick={() => sendPrompt(buildNext())} title="Claude takes the top ready Beads issue and builds it">
          <Hammer size={14} /> Build next task
        </button>
        <button className="btn" onClick={() => sendPrompt(seniorReview())} title="Claude reviews this branch with the ponytail-review skill and fixes the findings">
          <SearchCheck size={14} /> Senior PR review
        </button>
        <button className="btn" onClick={() => sendPrompt(shipPr())} title="Claude runs the tests, commits, pushes and opens or updates the pull request">
          <GitPullRequestArrow size={14} /> Ship PR
        </button>
      </div>
      {known && !bmadReady && <span className="hint">Plan feature: {BMAD_MISSING_HINT}.</span>}
      <span className="hint">Each button types a prompt into the Claude tab. Push and pull request steps still ask for your approval.</span>
    </section>
  );
}

function AutopilotCard({ slug, beads }: { slug: string; beads: Beads | undefined }) {
  const { data: ap } = useAutopilot(slug);
  const [loops, setLoops] = useState(25);
  const [perHour, setPerHour] = useState(30);
  const [busy, setBusy] = useState(false);
  const noBeads = !!beads && !beads.available;

  useEffect(() => {
    if (!ap) return;
    setLoops(ap.max_loops);
    setPerHour(ap.max_per_hour);
  }, [ap?.max_loops, ap?.max_per_hour]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    await fn();
    setBusy(false);
  };

  const state = lookOf(AUTOPILOT_LOOK, ap?.state ?? "off");
  const breaker = lookOf(BREAKER_LOOK, ap?.breaker ?? "closed");
  const clamp = (v: number, max: number) => Math.min(max, Math.max(1, Math.round(v) || 1));

  return (
    <section className="card build-card" aria-label="Autopilot">
      <div className="row">
        <h2 className="section-title build-heading">
          <Bot size={12} aria-hidden="true" /> Autopilot
        </h2>
        {ap && (
          <span role="status">
            <span className="sr-only">Autopilot </span>
            <Look look={state} />
          </span>
        )}
        {ap && <Look look={breaker} label="breaker" />}
        <div className="grow" />
        {ap && ap.breaker !== "closed" && (
          <button className="btn sm" disabled={busy} onClick={() => void act(() => resetAutopilot(slug))} title="Close the breaker and zero the counters">
            <RotateCcw size={13} /> Reset
          </button>
        )}
        {ap && (
          <button
            className="btn sm"
            disabled={busy || (!ap.on && noBeads)}
            onClick={() => void act(() => (ap.on ? stopAutopilot(slug) : startAutopilot(slug, { max_loops: loops, max_per_hour: perHour })))}
            title={!ap.on && noBeads ? "Autopilot needs Beads" : ap.on ? "Stop after the current turn" : "Build ready Beads issues one after another in the Claude tab"}
          >
            <Power size={13} /> {ap.on ? "Turn off" : "Turn on"}
          </button>
        )}
      </div>
      {!ap ? (
        <div aria-busy="true">
          <span className="sr-only">Loading Autopilot…</span>
          <div className="spinner" />
        </div>
      ) : (
        <>
          <div className="build-stats">
            <span>
              Loops <b className="mono">{ap.loops} / {ap.max_loops}</b>
            </span>
            <span>
              Prompts this hour <b className="mono">{ap.sent_this_hour} / {ap.max_per_hour}</b>
            </span>
            {!ap.terminal && <span className="muted">The Claude tab is not running.</span>}
          </div>
          {ap.last_status && (
            <div className="hint selectable">
              Last status line: <span className="mono">{ap.last_status}</span>
            </div>
          )}
          {ap.last_reason && <div className="hint selectable">{ap.last_reason}</div>}
          {!ap.on && (
            <div className="row build-limits">
              <label className="row">
                Loop limit
                <input className="input" type="number" min={1} max={200} value={loops} onChange={(e) => setLoops(clamp(Number(e.target.value), 200))} />
              </label>
              <label className="row">
                Prompts per hour
                <input className="input" type="number" min={1} max={120} value={perHour} onChange={(e) => setPerHour(clamp(Number(e.target.value), 120))} />
              </label>
            </div>
          )}
          {noBeads && <div className="hint">Beads is not set up, so Autopilot has no backlog to work through. Install it from Tools.</div>}
          <span className="hint">Autopilot types the next prompt when Claude finishes a turn. It never approves, commits or pushes, and stops when the backlog is empty or progress stalls.</span>
        </>
      )}
    </section>
  );
}

function IssueRow({ slug, issue, selected, onSelect }: { slug: string; issue: BeadsIssue; selected: boolean; onSelect: () => void }) {
  const look = lookOf(ISSUE_LOOK, issue.status);
  const closed = issue.status === "closed";
  const name = `${issue.id} ${issue.title}`;
  const close = async () => {
    const reason = await prompt({
      title: `Close ${issue.id}?`,
      body: issue.title,
      confirmLabel: "Close issue",
      input: { label: "Reason", placeholder: "What changed" },
    });
    if (reason) await setBeadStatus(slug, issue.id, "close", reason);
  };
  return (
    <li className={`list-item bead-row ${selected ? "active" : ""}`} data-testid={`bead-${issue.id}`}>
      <button className="bead-select grow" aria-current={selected ? "true" : undefined} onClick={onSelect}>
        <span className="mono muted">{issue.id}</span>{" "}
        <span className="grow truncate" title={issue.title}>
          {issue.title}
        </span>
        {issue.priority !== null && <span className="badge">P{issue.priority}</span>}
        {issue.type && <span className="muted">{issue.type}</span>}
        <Look look={look} />
      </button>
      {!closed && (
        <>
          <button className="btn sm" aria-label={`Build this: ${name}`} onClick={() => sendPrompt(buildOne(issue.id, issue.title))}>
            <Hammer size={13} aria-hidden="true" /> Build this
          </button>
          <button className="btn sm ghost" aria-label={`Close ${name}`} onClick={() => void close()}>
            <Check size={13} aria-hidden="true" /> Close
          </button>
        </>
      )}
    </li>
  );
}

function BeadsPanel({ slug, beads, error, retry, bmadReady }: { slug: string; beads: Beads | undefined; error: unknown; retry: () => void; bmadReady: boolean }) {
  const [tab, setTab] = useState<Tab>("ready");
  const [sel, setSel] = useState<string | null>(null);
  const openNamed = useDialogs((s) => s.openNamed);
  const setToolsOpen = useApp((s) => s.setToolsOpen);

  const head = (
    <div className="row">
      <h2 className="section-title build-heading">Beads backlog</h2>
      {beads?.available && beads.initialized && (
        <span className="muted">
          closed {beads.counts.closed} of {beads.counts.total}
        </span>
      )}
      <div className="grow" />
      {beads?.available && beads.initialized && (
        <button className="btn sm" onClick={() => openNamed("new-bead")}>
          <Plus size={13} aria-hidden="true" /> New task
        </button>
      )}
    </div>
  );

  if (!beads) {
    return (
      <section className="card build-card">
        {head}
        {error ? (
          <div className="build-error" role="alert">
            <span>Couldn't load the backlog. Hivemind's server didn't answer; try again in a few seconds.</span>
            <button className="btn sm" onClick={retry}>
              Try again
            </button>
          </div>
        ) : (
          <div aria-busy="true">
            <span className="sr-only">Loading the backlog…</span>
            <div className="spinner" />
          </div>
        )}
      </section>
    );
  }

  if (!beads.available || !beads.initialized) {
    return (
      <section className="card build-card">
        {head}
        <EmptyState
          icon={<Wrench size={22} />}
          title={beads.available ? "Beads is not set up in this workspace yet" : "Beads is not installed"}
          body={beads.error || "Beads keeps the project backlog that Build next task and Autopilot work through."}
          secondary={{ label: "Open tools", onClick: () => setToolsOpen(true) }}
        />
      </section>
    );
  }

  const tabs: [Tab, string, number][] = [
    ["ready", "Ready", beads.ready.length],
    ["in_progress", "In progress", beads.counts.in_progress],
    ["blocked", "Blocked", beads.counts.blocked],
    ["all", "All", beads.counts.total],
  ];
  const rows = tab === "ready" ? beads.ready : tab === "all" ? beads.issues : beads.issues.filter((i) => i.status === tab);

  const select = (i: BeadsIssue) => {
    setSel(i.id);
    reportContext(slug, "issue", `${i.id} ${i.title}`);
  };

  return (
    <section className="card build-card">
      {head}
      <Tabs label="Issue status" className="build-tabs" value={tab} onChange={setTab} tabs={tabs.map(([key, label, n]): [Tab, string] => [key, `${label} (${n})`])}>
        {rows.length ? (
          <ul className="bead-list">
            {rows.map((i) => (
              <IssueRow key={i.id} slug={slug} issue={i} selected={sel === i.id} onSelect={() => select(i)} />
            ))}
          </ul>
        ) : tab === "ready" ? (
          <EmptyState title="Nothing is ready" body="Add a task or plan a feature." secondary={{ label: "Plan a feature…", onClick: () => void askPlanFeature(bmadReady) }} />
        ) : (
          <EmptyState title="No issues here" body="Issues with this status show up here." />
        )}
      </Tabs>
    </section>
  );
}

export function BuildView() {
  const slug = useApp((s) => s.slug)!;
  const setToolsOpen = useApp((s) => s.setToolsOpen);
  const { data: kit } = useToolkit(slug);
  const { data: beads, error, refetch } = useBeads(slug, true);
  const bmad = kit?.tools.find((t) => t.id === "bmad");

  return (
    <div className="view">
      <PageHeader
        title="Build"
        actions={
          <>
            <div className="grow" />
            <button className="btn" onClick={() => setToolsOpen(true)} title="Environment and tools status">
              <Wrench size={14} aria-hidden="true" /> Tools
            </button>
          </>
        }
      />
      <div className="view-body">
        <div className="build-body">
          <Workflows bmadReady={bmad?.state === "ready"} known={!!kit} />
          <AutopilotCard slug={slug} beads={beads} />
          <BeadsPanel slug={slug} beads={beads} error={error} retry={() => void refetch()} bmadReady={bmad?.state === "ready"} />
        </div>
      </div>
    </div>
  );
}
