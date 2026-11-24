import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "@/components/CommandPalette";
import { Dialogs } from "@/components/Dialogs";
import { Menu } from "@/components/Menu";
import { Modal } from "@/components/Modal";
import { Toasts } from "@/components/Toasts";
import { type ContextMenuItem, useContextMenu } from "@/components/ContextMenu";
import { OverflowTip } from "@/components/OverflowTip";
import { Drawer } from "@/components/shell/Drawer";
import { ApiClient, setApi } from "@/lib/api";
import { buildCommands } from "@/lib/commands";
import { ask, useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { toast, useToasts } from "@/lib/toast";
import { useApp } from "@/store";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = (...parts: string[]) => readFileSync(join(SRC, ...parts), "utf8").split(String.fromCharCode(13)).join("");
const hiveCss = css("styles", "hive.css");
const modalCss = css("components", "Modal.css");
const scmCss = css("views", "scm", "scm.css");
const toastsCss = css("components", "Toasts.css");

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
  useToasts.setState({ toasts: [] });
  useDialogs.setState({ confirm: null, named: null });
  useApp.setState({ palette: null });
  queryClient.clear();
});

describe("modal", () => {
  it("is a glass dialog with a labelled title", () => {
    render(
      <Modal title="Rename" onClose={() => {}}>
        body
      </Modal>,
    );
    const dialog = screen.getByRole("dialog", { name: "Rename" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.classList.contains("hv-glass-strong")).toBe(true);
    expect(document.querySelector(".modal-tone")).toBeNull();
  });

  it.each([
    ["warning", "Warning"],
    ["danger", "Danger"],
  ] as const)("shows a symbol and the word %s in the header", (tone, word) => {
    render(
      <Modal title="Careful" tone={tone} onClose={() => {}}>
        body
      </Modal>,
    );
    const mark = document.querySelector(`.modal-tone.${tone}`) as HTMLElement;
    expect(mark.textContent).toBe(word);
    expect(mark.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole(tone === "danger" ? "alertdialog" : "dialog", { name: "Careful" })).toBeTruthy();
  });

  it("dims with the shade token and keeps the glass-off and reduced-transparency rules", () => {
    expect(modalCss).toMatch(/\.modal-backdrop\s*\{[^}]*background:\s*var\(--shade\)/);
    expect(modalCss).not.toContain("--scrim)");
    expect(modalCss).toContain('[data-glass="off"] .modal-backdrop');
    expect(modalCss).toContain("prefers-reduced-transparency");
  });

  it("gives the confirm dialog the danger mark", async () => {
    render(<Dialogs />);
    let answer: Promise<string | null> = Promise.resolve(null);
    await act(async () => {
      answer = ask({ title: "Delete it?", tone: "danger", confirmLabel: "Delete" });
    });
    expect(document.querySelector(".modal-tone.danger")?.textContent).toBe("Danger");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    });
    expect(await answer).toBe("ok");
  });
});

describe("named dialogs", () => {
  it.each(["new-workspace", "new-task", "quick-note", "new-bead"] as const)("every field in %s has a label", async (name) => {
    useApp.setState({ slug: "demo" });
    useDialogs.setState({ named: name });
    render(
      <QueryClientProvider client={queryClient}>
        <Dialogs />
      </QueryClientProvider>,
    );
    await act(async () => {});
    const fields = [...document.querySelectorAll<HTMLElement>(".modal input, .modal select, .modal textarea")];
    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) {
      const labelled = field.getAttribute("aria-label") || (field.id && document.querySelector(`label[for="${field.id}"]`)?.textContent);
      expect(labelled, field.outerHTML).toBeTruthy();
    }
  });
});

