import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contextKey, type ContextMenuItem, useContextMenu } from "@/components/ContextMenu";
import { Menu, type MenuItem } from "@/components/Menu";

afterEach(() => cleanup());

const items = (picked: string[] = []): MenuItem[] => [
  { label: "One", onClick: () => picked.push("one") },
  { label: "Hidden", hidden: true },
  { label: "Two", onClick: () => picked.push("two") },
  { divider: true, label: "" },
  { label: "Three", onClick: () => picked.push("three") },
];

function openMenu(picked?: string[]) {
  render(
    <>
      <Menu trigger="Actions" title="Row actions" items={items(picked)} />
      <button>after</button>
    </>,
  );
  const trigger = screen.getByRole("button", { name: /Actions/ });
  fireEvent.click(trigger);
  return trigger;
}

describe("menu", () => {
  it("opening focuses the first item", () => {
    const trigger = openMenu();
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "One" }));
  });

  it("arrows move, Home and End jump", () => {
    openMenu();
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("Two");
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement?.textContent).toBe("Three");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("One");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement?.textContent).toBe("Three");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement?.textContent).toBe("One");
    expect(menu.contains(document.activeElement)).toBe(true);
  });

  it("Escape closes and focuses the trigger", () => {
    const trigger = openMenu();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("Tab closes the menu", () => {
    const trigger = openMenu();
    const tab = fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(tab).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("choosing an item runs it and gives focus back to the trigger", () => {
    const picked: string[] = [];
    const trigger = openMenu(picked);
    fireEvent.click(screen.getByRole("menuitem", { name: "Two" }));
    expect(picked).toEqual(["two"]);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("Shift+F10 opens a context menu", () => {
    const onSelect = vi.fn();
    function Host({ list }: { list: ContextMenuItem[] }) {
      const menu = useContextMenu();
      return (
        <div>
          <button type="button" onKeyDown={(e) => contextKey(e) && menu.openFor(e, list, "Row actions")}>
            row
          </button>
          {menu.element}
        </div>
      );
    }
    render(<Host list={[{ label: "Open", onSelect }]} />);
    const row = screen.getByText("row");
    row.focus();
    fireEvent.keyDown(row, { key: "F10" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.keyDown(row, { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "Row actions" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Open" }));
  });
});
