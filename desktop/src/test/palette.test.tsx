import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "@/components/CommandPalette";
import { Dialogs } from "@/components/Dialogs";
import { Menu } from "@/components/Menu";
import { Toasts } from "@/components/Toasts";
import { ApiClient, setApi } from "@/lib/api";
import { ask, useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { toast, useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { axeViolations } from "./a11y";

class EmptyApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(_method: string, path: string): Promise<T> {
    return (path.includes("/tasks") ? { tasks: [] } : []) as T;
  }
}

beforeAll(() => {
  setApi(new EmptyApi());
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  useApp.setState({ palette: null });
  useDialogs.setState({ confirm: null, named: null });
  useToasts.setState({ toasts: [] });
  queryClient.clear();
});

function renderPalette() {
  useApp.setState({ palette: "commands", slug: null });
  return render(
    <QueryClientProvider client={queryClient}>
      <CommandPalette />
    </QueryClientProvider>,
  );
}

describe("palette semantics", () => {
  it("input is a combobox controlling a listbox", () => {
    renderPalette();
    const dialog = screen.getByRole("dialog", { name: "Command palette" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const input = screen.getByRole("combobox", { name: "Search" });
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const list = screen.getByRole("listbox");
    expect(input.getAttribute("aria-controls")).toBe(list.id);
    expect(screen.getAllByRole("option").length).toBeGreaterThan(3);
    for (const header of document.querySelectorAll(".palette-group")) expect(header.getAttribute("role")).toBe("presentation");
  });

  it("arrow keys move aria-activedescendant and aria-selected", () => {
    renderPalette();
    const input = screen.getByRole("combobox", { name: "Search" });
    const options = screen.getAllByRole("option");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const moved = screen.getAllByRole("option");
    expect(input.getAttribute("aria-activedescendant")).toBe(moved[1].id);
    expect(moved[1].getAttribute("aria-selected")).toBe("true");
    expect(moved[0].getAttribute("aria-selected")).toBe("false");
  });

  it("result count is announced", () => {
    renderPalette();
    const count = screen.getAllByRole("option").length;
    const status = screen.getByRole("status");
    expect(status.classList.contains("sr-only")).toBe(true);
    expect(status.textContent).toBe(`${count} commands`);
    fireEvent.change(screen.getByRole("combobox", { name: "Search" }), { target: { value: "keyboard shortcuts" } });
    expect(screen.getByRole("status").textContent).toMatch(/^\d+ commands?$/);
  });

  it("an empty result list drops aria-activedescendant", () => {
    renderPalette();
    const input = screen.getByRole("combobox", { name: "Search" });
    fireEvent.change(input, { target: { value: "zzzzqqqxxj" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("No commands");
  });

  it("Escape closes and returns focus", async () => {
    const opener = document.createElement("button");
    opener.textContent = "opener";
    document.body.append(opener);
    opener.focus();
    renderPalette();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    const input = screen.getByRole("combobox", { name: "Search" });
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(useApp.getState().palette).toBeNull();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("Tab stays inside the palette", async () => {
    renderPalette();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    const input = screen.getByRole("combobox", { name: "Search" });
    expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(false);
    expect(fireEvent.keyDown(input, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  it("clicking an option runs it", () => {
    renderPalette();
    fireEvent.change(screen.getByRole("combobox", { name: "Search" }), { target: { value: "keyboard shortcuts" } });
    fireEvent.click(screen.getByRole("option", { name: /Keyboard shortcuts/ }));
    expect(useApp.getState().palette).toBeNull();
  });
});

describe("overlay axe", () => {
  it(
    "the open palette, a danger confirm, a menu and toasts have no axe violations",
    async () => {
      renderPalette();
      render(
        <>
          <Dialogs />
          <Toasts />
          <Menu trigger="Actions" items={[{ label: "One", onClick: () => {} }]} />
        </>,
      );
      await act(async () => {
        void ask({ title: "Delete it?", tone: "danger", confirmLabel: "Delete", input: { label: "Type the name" } });
        toast("error", "Couldn't save");
        toast("success", "Saved");
      });
      fireEvent.click(screen.getByRole("button", { name: /Actions/ }));
      expect(await axeViolations(document.body)).toEqual([]);
      fireEvent.change(screen.getByRole("combobox", { name: "Search" }), { target: { value: "zzzzqqqxxj" } });
      expect(await axeViolations(document.body)).toEqual([]);
    },
    30_000,
  );
});

describe("palette backdrop", () => {
  it("backdrop closes on click, not on press", () => {
    renderPalette();
    const backdrop = document.querySelector(".palette-backdrop") as HTMLElement;
    fireEvent.pointerDown(backdrop);
    fireEvent.mouseDown(backdrop);
    expect(useApp.getState().palette).toBe("commands");
    fireEvent.click(backdrop);
    expect(useApp.getState().palette).toBeNull();
  });

  it("a press inside the palette that ends on the backdrop does not close", () => {
    renderPalette();
    fireEvent.pointerDown(screen.getByRole("dialog", { name: "Command palette" }));
    fireEvent.click(document.querySelector(".palette-backdrop") as HTMLElement);
    expect(useApp.getState().palette).toBe("commands");
  });
});