describe("drawer", () => {
  it("Drawer opens on the left with side left and uses the given id", () => {
    render(<Drawer open id="nav-drawer" side="left" title="Menu" onClose={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "Menu" });
    expect(dialog.id).toBe("nav-drawer");
    expect(dialog.getAttribute("data-side")).toBe("left");
  });

  it("Drawer sits on the right by default", () => {
    render(<Drawer open title="Details" onClose={() => {}} />);
    expect(screen.getByRole("dialog", { name: "Details" }).getAttribute("data-side")).toBe("right");
  });

  function DrawerHost({ children }: { children?: ReactNode }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>opener</button>
        <Drawer open={open} title="Details" onClose={() => setOpen(false)}>
          {children}
        </Drawer>
      </>
    );
  }

  it("Drawer traps Tab and returns focus", () => {
    render(
      <DrawerHost>
        <button>first action</button>
        <button>last action</button>
      </DrawerHost>,
    );
    const opener = screen.getByText("opener");
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole("dialog", { name: "Details" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const close = screen.getByRole("button", { name: "Close" });
    const last = screen.getByText("last action");
    last.focus();
    expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.click(close);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("Drawer close button has a name", () => {
    const onClose = vi.fn();
    render(<Drawer open title="Details" onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("focus falls back to main when the opener is gone", () => {
    function Host() {
      const [open, setOpen] = useState(false);
      const [opener, setOpener] = useState(true);
      return (
        <main id="main" tabIndex={-1}>
          {opener && <button onClick={() => setOpen(true)}>opener</button>}
          {open && (
            <Modal title="T" onClose={() => setOpen(false)} footer={<button onClick={() => setOpener(false)}>remove opener</button>}>
              body
            </Modal>
          )}
        </main>
      );
    }
    render(<Host />);
    const opener = screen.getByText("opener");
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByText("remove opener"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(document.getElementById("main"));
  });

  it("Escape in a menu inside a drawer closes only the menu", () => {
    render(
      <DrawerHost>
        <Menu trigger="More" items={[{ label: "One", onClick: () => {} }]} />
      </DrawerHost>,
    );
    fireEvent.click(screen.getByText("opener"));
    const trigger = screen.getByRole("button", { name: /More/ });
    fireEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Details" })).toBeTruthy();
    expect(document.activeElement).toBe(trigger);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a confirm opened from a drawer closes one level at a time", async () => {
    render(
      <>
        <Dialogs />
        <DrawerHost>
          <button onClick={() => void ask({ title: "Sure?" })}>ask</button>
        </DrawerHost>
      </>,
    );
    fireEvent.click(screen.getByText("opener"));
    screen.getByText("ask").focus();
    await act(async () => {
      fireEvent.click(screen.getByText("ask"));
    });
    expect(screen.getByRole("dialog", { name: "Sure?" })).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog", { name: "Sure?" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Details" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByText("ask"));
  });
});

describe("toasts", () => {
  it("sits 24px from the right and 96px from the bottom", () => {
    expect(toastsCss).toMatch(/\.toasts\s*\{[^}]*right:\s*24px/);
    expect(toastsCss).toMatch(/\.toasts\s*\{[^}]*bottom:\s*96px/);
    expect(toastsCss).not.toMatch(/^\s+left:/m);
    expect(toastsCss).not.toContain("--statusbar-h");
  });

  it("renders glass toasts with an icon and the title, and keeps a stack of 5", () => {
    render(<Toasts />);
    act(() => {
      for (let i = 1; i <= 7; i++) toast(i % 2 ? "success" : "error", `Toast ${i}`, undefined, 0);
    });
    const items = document.querySelectorAll(".toast");
    expect(items).toHaveLength(5);
    expect(items[0].classList.contains("hv-glass")).toBe(true);
    expect(items[0].querySelector("svg.toast-icon")).not.toBeNull();
    expect(screen.queryByText("Toast 2")).toBeNull();
    expect(screen.getByText("Toast 7")).toBeTruthy();
  });

  it("runs the action and dismisses", () => {
    let ran = 0;
    render(<Toasts />);
    act(() => {
      toast("info", "Saved", undefined, 0, { label: "Open", run: () => (ran += 1) });
    });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(ran).toBe(1);
    expect(document.querySelectorAll(".toast")).toHaveLength(0);
  });
});

describe("menus", () => {
  it("renders the Menu as a glass popup and keeps menuitemradio", () => {
    render(
      <Menu
        trigger="Open"
        items={[
          { label: "One", checked: true },
          { label: "Two", checked: false },
          { label: "Plain", onClick: () => {} },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Open/ }));
    const pop = screen.getByRole("menu");
    expect(pop.classList.contains("menu-pop")).toBe(true);
    expect(pop.classList.contains("hv-glass")).toBe(true);
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
    expect(screen.getByRole("menuitemradio", { name: "One" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitem", { name: "Plain" })).toBeTruthy();
  });

  it("moved .menu-pop out of scm.css into hive.css", () => {
    expect(scmCss).not.toContain(".menu-pop {");
    expect(hiveCss).toMatch(/^\.menu-pop \{/m);
  });

  it("renders the context menu as glass", () => {
    function Host({ items }: { items: ContextMenuItem[] }) {
      const menu = useContextMenu();
      return (
        <div>
          <button type="button" onContextMenu={(e) => menu.openFor(e, items, "Row actions")}>
            target
          </button>
          {menu.element}
        </div>
      );
    }
    render(<Host items={[{ label: "First" }]} />);
    fireEvent.contextMenu(screen.getByText("target"), { clientX: 10, clientY: 10 });
    expect(screen.getByRole("menu", { name: "Row actions" }).classList.contains("hv-glass")).toBe(true);
  });
});

describe("command palette", () => {
  it("renders as strong glass and filters with the keyboard", async () => {
    useApp.setState({ palette: "commands", slug: null });
    render(
      <QueryClientProvider client={queryClient}>
        <CommandPalette />
      </QueryClientProvider>,
    );
    const dialog = screen.getByRole("dialog", { name: "Command palette" });
    expect(dialog.classList.contains("hv-glass-strong")).toBe(true);
    const input = screen.getByRole("combobox", { name: "Search" });
    fireEvent.change(input, { target: { value: "keyboard shortcuts" } });
    expect(screen.getByText("Keyboard shortcuts")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(useApp.getState().palette).toBeNull();
  });

  it("uses sentence case for every command group", () => {
    useApp.setState({ slug: "demo" });
    const groups = new Set(buildCommands().map((c) => c.group));
    expect(groups.size).toBeGreaterThan(5);
    for (const g of groups) expect(g).toMatch(/^[A-Z][a-z0-9]*( [a-z0-9]+)*$/);
  });
});

describe("overflow tip", () => {
  it("renders the tooltip as strong glass", async () => {
    useApp.setState({ overflowTips: true });
    const box = document.createElement("div");
    box.textContent = "a very long clipped line of text that does not fit";
    Object.assign(box.style, { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", width: "40px" });
    Object.defineProperty(box, "scrollWidth", { value: 300 });
    Object.defineProperty(box, "clientWidth", { value: 40 });
    document.body.appendChild(box);
    render(<OverflowTip />);
    fireEvent.pointerOver(box, { clientX: 5, clientY: 5 });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 320));
    });
    expect(screen.getByRole("tooltip").classList.contains("hv-glass-strong")).toBe(true);
    box.remove();
  });
});
