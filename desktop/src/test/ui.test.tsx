import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Switch } from "@/components/Switch";
import type { DiffLine } from "@/components/DiffView";
import {
  AgentRow,
  ApprovalCard,
  Button,
  Card,
  DiffHunk,
  LogoSearchButton,
  PlanStep,
  SegmentedControl,
  SegmentedTabs,
  SessionPill,
  StatTile,
  StatusPill,
} from "@/ui";
import { axeViolations } from "./a11y";

afterEach(cleanup);

const clean = async (node: Element) => expect((await axeViolations(node)).map((v) => v.id)).toEqual([]);

describe("Button", () => {
  it("renders variants and sizes as classes on a real button", () => {
    render(
      <>
        <Button variant="primary" size="lg">Approve</Button>
        <Button>Deny</Button>
        <Button variant="invert" size="sm">Open</Button>
        <Button disabled>Merge</Button>
      </>,
    );
    const approve = screen.getByRole("button", { name: "Approve" });
    expect(approve.className).toContain("hm-btn--primary");
    expect(approve.className).toContain("hm-btn--lg");
    expect(screen.getByRole("button", { name: "Deny" }).className).toContain("hm-btn--ghost hm-btn--md");
    expect(screen.getByRole("button", { name: "Open" }).className).toContain("hm-btn--invert hm-btn--sm");
    expect((screen.getByRole("button", { name: "Merge" }) as HTMLButtonElement).disabled).toBe(true);
    expect(approve.getAttribute("type")).toBe("button");
  });

  it("calls onClick but not when disabled", () => {
    const onClick = vi.fn();
    render(
      <>
        <Button onClick={onClick}>Go</Button>
        <Button onClick={onClick} disabled>Stop</Button>
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("passes axe", async () => {
    const { container } = render(
      <>
        <Button variant="primary">Approve</Button>
        <Button disabled>Merge</Button>
      </>,
    );
    await clean(container);
  });
});

describe("StatusPill", () => {
  it("always shows a word and maps each state to a tone", () => {
    render(
      <>
        <StatusPill status="working" />
        <StatusPill status="connected" />
        <StatusPill status="needs-you" />
        <StatusPill status="done" />
        <StatusPill status="queued" />
        <StatusPill status="failed" label="422" />
      </>,
    );
    expect(screen.getByText("Working").className).toContain("hm-pill--run");
    expect(screen.getByText("Connected").className).toContain("hm-pill--run");
    expect(screen.getByText("Needs you").className).toContain("hm-pill--wait");
    expect(screen.getByText("Done").className).toContain("hm-pill--neutral");
    expect(screen.getByText("Queued").className).toContain("hm-pill--neutral");
    expect(screen.getByText("422").className).toContain("hm-pill--bad");
  });

  it("draws the dot only for live states and hides it from assistive tech", () => {
    const { container } = render(
      <>
        <StatusPill status="working" />
        <StatusPill status="done" />
      </>,
    );
    const dots = container.querySelectorAll(".hm-pill-dot");
    expect(dots).toHaveLength(1);
    expect(dots[0].getAttribute("aria-hidden")).toBe("true");
  });

  it("passes axe", async () => {
    const { container } = render(<StatusPill status="waiting" />);
    await clean(container);
  });
});

describe("SegmentedControl", () => {
  const options = [
    { value: "all", label: "All", count: 5 },
    { value: "working", label: "Working", count: 2 },
    { value: "done", label: "Done" },
  ];

  function Harness({ onChange }: { onChange?: (v: string) => void }) {
    const [value, setValue] = useState("all");
    return (
      <SegmentedControl
        label="Filter"
        options={options}
        value={value}
        onChange={(v) => {
          setValue(v);
          onChange?.(v);
        }}
      />
    );
  }

  it("is a tablist of tabs with aria-selected and counts", () => {
    render(<Harness />);
    expect(screen.getByRole("tablist", { name: "Filter" })).toBeTruthy();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(tabs[0].textContent).toBe("All5");
  });

  it("keeps one tab stop and moves with the arrow keys, wrapping around", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const tabs = () => screen.getAllByRole("tab");
    expect(tabs().map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    tabs()[0].focus();
    fireEvent.keyDown(tabs()[0], { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("working");
    expect(document.activeElement).toBe(tabs()[1]);
    expect(tabs().map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
    fireEvent.keyDown(tabs()[1], { key: "ArrowLeft" });
    fireEvent.keyDown(tabs()[0], { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("done");
    expect(tabs()[2].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tabs()[2], { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith("all");
  });

  it("jumps to the first and last tab with Home and End", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const tabs = () => screen.getAllByRole("tab");
    fireEvent.keyDown(tabs()[0], { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith("done");
    expect(document.activeElement).toBe(tabs()[2]);
    fireEvent.keyDown(tabs()[2], { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith("all");
    expect(document.activeElement).toBe(tabs()[0]);
  });

  it("selects on click and ignores other keys", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.keyDown(screen.getAllByRole("tab")[0], { key: "a" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: /Done/ }));
    expect(onChange).toHaveBeenCalledWith("done");
  });

  it("supports the compact and yellow variants", () => {
    render(<SegmentedControl label="Mode" options={options} value="all" onChange={() => undefined} compact yellow />);
    const list = screen.getByRole("tablist");
    expect(list.className).toContain("hm-seg--compact");
    expect(list.className).toContain("hm-seg--yellow");
  });

  it("passes axe", async () => {
    const { container } = render(<Harness />);
    await clean(container);
  });

  function RadioHarness({ onChange }: { onChange?: (v: string) => void }) {
    const [value, setValue] = useState("all");
    return (
      <SegmentedControl
        kind="radio"
        label="Choice"
        options={options}
        value={value}
        onChange={(v) => {
          setValue(v);
          onChange?.(v);
        }}
      />
    );
  }

  it("radio kind is a radiogroup of radios with aria-checked and the same keys", () => {
    const onChange = vi.fn();
    render(<RadioHarness onChange={onChange} />);
    expect(screen.getByRole("radiogroup", { name: "Choice" })).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
    const radios = () => screen.getAllByRole("radio");
    expect(radios().map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(radios().every((r) => !r.hasAttribute("aria-selected"))).toBe(true);
    expect(radios().map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    radios()[0].focus();
    fireEvent.keyDown(radios()[0], { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("done");
    expect(document.activeElement).toBe(radios()[2]);
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, -1, 0]);
    fireEvent.keyDown(radios()[2], { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("all");
    fireEvent.keyDown(radios()[0], { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith("done");
    fireEvent.keyDown(radios()[2], { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith("all");
    expect(document.activeElement).toBe(radios()[0]);
  });

  it("radio kind passes axe", async () => {
    const { container } = render(<RadioHarness />);
    await clean(container);
  });

  it("idBase links each tab to its panel id", async () => {
    const { container } = render(
      <>
        <SegmentedControl label="Filter" options={options} value="working" onChange={() => undefined} idBase="x" />
        <div role="tabpanel" id="x-panel" aria-labelledby="x-tab-working" />
      </>,
    );
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.id)).toEqual(["x-tab-all", "x-tab-working", "x-tab-done"]);
    expect(tabs.every((t) => t.getAttribute("aria-controls") === "x-panel")).toBe(true);
    await clean(container);
  });

  it("ignores arrow keys with Alt, Ctrl or Meta", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const tab = screen.getAllByRole("tab")[0];
    fireEvent.keyDown(tab, { key: "ArrowRight", altKey: true });
    fireEvent.keyDown(tab, { key: "ArrowRight", ctrlKey: true });
    fireEvent.keyDown(tab, { key: "ArrowRight", metaKey: true });
    fireEvent.keyDown(tab, { key: "End", ctrlKey: true });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("the track wraps instead of overflowing", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "SegmentedControl.css"), "utf8");
    const block = /\.hm-seg\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(block).toMatch(/flex-wrap:\s*wrap/);
    expect(block).toMatch(/max-width:\s*100%/);
  });

  it("the track is bg-000 inside a card or the task drawer", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "SegmentedControl.css"), "utf8");
    const block = /:is\(\.hm-card, #task-drawer\) \.hm-seg\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(block).toMatch(/background:\s*var\(--bg-000\)/);
  });
});

describe("SegmentedTabs", () => {
  const options = [
    { value: "a", label: "Alpha" },
    { value: "b", label: "Beta" },
  ];

  function Harness({ panelClassName }: { panelClassName?: string }) {
    const [value, setValue] = useState("a");
    return (
      <SegmentedTabs label="Sections" options={options} value={value} onChange={setValue} panelClassName={panelClassName}>
        <p>{value === "a" ? "Alpha body" : "Beta body"}</p>
      </SegmentedTabs>
    );
  }

  it("renders a tabpanel labelled by the selected tab and swaps its content", () => {
    render(<Harness />);
    const panel = screen.getByRole("tabpanel");
    const selected = screen.getByRole("tab", { name: "Alpha" });
    expect(selected.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(selected.id);
    expect(panel.textContent).toBe("Alpha body");
    fireEvent.click(screen.getByRole("tab", { name: "Beta" }));
    const next = screen.getByRole("tabpanel");
    expect(next.getAttribute("aria-labelledby")).toBe(screen.getByRole("tab", { name: "Beta" }).id);
    expect(next.textContent).toBe("Beta body");
  });

  it("passes panelClassName to the panel", () => {
    render(<Harness panelClassName="my-panel" />);
    expect(screen.getByRole("tabpanel").className).toBe("my-panel");
  });

  it("passes axe", async () => {
    const { container } = render(<Harness />);
    await clean(container);
  });
});

describe("Card", () => {
  it("applies each variant class and the small radius", () => {
    const { container } = render(
      <>
        <Card>a</Card>
        <Card variant="selected">b</Card>
        <Card variant="attention">c</Card>
        <Card variant="failure">d</Card>
        <Card variant="outline" small>e</Card>
      </>,
    );
    const cards = [...container.querySelectorAll(".hm-card")];
    expect(cards.map((c) => c.className)).toEqual([
      "hm-card",
      "hm-card hm-card--selected",
      "hm-card hm-card--attention",
      "hm-card hm-card--failure",
      "hm-card hm-card--outline hm-card--small",
    ]);
  });

  it("renders as another element and passes axe", async () => {
    const { container } = render(
      <Card as="section" aria-label="Plan">
        content
      </Card>,
    );
    expect(container.querySelector("section.hm-card")).toBeTruthy();
    await clean(container);
  });
});

describe("StatTile", () => {
  it("shows label, serif number and caption", () => {
    render(<StatTile label="Today" value="$5.10" caption="of $20.00 limit" />);
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("$5.10").className).toContain("hm-stat-value");
    expect(screen.getByText("of $20.00 limit")).toBeTruthy();
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("reuses Meter for the progress bar", () => {
    render(<StatTile label="Plan" value="33%" progress={{ value: 1, max: 3, label: "Plan progress" }} />);
    const meter = screen.getByRole("meter", { name: "Plan progress" });
    expect(meter.getAttribute("aria-valuenow")).toBe("1");
    expect(meter.getAttribute("aria-valuemax")).toBe("3");
    expect(meter.getAttribute("aria-valuetext")).toBe("33%");
  });

  it("turns a failing count red and can be a link", () => {
    render(<StatTile label="Failing tests" value="2" failing href="#tests" />);
    expect(screen.getByText("2").className).toContain("is-failing");
    expect(screen.getByRole("link").getAttribute("href")).toBe("#tests");
  });

  it("renders a button that calls onOpen", () => {
    const onOpen = vi.fn();
    render(<StatTile label="Pull requests" value={3} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: /Pull requests/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("passes axe", async () => {
    const { container } = render(
      <>
        <StatTile label="Plan" value="33%" progress={{ value: 1, max: 3 }} caption="Ship auth v2" href="#plan" />
        <StatTile label="Today" value="$5.10" />
      </>,
    );
    await clean(container);
  });
});

describe("Switch", () => {
  it("is a role=switch button with the new 44 by 26 track", () => {
    const onChange = vi.fn();
    const { container } = render(<Switch checked={false} onChange={onChange} label="Skills" description="Load skills" />);
    const sw = screen.getByRole("switch", { name: "Skills" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(sw.getAttribute("aria-describedby")).toBeTruthy();
    expect(container.querySelector(".hv-track")).toBeTruthy();
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("is locked when disabled and passes axe", async () => {
    const onChange = vi.fn();
    const { container } = render(<Switch checked label="Hooks" onChange={onChange} disabled />);
    const sw = screen.getByRole("switch") as HTMLButtonElement;
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(sw.disabled).toBe(true);
    fireEvent.click(sw);
    expect(onChange).not.toHaveBeenCalled();
    await clean(container);
  });
});

describe("AgentRow", () => {
  it("shows initials, name, task and the status word", () => {
    render(<AgentRow name="test-runner" task="Waiting on your approval" status="waiting" />);
    expect(screen.getByText("TR")).toBeTruthy();
    expect(screen.getByText("test-runner")).toBeTruthy();
    expect(screen.getByText("Waiting on your approval")).toBeTruthy();
    expect(screen.getByText("Waiting").className).toContain("is-waiting");
  });

  it("marks working and waiting avatars active and others idle", () => {
    const { container } = render(
      <>
        <AgentRow name="Manager" status="working" />
        <AgentRow name="api-worker" status="waiting" />
        <AgentRow name="ui-worker" status="done" />
        <AgentRow name="docs-worker" status="queued" />
      </>,
    );
    const avatars = [...container.querySelectorAll(".hm-agent-avatar")].map((a) => a.classList.contains("is-active"));
    expect(avatars).toEqual([true, true, false, false]);
  });

  it("reports selection with aria-pressed and calls onSelect", () => {
    const onSelect = vi.fn();
    render(
      <>
        <AgentRow name="Manager" status="working" selected onSelect={onSelect} />
        <AgentRow name="ui-worker" status="done" onSelect={onSelect} />
      </>,
    );
    const rows = screen.getAllByRole("button");
    expect(rows.map((r) => r.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    fireEvent.click(rows[1]);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("shows a custom status word in place of the default", () => {
    render(<AgentRow name="Manager" status="queued" label="Idle" />);
    expect(screen.getByText("Idle")).toBeTruthy();
    expect(screen.queryByText("Queued")).toBeNull();
  });

  it("shows the Idle word", () => {
    const { container } = render(<AgentRow name="Manager" status="idle" />);
    expect(screen.getByText("Idle")).toBeTruthy();
    expect(container.querySelector(".hm-agent")!.getAttribute("data-status")).toBe("idle");
  });

  it("working dot pulses", () => {
    const { container } = render(
      <>
        <AgentRow name="Manager" status="working" />
        <AgentRow name="ui-worker" status="waiting" />
      </>,
    );
    expect([...container.querySelectorAll(".hm-agent-dot")].map((d) => d.classList.contains("hm-pulse"))).toEqual([true, false]);
  });

  it("passes axe", async () => {
    const { container } = render(<AgentRow name="Manager" task="Coordinating 4 workers" status="working" selected />);
    await clean(container);
  });
});

describe("PlanStep", () => {
  it("is a toggle button, pressed only when done, with a state word for assistive tech", () => {
    render(
      <>
        <PlanStep text="Login form" state="done" owner="ui-worker" />
        <PlanStep text="Redis adapter" state="active" note="2 type errors" owner="api-worker" />
        <PlanStep text="Migration" state="waiting" note="needs approval" />
        <PlanStep text="Ship" state="todo" owner="Manager" />
      </>,
    );
    const steps = screen.getAllByRole("button");
    expect(steps.map((s) => s.getAttribute("aria-pressed"))).toEqual(["true", "false", "false", "false"]);
    expect(steps[0].textContent).toContain("Done");
    expect(steps[1].textContent).toContain("In progress");
    expect(steps[2].textContent).toContain("Waiting on you");
    expect(steps[3].textContent).toContain("To do");
  });

  it("draws a tick only on done and a solid note pill only when waiting", () => {
    const { container } = render(
      <>
        <PlanStep text="a" state="done" />
        <PlanStep text="b" state="waiting" note="needs approval" />
        <PlanStep text="c" state="active" note="2 type errors" />
      </>,
    );
    expect(container.querySelectorAll(".hm-step-box svg")).toHaveLength(1);
    expect(screen.getByText("needs approval").className).toContain("is-waiting");
    expect(screen.getByText("2 type errors").className).not.toContain("is-waiting");
  });

  it("readOnly renders plain text with no button", () => {
    const { container } = render(<PlanStep text="Login form" state="done" readOnly />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.querySelector(".hm-step")?.textContent).toContain("Login form");
    expect(container.querySelector(".hm-step")?.textContent).toContain("Done");
  });

  it("calls onToggle and passes axe", async () => {
    const onToggle = vi.fn();
    const { container } = render(<PlanStep text="Ship" state="todo" owner="Manager" onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onToggle).toHaveBeenCalledTimes(1);
    await clean(container);
  });
});

describe("ApprovalCard", () => {
  it("shows the ask, the command and calls back from both actions", () => {
    const onApprove = vi.fn();
    const onSecondary = vi.fn();
    render(
      <ApprovalCard
        title="test-runner would like to migrate staging"
        command="pnpm db:migrate --env staging"
        onApprove={onApprove}
        secondaryLabel="View session"
        onSecondary={onSecondary}
      />,
    );
    const card = screen.getByRole("region", { name: "test-runner would like to migrate staging" });
    expect(card.className).toContain("hm-card--attention");
    expect(screen.getByText("pnpm db:migrate --env staging").tagName).toBe("CODE");
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    fireEvent.click(screen.getByRole("button", { name: "View session" }));
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onSecondary).toHaveBeenCalledTimes(1);
  });

  it("hides the secondary button without a callback and supports the well", () => {
    render(<ApprovalCard title="Run it" command="ls" well onApprove={() => undefined} />);
    expect(screen.queryByRole("button", { name: "Deny" })).toBeNull();
    expect(screen.getByText("ls").className).toContain("is-well");
  });

  it("passes axe", async () => {
    const { container } = render(<ApprovalCard title="Run it" command="ls" onApprove={() => undefined} onSecondary={() => undefined} />);
    await clean(container);
  });
});

describe("DiffHunk", () => {
  const lines: DiffLine[] = [
    { kind: "hunk", text: "@@ -11,3 +11,4 @@" },
    { kind: "ctx", text: "import { log } from './log'", a: 11, b: 11 },
    { kind: "del", text: "const store = new MemoryStore()", a: 12 },
    { kind: "add", text: "const store = createStore()", b: 12 },
    { kind: "add", text: "const TTL = 60", b: 13 },
  ];

  it("renders numbered lines with a sign and a spoken change word, skipping the hunk marker", () => {
    const { container } = render(<DiffHunk range="@@ 11,4 @@" lines={lines} />);
    const rows = [...container.querySelectorAll(".hm-hunk-line")];
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.className.replace("hm-hunk-line ", ""))).toEqual(["is-ctx", "is-del", "is-add", "is-add"]);
    expect(rows[1].querySelector(".hm-hunk-no")!.textContent).toBe("12");
    expect(rows[1].querySelector(".sr-only")!.textContent).toBe(" removed");
    expect(rows[2].querySelector(".sr-only")!.textContent).toBe(" added");
    expect(rows[3].querySelector(".hm-hunk-no")!.textContent).toBe("13");
  });

  it("offers Reject and Accept in the header", () => {
    const onAccept = vi.fn();
    const onReject = vi.fn();
    render(<DiffHunk range="@@ 11,4 @@" lines={lines} onAccept={onAccept} onReject={onReject} />);
    fireEvent.click(screen.getByRole("button", { name: /^Accept/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Reject/ }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onReject).toHaveBeenCalledTimes(1);
  });

  it("shows no Accept or Reject when no handler is given", () => {
    render(<DiffHunk range="@@ 11,4 @@" lines={lines} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("adds a comment button per numbered line and renders below content", () => {
    const onComment = vi.fn();
    const { container } = render(<DiffHunk range="@@ 11,4 @@" lines={lines} onComment={onComment} below={(l) => (l.kind === "del" ? <p>thread on old line</p> : null)} />);
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(4);
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Comment on line 11", "Comment on removed line 12", "Comment on line 12", "Comment on line 13"]);
    fireEvent.click(buttons[1]);
    expect(onComment).toHaveBeenCalledWith(lines[2]);
    expect(container.querySelectorAll(".hm-hunk-below")).toHaveLength(1);
    expect(screen.getByText("thread on old line")).toBeTruthy();
  });

  it("after a decision shows the word plus Undo and dims the lines", () => {
    const onUndo = vi.fn();
    const { container, rerender } = render(<DiffHunk range="@@ 1 @@" lines={lines} decision="accepted" onUndo={onUndo} />);
    expect(screen.getByText("Accepted").className).toContain("is-accepted");
    expect(screen.queryByRole("button", { name: /^Accept/ })).toBeNull();
    expect(container.querySelector(".hm-hunk-lines")!.className).toContain("is-decided");
    fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    rerender(<DiffHunk range="@@ 1 @@" lines={lines} decision="rejected" onUndo={onUndo} />);
    expect(screen.getByText("Rejected").className).not.toContain("is-accepted");
  });

  it("passes axe", async () => {
    const { container } = render(
      <>
        <DiffHunk range="@@ 11,4 @@" lines={lines} onAccept={() => undefined} onReject={() => undefined} />
        <DiffHunk range="@@ 40,2 @@" lines={lines} decision="rejected" onUndo={() => undefined} />
      </>,
    );
    await clean(container);
  });
});

describe("LogoSearchButton", () => {
  it("is a button named for search with the shortcut hint, and calls onClick", () => {
    const onClick = vi.fn();
    const { container } = render(<LogoSearchButton onClick={onClick} />);
    const button = screen.getByRole("button", { name: "Search anything" });
    expect(button.getAttribute("aria-keyshortcuts")).toMatch(/^(Meta|Control)\+K$/);
    expect(button.textContent).toMatch(/Search anything(⌘K|Ctrl K)/);
    expect(container.querySelector(".hm-logo-hex svg")).toBeTruthy();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("passes axe", async () => {
    const { container } = render(<LogoSearchButton onClick={() => undefined} />);
    await clean(container);
  });
});

describe("SessionPill", () => {
  it("shows the label, a status word for assistive tech and aria-pressed", () => {
    const onSelect = vi.fn();
    render(
      <>
        <SessionPill label="Manager" active busy onSelect={onSelect} />
        <SessionPill label="api-worker" />
      </>,
    );
    const pills = screen.getAllByRole("button");
    expect(pills.map((p) => p.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    expect(pills[0].textContent).toContain("working");
    expect(pills[1].textContent).toContain("idle");
    expect(pills[0].querySelector(".hm-session-dot")!.className).toContain("is-busy");
    fireEvent.click(pills[0]);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("works as a tab with a custom status word and drops aria-pressed", async () => {
    const { container } = render(
      <div role="tablist" aria-label="Sessions">
        <SessionPill role="tab" aria-selected label="Claude" active busy status="running" />
        <SessionPill role="tab" aria-selected={false} tabIndex={-1} label="Shell" status="exited" />
      </div>,
    );
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.hasAttribute("aria-pressed"))).toEqual([false, false]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(tabs[0].textContent).toContain("running");
    expect(tabs[1].textContent).toContain("exited");
    await clean(container);
  });

  it("passes axe", async () => {
    const { container } = render(<SessionPill label="Manager" active busy />);
    await clean(container);
  });
});
