import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findClipped, fullText, OverflowTip } from "@/components/OverflowTip";
import { SplitView } from "@/components/SplitView";
import { useApp } from "@/store";

beforeEach(() => useApp.setState({ widths: {}, overflowTips: true }));
afterEach(cleanup);

function clippedBox(text: string, title?: string, scrollWidth = 300) {
  const box = document.createElement("div");
  box.textContent = text;
  if (title) box.title = title;
  box.style.overflow = "hidden";
  box.style.textOverflow = "ellipsis";
  box.style.whiteSpace = "nowrap";
  Object.defineProperty(box, "scrollWidth", { value: scrollWidth });
  Object.defineProperty(box, "clientWidth", { value: 80 });
  document.body.append(box);
  return box;
}

describe("SplitView", () => {
  const mount = () =>
    render(
      <SplitView id="t.one" defaultWidth={300}>
        <div>side</div>
        <div>main</div>
      </SplitView>,
    );

  it("starts at the default width and moves with the arrow keys", () => {
    mount();
    const bar = screen.getByRole("separator");
    expect(bar.getAttribute("aria-valuenow")).toBe("300");
    fireEvent.keyDown(bar, { key: "ArrowRight" });
    expect(useApp.getState().widths["t.one"]).toBe(316);
    fireEvent.keyDown(bar, { key: "ArrowLeft", shiftKey: true });
    expect(useApp.getState().widths["t.one"]).toBe(252);
  });

  it("never goes below the minimum, goes to it on Home and resets on Enter", () => {
    mount();
    const bar = screen.getByRole("separator");
    for (let i = 0; i < 20; i++) fireEvent.keyDown(bar, { key: "ArrowLeft", shiftKey: true });
    expect(useApp.getState().widths["t.one"]).toBe(200);
    fireEvent.keyDown(bar, { key: "Enter" });
    expect(useApp.getState().widths["t.one"]).toBeUndefined();
    fireEvent.keyDown(bar, { key: "Home" });
    expect(useApp.getState().widths["t.one"]).toBe(200);
  });

  it("follows a pointer drag and remembers the width", () => {
    mount();
    const bar = screen.getByRole("separator");
    fireEvent.pointerDown(bar, { pointerId: 1, clientX: 300 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 420 });
    expect(useApp.getState().widths["t.one"]).toBe(420);
    fireEvent.pointerUp(bar, { pointerId: 1 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 500 });
    expect(useApp.getState().widths["t.one"]).toBe(420);
  });

  it("restores a saved width", () => {
    useApp.setState({ widths: { "t.one": 410 } });
    mount();
    expect(screen.getByRole("separator").getAttribute("aria-valuenow")).toBe("410");
  });
});

describe("cut-off text tooltip", () => {
  it("finds a clipped element from a child and uses the nearest title", () => {
    const box = clippedBox("a/very/long/path/to/some/file.tsx", "old.ts → new.ts");
    const inner = document.createElement("span");
    inner.textContent = "x";
    box.append(inner);
    expect(findClipped(inner)).toBe(box);
    expect(fullText(box)).toBe("old.ts → new.ts");
    box.remove();
  });

  it("ignores text that fits", () => {
    const box = clippedBox("short", undefined, 40);
    expect(findClipped(box)).toBeNull();
    box.remove();
  });

  it("shows the full text after a short delay and hides on pointer down", async () => {
    const box = clippedBox("src/components/a/really/long/folder/name/File.tsx");
    render(<OverflowTip />);
    fireEvent.pointerOver(box, { clientX: 20, clientY: 20 });
    expect(screen.queryByRole("tooltip")).toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 320));
    });
    expect(screen.getByRole("tooltip").textContent).toBe("src/components/a/really/long/folder/name/File.tsx");
    fireEvent.pointerDown(box);
    expect(screen.queryByRole("tooltip")).toBeNull();
    box.remove();
  });

  it("takes over the native title while showing and gives it back", async () => {
    const box = clippedBox("some long text", "the title");
    render(<OverflowTip />);
    fireEvent.pointerOver(box, { clientX: 5, clientY: 5 });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 320));
    });
    expect(box.hasAttribute("title")).toBe(false);
    expect(screen.getByRole("tooltip").textContent).toBe("the title");
    fireEvent.pointerDown(box);
    expect(box.getAttribute("title")).toBe("the title");
    box.remove();
  });

  it("does nothing when switched off", async () => {
    useApp.setState({ overflowTips: false });
    const box = clippedBox("some long text");
    render(<OverflowTip />);
    fireEvent.pointerOver(box, { clientX: 5, clientY: 5 });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 320));
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
    box.remove();
  });
});
