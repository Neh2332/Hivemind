import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Drawer } from "@/components/shell/Drawer";
import { Sidebar } from "@/components/shell/Sidebar";
import { Workbench } from "@/components/Workbench";
import { ApiClient, setApi } from "@/lib/api";
import { emit } from "@/lib/bus";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import type { TerminalInfo } from "@/lib/types";
import { type ViewId, useApp } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { NAV, VIEWS } from "@/views/registry";
import { FIXTURES, TOOLKIT_GELATO } from "./fixtures";

const seen = vi.hoisted(() => ({ mounts: 0 }));

vi.mock("@/terminal/XTermView", () => ({ XTermView: () => null }));
vi.mock("@/views/ViewHost", () => ({ ViewHost: () => <div data-testid="view-host" /> }));
vi.mock("@/lib/stream", () => ({
  stream: () => ({ subscribe() {}, unsubscribe() {}, connected: true, onStatus: () => () => {} }),
}));
vi.mock("@/terminal/TerminalPanel", async () => {
  const actual = await vi.importActual<typeof import("@/terminal/TerminalPanel")>("@/terminal/TerminalPanel");
  return {
    TerminalPanel: (p: { slug: string; visible: boolean }) => {
      useEffect(() => {
        seen.mounts += 1;
      }, []);
      return (
        <div data-testid="panel-probe" data-visible={String(p.visible)}>
          <actual.TerminalPanel {...p} />
        </div>
      );
    },
  };
});
const info = (id: string, alive: boolean, kind: TerminalInfo["kind"] = "manager"): TerminalInfo => ({
  id,
  workspace: "demo",
  kind,
  title: kind === "manager" ? "Claude" : "Shell",
  argv: ["claude"],
  rows: 24,
  cols: 80,
  created: 0,
  alive,
  exit_code: alive ? null : 1,
  error: "",
  remote_control: false,
});

class FakeApi extends ApiClient {
  creates: Record<string, unknown>[] = [];
  inputs: unknown[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const bare = path.split("?")[0];
    if (/\/terminals$/.test(bare)) {
      if (method === "GET") return [] as T;
      this.creates.push(body as Record<string, unknown>);
      const kind = (body as { kind: TerminalInfo["kind"] }).kind;
      return info(`t${this.creates.length}`, true, kind) as T;
    }
    if (/\/chat\/send$/.test(bare)) {
      this.inputs.push(body);
      return { ok: true } as T;
    }
    if (method === "GET") for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    return {} as T;
  }
}

let fake: FakeApi;

const settle = (ms = 60) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

function stubWidth(width: number) {
  vi.stubGlobal("matchMedia", (query: string) => {
    const max = /max-width:\s*(\d+)px/.exec(query);
    const matches = max ? width <= Number(max[1]) : query.includes("prefers-color-scheme: dark");
    return { matches, media: query, addEventListener() {}, removeEventListener() {} };
  });
}

const wrap = (node: React.ReactNode) => <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>;

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  stubWidth(1280);
  seen.mounts = 0;
  vi.stubGlobal("WebSocket", class {
    send() {}
    close() {}
  });
  localStorage.clear();
  useApp.setState({ slug: "demo", view: "home", panelMode: "hidden", toolsOpen: false, palette: null, sessionPanel: true });
  useToasts.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.contrast;
  delete document.documentElement.dataset.motion;
});

