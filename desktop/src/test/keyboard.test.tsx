import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Workbench } from "@/components/Workbench";
import { api } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { installHarness } from "./a11y";

vi.mock("@/terminal/XTermView", () => ({ XTermView: () => null }));

const COMPONENTS = join(dirname(fileURLToPath(import.meta.url)), "..", "components");
const style = document.createElement("style");

beforeAll(() => {
  style.textContent = ["Shell.css", "shell/shell.css"].map((f) => readFileSync(join(COMPONENTS, f), "utf8")).join("\n");
  document.head.append(style);
});

afterAll(() => style.remove());

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

const PANES: [string, string][] = [
  [".hm-sidebar", "sidebar"],
  ["#main", "main"],
  ["#claude-terminal", "terminal"],
  [".mini-composer", "composer"],
];

const pane = () => PANES.find(([sel]) => document.activeElement?.closest(sel))?.[1] ?? null;

async function mount(state: Partial<ReturnType<typeof useApp.getState>> = {}) {
  installHarness();
  const client = api();
  const real = client.request.bind(client);
  vi.spyOn(client, "request").mockImplementation(<T,>(method: string, path: string, body?: unknown) =>
    /\/approvals$/.test(path.split("?")[0]) ? Promise.resolve([] as T) : real<T>(method, path, body),
  );
  useApp.setState({ slug: "demo", view: "board", panelMode: "right", panelSize: 0.42, zoom: 1, toolsOpen: false, palette: null, openTask: null, ...state });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={queryClient}>
      <Workbench />
    </QueryClientProvider>,
  );
  await settle();
  return user;
}

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.querySelectorAll(".modal-backdrop, .xterm").forEach((el) => el.remove());
});

describe("skip links", () => {
  it("first Tab reaches Skip to main content", async () => {
    const user = await mount();
    await user.tab();
    expect(document.activeElement?.textContent).toBe("Skip to main content");
    await user.tab();
    expect(document.activeElement?.textContent).toBe("Skip to Claude");
  });

  it("skip link moves focus to main", async () => {
    const user = await mount();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(document.activeElement?.id).toBe("main");
    expect(document.activeElement?.tagName).toBe("MAIN");
  });

  it("Skip to Claude focuses the terminal region", async () => {
    const user = await mount();
    screen.getByText("Skip to Claude").focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement?.id).toBe("claude-terminal");
    expect(screen.getByRole("region", { name: "Claude chat" })).toBe(document.activeElement);
    expect(screen.getAllByRole("region", { name: "Claude chat" })).toHaveLength(1);
  });

  it("Skip to Claude opens Claude when the panel is hidden", async () => {
    const user = await mount({ panelMode: "hidden" });
    screen.getByText("Skip to Claude").focus();
    await user.keyboard("{Enter}");
    await settle();
    expect(useApp.getState().view).toBe("chat");
  });

  it("there is no Skip to Claude without a workspace", async () => {
    await mount({ slug: null, view: "home" });
    expect(screen.queryByText("Skip to Claude")).toBeNull();
    expect(screen.getByText("Skip to main content")).toBeTruthy();
  });
});

describe("panes", () => {
  it("F6 cycles sidebar, main, terminal and composer", async () => {
    const user = await mount();
    const beside: (string | null)[] = [];
    for (let i = 0; i < 5; i++) {
      await user.keyboard("{F6}");
      beside.push(pane());
    }
    expect(beside).toEqual(["sidebar", "main", "terminal", "sidebar", "main"]);
    cleanup();
    const user2 = await mount({ panelMode: "hidden" });
    const parked: (string | null)[] = [];
    for (let i = 0; i < 5; i++) {
      await user2.keyboard("{F6}");
      parked.push(pane());
    }
    expect(parked).toEqual(["sidebar", "main", "composer", "sidebar", "main"]);
  });

  it("Shift+F6 goes back", async () => {
    const user = await mount();
    const seen: (string | null)[] = [];
    for (let i = 0; i < 5; i++) {
      await user.keyboard("{Shift>}{F6}{/Shift}");
      seen.push(pane());
    }
    expect(seen).toEqual(["terminal", "main", "sidebar", "terminal", "main"]);
  });

  it("skips a pane that is hidden", async () => {
    const user = await mount();
    (document.querySelector(".hm-sidebar") as HTMLElement).style.display = "none";
    await user.keyboard("{F6}");
    expect(pane()).toBe("main");
  });

  it("F6 does nothing while a modal is open", async () => {
    const user = await mount();
    const before = document.activeElement;
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    document.body.append(modal);
    await user.keyboard("{F6}");
    expect(document.activeElement).toBe(before);
  });
});

