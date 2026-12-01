import { useState, type CSSProperties, type ReactNode } from "react";
import { Switch } from "@/components/Switch";
import type { DiffLine } from "@/components/DiffView";
import * as icons from "@/components/icons";
import {
  AgentRow,
  ApprovalCard,
  Button,
  Card,
  DiffHunk,
  LogoSearchButton,
  PlanStep,
  SegmentedControl,
  SessionPill,
  StatTile,
  StatusPill,
  type PillStatus,
} from "@/ui";

const row: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-3)", alignItems: "center" };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      <h2 style={{ margin: 0, font: "var(--display-sm)" }}>{title}</h2>
      <div style={row}>{children}</div>
    </section>
  );
}

const PILLS: PillStatus[] = ["working", "running", "live", "connected", "waiting", "needs-you", "ready", "done", "queued", "paused", "draft", "in-review", "failed"];

const LINES: DiffLine[] = [
  { kind: "ctx", text: "import { logStoreError } from './log'", a: 11, b: 11 },
  { kind: "del", text: "const store = new MemoryStore()", a: 12 },
  { kind: "add", text: "const store = createStore(process.env.SESSION_DRIVER ?? 'memory')", b: 12 },
  { kind: "add", text: "const SESSION_TTL = 60 * 60 * 24 * 7", b: 13 },
];

const OPTIONS = [
  { value: "all", label: "All", count: 5 },
  { value: "working", label: "Working", count: 2 },
  { value: "done", label: "Done", count: 3 },
];

