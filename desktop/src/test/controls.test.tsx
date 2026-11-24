import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BeeAvatar } from "@/components/BeeAvatar";
import { Hex } from "@/components/Hex";
import { Meter } from "@/components/Meter";
import { Segmented } from "@/components/Segmented";
import { SplitView } from "@/components/SplitView";
import { Status } from "@/components/Status";
import { Switch } from "@/components/Switch";
import { AGENT_STATUS_TONE, STATUS_TONE } from "@/lib/format";
import { statusLook } from "@/lib/status";
import type { Agent } from "@/lib/types";
import { useApp } from "@/store";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const COMPONENTS = join(SRC, "components");
const HIVE_CSS = readFileSync(join(SRC, "styles", "hive.css"), "utf8");

afterEach(() => cleanup());

function Toggle({ description }: { description?: string }) {
  const [on, setOn] = useState(false);
  return <Switch checked={on} onChange={setOn} label="Glass" description={description} />;
}

describe("Switch", () => {
  it("is a native button with role switch and a toggling aria-checked", () => {
    render(<Toggle />);
    const sw = screen.getByRole("switch", { name: "Glass" });
    expect(sw.tagName).toBe("BUTTON");
    expect(sw.getAttribute("type")).toBe("button");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("false");
  });

  it("shows the label and the word On or Off", () => {
    render(<Toggle />);
    expect(screen.getByText("Glass")).toBeTruthy();
    expect(screen.getByText("Off")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByText("On")).toBeTruthy();
    expect(screen.queryByText("Off")).toBeNull();
  });

  it("describes the switch with its description", () => {
    render(<Toggle description="Blur behind panels" />);
    expect(screen.getByRole("switch", { name: "Glass", description: "Blur behind panels" })).toBeTruthy();
  });

  it("Switch has a visible label and a hint", () => {
    render(<Toggle description="Blur behind panels" />);
    const sw = screen.getByRole("switch", { name: "Glass", description: "Blur behind panels" });
    expect(sw.contains(screen.getByText("Glass"))).toBe(true);
    expect(sw.contains(screen.getByText("Blur behind panels"))).toBe(true);
    expect(sw.getAttribute("aria-describedby")).toBe(screen.getByText("Blur behind panels").id);
  });

  it("does not call onChange when disabled", () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} label="Glass" disabled />);
    fireEvent.click(screen.getByRole("switch"));
    expect(onChange).not.toHaveBeenCalled();
  });
});

const OPTIONS = [
  { value: "right", label: "Right" },
  { value: "bottom", label: "Bottom" },
  { value: "hidden", label: "Hidden" },
];

function Seg({ className }: { className?: string }) {
  const [value, setValue] = useState("right");
  return <Segmented options={OPTIONS} value={value} onChange={setValue} className={className} label="Panel" />;
}