describe("sidebar", () => {
  const nav = () => within(screen.getByRole("navigation", { name: "Main" }));
  const rows = () => [...document.querySelectorAll<HTMLElement>(".hm-nav-item")];
  const labels = () => rows().map((r) => r.querySelector(".hm-nav-label")!.textContent);
  const rowFor = (title: string) => rows().find((r) => r.querySelector(".hm-nav-label")!.textContent === title)!;
  const gelatoOn = () => queryClient.setQueryData(["toolkit", "demo"], TOOLKIT_GELATO);

  it("lists Work, Code and Setup rows and hides Gelato Connect while the station is off", () => {
    render(wrap(<Sidebar />));
    expect(labels()).toEqual(["Home", "Inbox", "Review", "Agents", "Plans", "Tasks", "Notes", "Workspace", "Run & preview", "GitHub", "History", "Context", "Usage", "Environment", "Settings"]);
    expect(nav().getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Work", "Code", "Setup"]);
  });

  it("shows Gelato Connect in its own group when the station is on", () => {
    gelatoOn();
    render(wrap(<Sidebar />));
    expect(labels()).toEqual(["Home", "Inbox", "Review", "Agents", "Plans", "Tasks", "Notes", "Workspace", "Run & preview", "GitHub", "History", "Gelato Connect", "Context", "Usage", "Environment", "Settings"]);
    expect(nav().getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Work", "Code", "Integrations", "Setup"]);
    expect(rows()).toHaveLength(NAV.length);
  });

  it("row labels are visible text", () => {
    gelatoOn();
    render(wrap(<Sidebar />));
    for (const n of NAV) {
      const label = rowFor(n.title).querySelector(".hm-nav-label")!;
      expect(label.closest("[aria-hidden]"), n.id).toBeNull();
    }
  });

  it("sends each row to its view", () => {
    gelatoOn();
    render(wrap(<Sidebar />));
    for (const n of NAV) {
      useApp.setState({ view: n.view === "settings" ? "home" : "settings" });
      fireEvent.click(rowFor(n.title));
      expect(useApp.getState().view, n.id).toBe(n.view);
    }
  });

  it("the nav is one tab stop and arrow keys move between rows", () => {
    render(wrap(<Sidebar />));
    const buttons = rows();
    expect(buttons.filter((b) => b.tabIndex === 0)).toHaveLength(1);
    buttons[0].focus();
    fireEvent.keyDown(buttons[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[1]);
    expect(buttons.filter((b) => b.tabIndex === 0)).toEqual([buttons[1]]);
    fireEvent.keyDown(buttons[1], { key: "End" });
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[0]);
  });

  it("arrow keys move focus without changing the view", () => {
    useApp.setState({ view: "board" });
    render(wrap(<Sidebar />));
    const buttons = rows();
    buttons[1].focus();
    fireEvent.keyDown(buttons[1], { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(useApp.getState().view).toBe("board");
  });

  it.each(VIEWS.map((v) => [v.id] as [ViewId]))("marks the right row current in %s", (id) => {
    useApp.setState({ view: id });
    gelatoOn();
    render(wrap(<Sidebar />));
    const current = rows().filter((r) => r.getAttribute("aria-current") === "page");
    const expected = NAV.filter((n) => n.views.includes(id));
    expect(current.map((r) => r.querySelector(".hm-nav-label")!.textContent)).toEqual(expected.map((n) => n.title));
    expect(document.querySelectorAll('.hm-sidebar [aria-current="page"]')).toHaveLength(expected.length + (id === "home" ? 1 : 0));
  });

  it("marks Home current in the Claude view", () => {
    useApp.setState({ view: "chat" });
    render(wrap(<Sidebar />));
    expect(rowFor("Home").getAttribute("aria-current")).toBe("page");
  });

  it("marks GitHub current in both the source control and GitHub views", () => {
    render(wrap(<Sidebar />));
    for (const view of ["git", "github"] as ViewId[]) {
      act(() => useApp.setState({ view }));
      expect(rowFor("GitHub").getAttribute("aria-current"), view).toBe("page");
    }
  });

  it("rows without a workspace are aria-disabled with a reason", () => {
    useApp.setState({ slug: null, view: "home" });
    render(wrap(<Sidebar />));
    const tasks = rowFor("Tasks");
    expect(tasks.getAttribute("aria-disabled")).toBe("true");
    expect((tasks as HTMLButtonElement).disabled).toBe(false);
    const reasons = tasks.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent);
    expect(reasons).toContain("Open a workspace first");
    expect(rowFor("Settings").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(tasks);
    expect(useApp.getState().view).toBe("home");
    expect(useToasts.getState().toasts.map((t) => t.title)).toContain("Open a workspace first.");
    fireEvent.click(rowFor("Settings"));
    expect(useApp.getState().view).toBe("settings");
  });

  it("shows badges as symbol plus count with a word label", async () => {
    render(wrap(<Sidebar />));
    await settle();
    expect(screen.getByRole("img", { name: /^\d+ waiting for you$/ }).textContent).toMatch(/^◐\d+/);
    expect(screen.getByRole("img", { name: "1 open security item, 1 agent working" }).textContent).toBe("!1");
    expect(nav().getByRole("button", { name: /^Review, \d+ waiting for you$/ })).toBeTruthy();
    expect(nav().getByRole("button", { name: "Agents, 1 open security item, 1 agent working" })).toBeTruthy();
  });

  it("shows agents working on Agents when there are no security items", () => {
    const overview = FIXTURES.find(([re]) => String(re).endsWith("overview$/"))![1] as Record<string, unknown>;
    queryClient.setQueryData(["overview", "demo"], { ...overview, open_security: 0 });
    render(wrap(<Sidebar />));
    expect(screen.getByRole("img", { name: "1 agent working" }).textContent).toBe("●1");
  });
});

describe("workbench layout", () => {
  const widths = [1280, 1100, 940];
  const modes = ["right", "bottom", "hidden", "max"] as const;
  const rows = modes.flatMap((mode) => [false, true].flatMap((tools) => widths.map((w) => [mode, tools, w] as const)));

  it.each(rows)("keeps one TerminalPanel mount across views with panelMode %s, tools %s, width %i", async (mode, tools, width) => {
    stubWidth(width);
    useApp.setState({ panelMode: mode, toolsOpen: tools });
    render(wrap(<Workbench />));
    await settle(10);
    for (const view of ["home", "chat", "board", "git", "chat"] as ViewId[]) {
      await act(async () => useApp.setState({ view }));
      const panel = screen.getByTestId("panel-probe").parentElement!;
      expect(seen.mounts, `${view}`).toBe(1);
      expect(panel.classList.contains("panel")).toBe(true);
      expect(panel.style.display).not.toBe("none");
      expect(panel.classList.contains("is-chat")).toBe(view === "chat");
      expect(panel.classList.contains("is-parked")).toBe(view !== "chat" && mode !== "right" && mode !== "bottom");
    }
    expect(seen.mounts).toBe(1);
  });

  it("keeps the panel element in place between chat and the other views", async () => {
    useApp.setState({ view: "board", panelMode: "right" });
    render(wrap(<Workbench />));
    await settle(10);
    const first = screen.getByTestId("panel-probe");
    await act(async () => useApp.setState({ view: "chat" }));
    expect(screen.getByTestId("panel-probe")).toBe(first);
    await act(async () => useApp.setState({ view: "home", panelMode: "hidden" }));
    expect(screen.getByTestId("panel-probe")).toBe(first);
  });

  it("adds the MiniComposer after the panel without moving the panel among the .main children", async () => {
    useApp.setState({ view: "board", panelMode: "hidden" });
    const { container } = render(wrap(<Workbench />));
    await settle(10);
    const main = container.querySelector(".main") as HTMLElement;
    const kids = () => [...main.children].map((c) => (c.classList.contains("main-view") ? "view" : c.classList.contains("panel") ? "panel" : c.classList.contains("mini-composer") ? "mini" : "other"));
    const panel = screen.getByTestId("panel-probe");
    expect(kids()).toEqual(["view", "panel", "mini"]);
    expect(main.classList.contains("has-mini")).toBe(true);
    await act(async () => useApp.setState({ view: "chat" }));
    expect(kids()).toEqual(["view", "panel"]);
    expect(main.classList.contains("has-mini")).toBe(false);
    await act(async () => useApp.setState({ view: "git" }));
    expect(kids()).toEqual(["view", "panel", "mini"]);
    await act(async () => useApp.setState({ panelMode: "right" }));
    expect(kids()).toEqual(["view", "other", "panel"]);
    await act(async () => useApp.setState({ panelMode: "hidden", view: "home" }));
    expect(kids()).toEqual(["view", "panel", "mini"]);
    expect(screen.getByTestId("panel-probe")).toBe(panel);
    expect(seen.mounts).toBe(1);
  });

  it("is-panel-closed follows the store and makes the main view inert", async () => {
    useApp.setState({ view: "chat" });
    const { container } = render(wrap(<Workbench />));
    await settle(10);
    const main = container.querySelector(".main") as HTMLElement;
    const view = container.querySelector("#main") as HTMLElement;
    expect(main.classList.contains("is-panel-closed")).toBe(false);
    expect(view.hasAttribute("inert")).toBe(false);
    await act(async () => useApp.setState({ sessionPanel: false }));
    expect(main.classList.contains("is-panel-closed")).toBe(true);
    expect(view.hasAttribute("inert")).toBe(true);
    await act(async () => useApp.setState({ view: "board" }));
    expect(main.classList.contains("is-panel-closed")).toBe(false);
    expect(view.hasAttribute("inert")).toBe(false);
  });

  it("the tools drawer stays usable and the main skip link is hidden while the panel is closed", async () => {
    useApp.setState({ view: "chat", sessionPanel: false, toolsOpen: true });
    const { container } = render(wrap(<Workbench />));
    await settle(10);
    const drawer = screen.getByRole("dialog", { name: "Environment and tools" });
    expect(container.querySelector("#main")?.hasAttribute("inert")).toBe(true);
    expect(container.querySelector("#main")?.contains(drawer)).toBe(false);
    expect(screen.queryByText("Skip to main content")).toBeNull();
    await act(async () => useApp.setState({ sessionPanel: true }));
    expect(screen.getByText("Skip to main content")).toBeTruthy();
  });

  it("closing the panel with focus inside moves focus to the toggle", async () => {
    useApp.setState({ view: "chat" });
    const toggle = document.createElement("button");
    toggle.className = "chat-panel-toggle";
    document.body.append(toggle);
    try {
      const { container } = render(wrap(<Workbench />));
      await settle(10);
      (container.querySelector("#main") as HTMLElement).focus();
      expect(document.activeElement?.id).toBe("main");
      await act(async () => useApp.setState({ sessionPanel: false }));
      expect(document.activeElement).toBe(toggle);
    } finally {
      toggle.remove();
    }
  });

  it("shows no MiniComposer without a workspace", async () => {
    useApp.setState({ slug: null, view: "home", panelMode: "hidden" });
    const { container } = render(wrap(<Workbench />));
    await settle(10);
    expect(container.querySelector(".mini-composer")).toBeNull();
    expect(container.querySelector(".main.has-mini")).toBeNull();
  });

  it("shows the panel beside the view only for right and bottom", async () => {
    useApp.setState({ view: "board", panelMode: "bottom" });
    const { container } = render(wrap(<Workbench />));
    await settle(10);
    expect(container.querySelector(".splitter.h")).toBeTruthy();
    expect(container.querySelector(".main.bottom")).toBeTruthy();
    await act(async () => useApp.setState({ panelMode: "hidden" }));
    expect(container.querySelector(".splitter")).toBeNull();
    expect(screen.getByTestId("panel-probe").dataset.visible).toBe("false");
  });

  it("renders no panel and no status bar without a workspace", async () => {
    useApp.setState({ slug: null, view: "home" });
    const { container } = render(wrap(<Workbench />));
    await settle(10);
    expect(screen.queryByTestId("panel-probe")).toBeNull();
    expect(container.querySelector(".statusbar")).toBeNull();
    expect(container.querySelector(".activitybar")).toBeNull();
  });

  it.each(VIEWS.map((v) => v.id))("keeps the shell chrome within the glass budget in %s", async (view) => {
    useApp.setState({ view });
    const { container } = render(wrap(<Workbench />));
    await settle(10);
    expect(container.querySelectorAll(".hv-glass, .hv-glass-strong").length).toBeLessThanOrEqual(6);
  });
});

describe("panel css", () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "components", "Shell.css"), "utf8").split(String.fromCharCode(13)).join("");
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf("}", at));
  };

  it("never hides the panel with display none", () => {
    expect(rule(".panel")).not.toContain("display: none");
    expect(rule(".panel.is-chat")).not.toContain("display: none");
    expect(rule(".panel.is-parked")).not.toContain("display: none");
  });

  it("chat main has no padding or max-width", () => {
    const main = rule(".shell-body .main.is-chat");
    expect(main).toContain("padding: 0");
    expect(main).toContain("max-width: none");
    expect(main).toContain("gap: 0");
  });

  it(".panel.is-chat has no border or radius", () => {
    const panel = rule(".panel.is-chat");
    expect(panel).toContain("border: 0");
    expect(panel).toContain("border-radius: 0");
  });

  it("collapses the session panel with flex-basis and hides the checklist while it shows the plan", () => {
    expect(rule(".main.is-chat.is-panel-closed .main-view")).toContain("flex-basis: 0");
    expect(css).toContain(".main.is-chat:not(.is-panel-closed) .chat-checklist");
    expect(css).toContain(".chat-panel-toggle");
  });

  it("parks the panel with visibility hidden at the size of the main column", () => {
    const parked = rule(".panel.is-parked");
    expect(parked).toContain("visibility: hidden");
    expect(parked).toContain("position: absolute");
    expect(parked).toContain("inset: 0");
    expect(parked).toContain("pointer-events: none");
  });
});