describe("view focus and title", () => {
  it("Ctrl+2 moves focus to the Tasks heading", async () => {
    const user = await mount({ view: "team" });
    await user.keyboard("{Control>}2{/Control}");
    await settle();
    expect(useApp.getState().view).toBe("board");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Tasks" }));
  });

  it("the sidebar moves focus to the new view's heading", async () => {
    const user = await mount({ view: "board" });
    await user.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: /^Agents/ }));
    await settle();
    expect(useApp.getState().view).toBe("team");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Agents" }));
  });

  it("document.title names the view and workspace", async () => {
    await mount({ view: "board" });
    expect(document.title).toBe("Board · Demo · Hivemind");
    cleanup();
    await mount({ slug: null, view: "home" });
    expect(document.title).toBe("Workspaces · Hivemind");
  });

  it("Claude has a heading that takes focus", async () => {
    const user = await mount({ view: "board" });
    await user.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: /^Home/ }));
    await settle();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Claude" }));
  });
});

describe("splitter", () => {
  it("Splitter moves with arrow keys and reports its value", async () => {
    await mount();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 1000, height: 800, top: 0, left: 0, right: 1000, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    const user = userEvent.setup();
    const bar = screen.getByRole("separator", { name: "Resize the Claude panel" });
    expect(bar.getAttribute("aria-orientation")).toBe("vertical");
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
    expect(bar.getAttribute("aria-valuemin")).toBe("20");
    expect(bar.getAttribute("aria-valuemax")).toBe("80");
    bar.focus();
    await user.keyboard("{ArrowLeft}");
    expect(useApp.getState().panelSize).toBeCloseTo(0.436);
    expect(bar.getAttribute("aria-valuenow")).toBe("44");
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(useApp.getState().panelSize).toBeCloseTo(0.404);
    await user.keyboard("{Home}");
    expect(useApp.getState().panelSize).toBe(0.2);
    await user.keyboard("{End}");
    expect(useApp.getState().panelSize).toBe(0.8);
    await user.keyboard("{Enter}");
    expect(useApp.getState().panelSize).toBe(0.42);
  });

  it("a bottom splitter moves with Up and Down", async () => {
    await mount({ panelMode: "bottom" });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 1000, height: 800, top: 0, left: 0, right: 1000, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    const user = userEvent.setup();
    const bar = screen.getByRole("separator", { name: "Resize the Claude panel" });
    expect(bar.getAttribute("aria-orientation")).toBe("horizontal");
    bar.focus();
    await user.keyboard("{ArrowUp}");
    expect(useApp.getState().panelSize).toBeCloseTo(0.44);
  });
});

describe("zoom keys", () => {
  const press = (target: EventTarget, key: string, code: string) => {
    const e = new KeyboardEvent("keydown", { key, code, ctrlKey: true, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e;
  };

  it("Ctrl+= and Ctrl+- zoom in and out, also inside an input", async () => {
    await mount();
    press(document.body, "=", "Equal");
    expect(useApp.getState().zoom).toBe(1.1);
    const input = document.createElement("input");
    document.body.append(input);
    press(input, "=", "Equal");
    expect(useApp.getState().zoom).toBe(1.2);
    press(input, "-", "Minus");
    expect(useApp.getState().zoom).toBe(1.1);
    input.remove();
  });

  it("Ctrl+- inside the terminal goes to Claude, not zoom", async () => {
    await mount();
    const host = document.createElement("div");
    host.className = "xterm";
    const area = document.createElement("textarea");
    host.append(area);
    document.body.append(host);
    const e = press(area, "-", "Minus");
    expect(e.defaultPrevented).toBe(false);
    expect(useApp.getState().zoom).toBe(1);
    press(area, "=", "Equal");
    expect(useApp.getState().zoom).toBe(1);
  });
});
