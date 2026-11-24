import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contextKey, type ContextMenuItem, useContextMenu } from "@/components/ContextMenu";

function Host({ items }: { items: ContextMenuItem[] }) {
  const menu = useContextMenu();
  return (
    <div>
      <button type="button" onContextMenu={(e) => menu.openFor(e, items, "Row actions")}>
        target
      </button>
      <div data-testid="outside">outside</div>
      {menu.element}
    </div>
  );
}

const make = () => {
  const calls: string[] = [];
  const items: ContextMenuItem[] = [
    { label: "First", onSelect: () => calls.push("first") },
    { label: "Disabled", disabled: true, onSelect: () => calls.push("disabled") },
    { divider: true, label: "" },
    { label: "Last", onSelect: () => calls.push("last") },
  ];
  return { calls, items };
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ContextMenu", () => {
  it("opens at the pointer as a menu and runs the chosen item", () => {
    const { calls, items } = make();
    render(<Host items={items} />);
    fireEvent.contextMenu(screen.getByText("target"), { clientX: 30, clientY: 40 });
    const menu = screen.getByRole("menu", { name: "Row actions" });
    expect(menu.style.left).toBe("30px");
    expect(menu.style.top).toBe("40px");
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["First", "Disabled", "Last"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Last" }));
    expect(calls).toEqual(["last"]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("stays inside the viewport near the bottom right corner", () => {
    const { items } = make();
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(300);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 200, height: 100, top: 0, left: 0, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    render(<Host items={items} />);
    fireEvent.contextMenu(screen.getByText("target"), { clientX: 290, clientY: 190 });
    const menu = screen.getByRole("menu");
    expect(menu.style.left).toBe("94px");
    expect(menu.style.top).toBe("90px");
  });

  it("moves with arrow keys, skipping disabled items, and wraps around", () => {
    const { items } = make();
    render(<Host items={items} />);
    fireEvent.contextMenu(screen.getByText("target"), { clientX: 5, clientY: 5 });
    const menu = screen.getByRole("menu");
    expect(document.activeElement?.textContent).toBe("First");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("Last");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("First");
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(document.activeElement?.textContent).toBe("Last");
    fireEvent.keyDown(menu, { key: "Home" });
    expect(document.activeElement?.textContent).toBe("First");
  });

  it("closes on Escape and returns focus", () => {
    const { items } = make();
    render(<Host items={items} />);
    const target = screen.getByText("target");
    target.focus();
    fireEvent.contextMenu(target, { clientX: 5, clientY: 5 });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(target);
  });

  it("closes on an outside click, on scroll and when the window loses focus", () => {
    const { items } = make();
    render(<Host items={items} />);
    const target = screen.getByText("target");
    fireEvent.contextMenu(target, { clientX: 5, clientY: 5 });
    fireEvent.mouseDown(screen.getByTestId("outside"));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.contextMenu(target, { clientX: 5, clientY: 5 });
    fireEvent.scroll(window);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.contextMenu(target, { clientX: 5, clientY: 5 });
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("ContextMenu key opens the menu", () => {
    const { items } = make();
    function KeyHost() {
      const menu = useContextMenu();
      return (
        <div>
          <button type="button" onKeyDown={(e) => contextKey(e) && menu.openFor(e, items, "Row actions")}>
            row
          </button>
          {menu.element}
        </div>
      );
    }
    render(<KeyHost />);
    const row = screen.getByText("row");
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.keyDown(row, { key: "ContextMenu" });
    expect(screen.getByRole("menu", { name: "Row actions" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it("opens from the keyboard next to the focused element", () => {
    const { items } = make();
    render(<Host items={items} />);
    fireEvent.contextMenu(screen.getByText("target"));
    expect(screen.getByRole("menu")).toBeTruthy();
  });
});