export function Gallery() {
  const [seg, setSeg] = useState("all");
  const [mode, setMode] = useState("ask");
  const [on, setOn] = useState(true);
  const [agent, setAgent] = useState("Manager");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-9)", padding: "var(--space-7) var(--space-9)", maxWidth: "var(--content-max)" }}>
      <h1 style={{ margin: 0, font: "var(--display-lg)", letterSpacing: "var(--display-lg-tracking)" }}>UI gallery</h1>

      <Section title="Button">
        <Button variant="primary" size="lg">Primary lg</Button>
        <Button variant="primary">Primary md</Button>
        <Button variant="primary" size="sm">Primary sm</Button>
        <Button size="lg">Ghost lg</Button>
        <Button>Ghost md</Button>
        <Button size="sm">Ghost sm</Button>
        <Button variant="invert" size="lg">Invert lg</Button>
        <Button variant="invert">Invert md</Button>
        <Button variant="invert" size="sm">Invert sm</Button>
        <Button disabled size="lg">Disabled lg</Button>
        <Button disabled>Disabled md</Button>
        <Button disabled size="sm">Disabled sm</Button>
      </Section>

      <Section title="StatusPill">
        {PILLS.map((p) => (
          <StatusPill key={p} status={p} />
        ))}
        <StatusPill status="failed" label="422" />
      </Section>

      <Section title="SegmentedControl">
        <SegmentedControl label="Filter" options={OPTIONS} value={seg} onChange={setSeg} />
        <SegmentedControl label="Compact filter" options={OPTIONS} value={seg} onChange={setSeg} compact />
        <SegmentedControl
          label="Mode"
          options={[
            { value: "ask", label: "Ask Manager" },
            { value: "search", label: "Search" },
          ]}
          value={mode}
          onChange={setMode}
          yellow
        />
      </Section>

      <Section title="Card">
        <Card style={{ width: 200 }}>Default</Card>
        <Card variant="selected" style={{ width: 200 }}>Selected</Card>
        <Card variant="attention" style={{ width: 200 }}>Attention</Card>
        <Card variant="failure" style={{ width: 200 }}>Failure</Card>
        <Card variant="outline" style={{ width: 200 }}>Outline</Card>
        <Card small style={{ width: 200 }}>Small radius</Card>
      </Section>

      <Section title="StatTile">
        <div style={{ width: 220 }}>
          <StatTile label="Plan" value="33%" progress={{ value: 1, max: 3 }} caption="Ship auth v2" href="#plan" />
        </div>
        <div style={{ width: 220 }}>
          <StatTile label="Today" value="$5.10" caption="of $20.00 limit" />
        </div>
        <div style={{ width: 220 }}>
          <StatTile label="Failing tests" value="2" caption="session.test.ts" failing />
        </div>
      </Section>

      <Section title="Switch">
        <div style={{ width: 360 }}>
          <Switch checked={on} onChange={setOn} label="Allow web search" description="Agents may search the web" />
          <Switch checked={false} onChange={() => undefined} label="Run hooks" description="Off" />
          <Switch checked onChange={() => undefined} label="Locked" description="Managed by policy" disabled />
        </div>
      </Section>

      <Section title="AgentRow">
        <Card small style={{ width: 400, padding: "var(--space-2)" }}>
          <AgentRow name="Manager" task="Coordinating 4 workers" status="working" selected={agent === "Manager"} onSelect={() => setAgent("Manager")} />
          <AgentRow name="test-runner" task="Waiting on your approval" status="waiting" selected={agent === "test-runner"} onSelect={() => setAgent("test-runner")} />
          <AgentRow name="ui-worker" task="Opened #141" status="done" selected={agent === "ui-worker"} onSelect={() => setAgent("ui-worker")} />
          <AgentRow name="docs-worker" task="Next in line" status="queued" />
          <AgentRow name="api-worker" task="Stopped by you" status="paused" />
        </Card>
      </Section>

      <Section title="PlanStep">
        <div style={{ width: 520 }}>
          <PlanStep text="Login form error states" state="done" owner="ui-worker" />
          <PlanStep text="Redis session adapter with TTL" state="active" note="2 type errors" owner="api-worker" />
          <PlanStep text="Sessions table migration" state="waiting" note="needs approval" owner="test-runner" />
          <PlanStep text="Ship behind AUTH_V2 flag" state="todo" owner="Manager" />
        </div>
      </Section>

      <Section title="ApprovalCard">
        <div style={{ width: 420 }}>
          <ApprovalCard
            title="test-runner would like to migrate staging"
            command="pnpm db:migrate --env staging"
            onApprove={() => undefined}
            secondaryLabel="View session"
            onSecondary={() => undefined}
          />
        </div>
        <div style={{ width: 420 }}>
          <ApprovalCard title="api-worker wants to run a command" command="rm -rf dist" well onApprove={() => undefined} onSecondary={() => undefined} />
        </div>
      </Section>

      <Section title="DiffHunk">
        <div style={{ width: 600 }}>
          <DiffHunk range="@@ 11,4 @@ imports and store" lines={LINES} onAccept={() => undefined} onReject={() => undefined} />
        </div>
        <div style={{ width: 600 }}>
          <DiffHunk range="@@ 40,2 @@ ttl" lines={LINES} decision="accepted" onUndo={() => undefined} />
        </div>
        <div style={{ width: 600 }}>
          <DiffHunk range="@@ 58,3 @@ cookies" lines={LINES} decision="rejected" onUndo={() => undefined} />
        </div>
      </Section>

      <Section title="LogoSearchButton">
        <div style={{ width: 232 }}>
          <LogoSearchButton onClick={() => undefined} />
        </div>
      </Section>

      <Section title="SessionPill">
        <SessionPill label="Manager" active busy />
        <SessionPill label="api-worker" busy />
        <SessionPill label="ui-worker" />
      </Section>

      <Section title="Icons">
        {Object.entries(icons)
          .filter(([name]) => name.startsWith("Icon"))
          .map(([name, Icon]) => (
            <span key={name} title={name} style={{ display: "inline-flex", flexDirection: "column", alignItems: "center", gap: "var(--space-1)", width: 88, color: "var(--ink-soft)", font: "var(--caption)" }}>
              <Icon size={16} />
              {name.slice(4)}
            </span>
          ))}
      </Section>
    </div>
  );
}