describe("terminal bus events with the panel hidden", () => {
  const tabs = async () => {
    render(wrap(<TerminalPanel slug="demo" visible={false} />));
    await settle();
  };

  it.each([
    ["terminal:focus", () => emit("terminal:focus")],
    ["terminal:attach", () => emit("terminal:attach", info("x1", true, "shell"))],
    ["terminal:new-shell", () => emit("terminal:new-shell")],
    ["terminal:chats", () => emit("terminal:chats")],
  ])("%s opens the Claude section and leaves panelMode hidden", async (_name, fire) => {
    useApp.setState({ view: "home", panelMode: "hidden" });
    await tabs();
    await act(async () => fire());
    await settle();
    expect(useApp.getState().view).toBe("chat");
    expect(useApp.getState().panelMode).toBe("hidden");
  });

  it("does not open past chats in the parked panel when the switch to chat is refused", async () => {
    const setView = useApp.getState().setView;
    useApp.setState({ view: "home", panelMode: "hidden", setView: () => {} });
    try {
      await tabs();
      await act(async () => emit("terminal:chats"));
      await settle();
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      useApp.setState({ setView });
    }
  });

  it("does not change the view when the panel is visible", async () => {
    useApp.setState({ view: "home", panelMode: "right" });
    await tabs();
    await act(async () => emit("terminal:focus"));
    await settle();
    expect(useApp.getState().view).toBe("home");
    expect(useApp.getState().panelMode).toBe("right");
  });

  it("terminal:send keeps the panel hidden and the view, and offers Open Claude", async () => {
    useApp.setState({ view: "home", panelMode: "hidden" });
    await tabs();
    await act(async () => emit("terminal:send", { text: "hello", submit: true }));
    await settle();
    expect(fake.inputs).toEqual([{ text: "hello", mode: "queue" }]);
    expect(useApp.getState().panelMode).toBe("hidden");
    expect(useApp.getState().view).toBe("home");
    const toast = useToasts.getState().toasts.find((t) => t.title === "Sent to Claude");
    expect(toast?.action?.label).toBe("Open Claude");
    act(() => toast!.action!.run());
    expect(useApp.getState().view).toBe("chat");
  });

  it("terminal:send adds no action when the panel is visible or the view is chat", async () => {
    useApp.setState({ view: "chat", panelMode: "hidden" });
    await tabs();
    await act(async () => emit("terminal:send", { text: "hello", submit: true }));
    await settle();
    expect(useToasts.getState().toasts.find((t) => t.title === "Sent to Claude")?.action).toBeUndefined();
  });
});