describe("Segmented", () => {
  it("marks the selected button with aria-pressed and .active", () => {
    render(<Seg />);
    const right = screen.getByRole("button", { name: "Right" });
    expect(right.getAttribute("aria-pressed")).toBe("true");
    expect(right.classList.contains("active")).toBe(true);
    const bottom = screen.getByRole("button", { name: "Bottom" });
    expect(bottom.getAttribute("aria-pressed")).toBe("false");
    expect(bottom.classList.contains("active")).toBe(false);
  });

  it("selects on click and moves .active", () => {
    render(<Seg />);
    fireEvent.click(screen.getByRole("button", { name: "Hidden" }));
    expect(screen.getByRole("button", { name: "Hidden" }).classList.contains("active")).toBe(true);
    expect(screen.getByRole("button", { name: "Right" }).classList.contains("active")).toBe(false);
  });

  it("moves selection and focus with the arrow keys and wraps around", () => {
    render(<Seg />);
    const right = screen.getByRole("button", { name: "Right" });
    right.focus();
    fireEvent.keyDown(right, { key: "ArrowRight" });
    const bottom = screen.getByRole("button", { name: "Bottom" });
    expect(bottom.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(bottom);
    fireEvent.keyDown(bottom, { key: "ArrowLeft" });
    fireEvent.keyDown(right, { key: "ArrowLeft" });
    const hidden = screen.getByRole("button", { name: "Hidden" });
    expect(hidden.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(hidden);
    fireEvent.keyDown(hidden, { key: "ArrowRight" });
    expect(screen.getByRole("button", { name: "Right" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps only the selected button in the tab order", () => {
    render(<Seg />);
    expect(screen.getByRole("button", { name: "Right" }).tabIndex).toBe(0);
    expect(screen.getByRole("button", { name: "Bottom" }).tabIndex).toBe(-1);
  });

  it("adds the extra class to the group and keeps hv-seg", () => {
    render(<Seg className="is-quiet" />);
    const group = screen.getByRole("group", { name: "Panel" });
    expect(group.className).toBe("hv-seg is-quiet");
  });

  it("Segmented items are at least 24px (class check)", () => {
    render(<Seg className="is-quiet" />);
    expect(screen.getByRole("group", { name: "Panel" }).classList.contains("hv-seg")).toBe(true);
    for (const selector of [".hv-seg button {", ".hv-seg.is-quiet button {"]) {
      const body = HIVE_CSS.slice(HIVE_CSS.indexOf(selector), HIVE_CSS.indexOf("}", HIVE_CSS.indexOf(selector)));
      expect(body, selector).not.toMatch(/(^|[\s;{])height:/);
      expect(Number(/min-height: (\d+)px/.exec(body)?.[1]), selector).toBeGreaterThanOrEqual(24);
    }
  });
});

describe("3.2.2 on input", () => {
  it("Segmented and Switch never change the view", () => {
    for (const name of ["Segmented.tsx", "Switch.tsx"]) {
      const src = readFileSync(join(COMPONENTS, name), "utf8");
      expect(src, name).not.toMatch(/@\/store|setView|navigate|window\.open/);
    }
  });
});

describe("SplitView separator", () => {
  beforeEach(() => useApp.setState({ widths: {} }));

  const mount = () =>
    render(
      <SplitView id="t.sep" defaultWidth={360} min={200}>
        <div>side</div>
        <div>main</div>
      </SplitView>,
    );

  it("exposes its range", () => {
    mount();
    const bar = screen.getByRole("separator");
    expect(bar.getAttribute("aria-orientation")).toBe("vertical");
    expect(bar.getAttribute("aria-valuemin")).toBe("200");
    expect(bar.getAttribute("aria-valuemax")).toBe("920");
    expect(bar.getAttribute("aria-valuenow")).toBe("360");
    expect(bar.tabIndex).toBe(0);
  });

  it("SplitView separator moves with arrow keys", () => {
    mount();
    const bar = screen.getByRole("separator");
    fireEvent.keyDown(bar, { key: "ArrowRight" });
    expect(bar.getAttribute("aria-valuenow")).toBe("376");
    fireEvent.keyDown(bar, { key: "ArrowLeft" });
    fireEvent.keyDown(bar, { key: "ArrowLeft" });
    expect(bar.getAttribute("aria-valuenow")).toBe("344");
  });

  it("goes to the ends with Home and End and resets with Enter", () => {
    mount();
    const bar = screen.getByRole("separator");
    fireEvent.keyDown(bar, { key: "End" });
    expect(bar.getAttribute("aria-valuenow")).toBe("920");
    fireEvent.keyDown(bar, { key: "Home" });
    expect(bar.getAttribute("aria-valuenow")).toBe("200");
    fireEvent.keyDown(bar, { key: "Enter" });
    expect(useApp.getState().widths["t.sep"]).toBeUndefined();
    expect(bar.getAttribute("aria-valuenow")).toBe("360");
  });
});

describe("Status", () => {
  it("renders symbol and word for every task and agent status", () => {
    const cases: [string, "task" | "agent"][] = [
      ...Object.keys(STATUS_TONE).map((k): [string, "task"] => [k, "task"]),
      ...Object.keys(AGENT_STATUS_TONE).map((k): [string, "agent"] => [k, "agent"]),
    ];
    for (const [status, kind] of cases) {
      const { symbol, word } = statusLook(status, kind);
      const { container, unmount } = render(<Status status={status} kind={kind} />);
      expect(container.textContent, status).toBe(`${symbol} ${word}`);
      unmount();
    }
  });

  it("styles by tone and hides only the symbol from assistive tech", () => {
    const { container } = render(<Status status="needs you" kind="agent" />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toBe("hv-status is-waiting");
    expect(root.querySelector("[aria-hidden='true']")?.textContent).toBe("!");
    expect(screen.getByText(/Needs you/)).toBeTruthy();
  });
});

describe("Hex", () => {
  it("is labelled with the name and shows initials", () => {
    render(<Hex label="Front-end Developer" />);
    const hex = screen.getByRole("img", { name: "Front-end Developer" });
    expect(hex.textContent).toBe("FE");
    expect(hex.className).toBe("hv-hex is-idle");
  });

  it("maps tone and size to classes", () => {
    render(<Hex label="Reviewer" tone="waiting" size="sm" />);
    expect(screen.getByRole("img", { name: "Reviewer" }).className).toBe("hv-hex is-sm is-waiting");
  });

  it("renders the colour dot outside the clipped hexagon", () => {
    const { container } = render(<Hex label="Reviewer" dot="#f2615e" />);
    const dot = container.querySelector(".hv-hex-dot") as HTMLElement;
    expect(dot.style.background).toBeTruthy();
    expect(dot.parentElement?.className).toBe("hv-hex-wrap");
    expect(screen.getByRole("img", { name: "Reviewer" }).contains(dot)).toBe(false);
  });
});

function agent(over: Partial<Agent> = {}): Agent {
  return {
    id: "a1",
    name: "Back-end Developer",
    status: "working",
    kind: "team",
    variant: "",
    task: null,
    activity: "",
    last_ts: null,
    recent: [],
    runs_today: {},
    color: "red",
    running: true,
    paused: false,
    worker: false,
    model: "sonnet",
    description: "",
    agent_type: "",
    ...over,
  };
}

describe("BeeAvatar", () => {
  it("shows the agent's hex inside a status ring with the status word as title", () => {
    const { container } = render(<BeeAvatar agent={agent()} />);
    expect(screen.getByRole("img", { name: "Back-end Developer, Working" })).toBeTruthy();
    expect(screen.queryByRole("img", { name: "Back-end Developer" })).toBeNull();
    expect(container.querySelector(".hv-hex")!.textContent).toBe("BE");
    const ring = container.querySelector(".hv-ring") as HTMLElement;
    expect(ring.title).toBe("Working");
    expect(ring.classList.contains("is-full")).toBe(true);
    expect(container.querySelector(".hv-hex-dot")).toBeTruthy();
  });

  it("colours the ring by status", () => {
    const ring = (status: string) => {
      const { container, unmount } = render(<BeeAvatar agent={agent({ status })} />);
      const cls = (container.querySelector(".hv-ring") as HTMLElement).className;
      unmount();
      return cls;
    };
    expect(ring("done")).toContain("is-done");
    expect(ring("idle")).toContain("is-idle");
    expect(ring("blocked")).toContain("is-fail");
    expect(ring("needs you")).not.toMatch(/is-(done|idle|fail)/);
  });

  it("fills the hex solid when the agent needs you", () => {
    const { container } = render(<BeeAvatar agent={agent({ status: "needs you" })} />);
    expect(container.querySelector(".hv-hex")!.classList.contains("is-waiting")).toBe(true);
  });
});

describe("Meter", () => {
  it("exposes a meter with value, bounds and the text value", () => {
    render(<Meter value={30} max={120} label="Tokens today" />);
    const meter = screen.getByRole("meter", { name: "Tokens today" });
    expect(meter.getAttribute("aria-valuenow")).toBe("30");
    expect(meter.getAttribute("aria-valuemin")).toBe("0");
    expect(meter.getAttribute("aria-valuemax")).toBe("120");
    expect(screen.getByText("30 of 120")).toBeTruthy();
    expect((meter.firstElementChild as HTMLElement).style.width).toBe("25%");
  });

  it("clamps the value into the range", () => {
    render(<Meter value={500} max={100} label="Over" />);
    const meter = screen.getByRole("meter", { name: "Over" });
    expect(meter.getAttribute("aria-valuenow")).toBe("100");
    expect((meter.firstElementChild as HTMLElement).style.width).toBe("100%");
  });

  it("handles a zero max without NaN", () => {
    render(<Meter value={0} max={0} label="Empty" />);
    const meter = screen.getByRole("meter", { name: "Empty" });
    expect((meter.firstElementChild as HTMLElement).style.width).toBe("0%");
  });

  it("uses custom text and tone", () => {
    render(<Meter value={95} max={100} label="Daily" text="1.9M of 2.0M tokens" tone="fail" />);
    expect(screen.getByText("1.9M of 2.0M tokens")).toBeTruthy();
    expect(screen.getByRole("meter", { name: "Daily" }).className).toBe("hv-bar is-fail");
  });
});