describe("backdrop", () => {
  const src = (...parts: string[]) => join(dirname(fileURLToPath(import.meta.url)), "..", ...parts);
  const read = (...parts: string[]) => readFileSync(src(...parts), "utf8");

  it("the shell and the boot screen render no backdrop", async () => {
    expect(read("App.tsx")).not.toContain("Backdrop");
    expect(read("components", "Workbench.tsx")).not.toContain("Backdrop");
    expect(existsSync(src("components", "shell", "Backdrop.tsx"))).toBe(false);
    const { container } = render(wrap(<Workbench />));
    await settle(10);
    for (const cls of [".hv-backdrop", ".hv-comb", ".hv-orb-top", ".hv-orb-bottom", ".hv-vignette"]) {
      expect(container.querySelector(cls)).toBeNull();
    }
  });

  it("no orb, comb or vignette styles or orb timing values remain", () => {
    const hive = read("styles", "hive.css");
    for (const name of ["hv-orb", "hv-comb", "hv-vignette", "hv-drift", "[data-hidden]"]) {
      expect(hive).not.toContain(name);
    }
    const midnight = read("styles", "midnight.css");
    expect(midnight).not.toContain("--dur-orb");
    expect(midnight).not.toContain("--blur-orb");
  });

  it("the root is never marked data-hidden", async () => {
    render(wrap(<Workbench />));
    await settle(10);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    try {
      document.dispatchEvent(new Event("visibilitychange"));
      expect(document.documentElement.hasAttribute("data-hidden")).toBe(false);
    } finally {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    }
  });
});

describe("drawer", () => {
  function Host({ onClose }: { onClose: () => void }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>opener</button>
        <Drawer
          open={open}
          title="Details"
          onClose={() => {
            onClose();
            setOpen(false);
          }}
        >
          <p>body</p>
        </Drawer>
      </>
    );
  }

  it("renders nothing while closed", () => {
    render(<Drawer open={false} onClose={() => {}} title="Details" />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is a named glass dialog that takes focus, closes on Escape and gives focus back", () => {
    const onClose = vi.fn();
    render(<Host onClose={onClose} />);
    const opener = screen.getByText("opener");
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole("dialog", { name: "Details" });
    expect(dialog.classList.contains("hv-glass")).toBe(true);
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("leaves Escape to an open modal or palette", () => {
    const onClose = vi.fn();
    render(<Host onClose={onClose} />);
    fireEvent.click(screen.getByText("opener"));
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    document.body.append(modal);
    fireEvent.keyDown(window, { key: "Escape" });
    modal.remove();
    expect(onClose).not.toHaveBeenCalled();
  });
});
