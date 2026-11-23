import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Backdrop } from "@/components/shell/Backdrop";
import { Drawer } from "@/components/shell/Drawer";
import { Rail } from "@/components/shell/Rail";
import { Sidebar } from "@/components/shell/Sidebar";
import { Workbench } from "@/components/Workbench";
import { ApiClient, setApi } from "@/lib/api";
import { emit, on } from "@/lib/bus";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import type { TerminalInfo } from "@/lib/types";
import { type ViewId, useApp } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { SECTIONS, VIEWS, sectionOf } from "@/views/registry";
import { FIXTURES } from "./fixtures";

const seen = vi.hoisted(() => ({ mounts: 0 }));

vi.mock("@/terminal/XTermView", () => ({ XTermView: () => null }));
vi.mock("@/terminal/ChatView", () => ({ ChatView: () => <div data-testid="chat-view" /> }));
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
  failFirstCreate = false;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const bare = path.split("?")[0];
    if (/\/terminals$/.test(bare)) {
      if (method === "GET") return [] as T;
      this.creates.push(body as Record<string, unknown>);
      if (this.failFirstCreate && this.creates.length === 1) throw new Error("spawn failed");
      const kind = (body as { kind: TerminalInfo["kind"] }).kind;
      return info(`t${this.creates.length}`, true, kind) as T;
    }
    if (/\/input$/.test(bare)) {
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
  localStorage.clear();
  useApp.setState({ slug: "demo", view: "home", panelMode: "hidden", toolsOpen: false, claudeView: "chat", palette: null });
  useToasts.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.motion;
});

describe("rail and sidebar", () => {
  it("renders the brand button and six section buttons with names", async () => {
    render(wrap(<Rail />));
    const nav = screen.getByRole("navigation", { name: "Sections" });
    for (const s of SECTIONS) expect(within(nav).getByRole("button", { name: s.title })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "Go to Hive chat" })).toBeTruthy();
    expect(within(nav).getAllByRole("button")).toHaveLength(SECTIONS.length + 1);
  });

  it("sends each section button to the section's first view", async () => {
    render(wrap(<Rail />));
    for (const s of SECTIONS) {
      fireEvent.click(screen.getByRole("button", { name: s.title }));
      expect(useApp.getState().view, s.id).toBe(s.firstView);
    }
  });

  it("sends the brand button to Hive chat", () => {
    render(wrap(<Rail />));
    fireEvent.click(screen.getByRole("button", { name: "Go to Hive chat" }));
    expect(useApp.getState().view).toBe("chat");
  });

  it.each(VIEWS.filter((v) => v.id !== "chat").map((v) => [v.id] as [ViewId]))("marks one rail link and one sidebar row current in %s", (id) => {
    useApp.setState({ view: id });
    const { container } = render(wrap(<><Rail /><Sidebar section={sectionOf(id)} /></>));
    const rail = container.querySelector(".hv-rail")!;
    const side = container.querySelector(".hv-side")!;
    expect(rail.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    expect(side.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    expect(rail.querySelector('[aria-current="page"]')!.getAttribute("aria-label")).toBe(SECTIONS.find((s) => s.id === sectionOf(id))!.title);
  });

  it("marks Hive chat current in the rail and offers chat actions in the sidebar", () => {
    useApp.setState({ view: "chat" });
    const { container } = render(wrap(<><Rail /><Sidebar section="chat" /></>));
    expect(container.querySelectorAll('.hv-rail [aria-current="page"]')).toHaveLength(1);
    expect(container.querySelectorAll('.hv-side [aria-current="page"]')).toHaveLength(0);
    const restarts: { fresh: boolean }[] = [];
    const offs = [on("terminal:restart", (p) => restarts.push(p)), on("terminal:chats", () => restarts.push({ fresh: false }))];
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Past chats" }));
    offs.forEach((off) => off());
    expect(restarts).toEqual([{ fresh: true }, { fresh: false }]);
  });

  it("disables workspace views in the sidebar and sections in the rail when no workspace is open", () => {
    useApp.setState({ slug: null, view: "home" });
    render(wrap(<><Rail /><Sidebar section="workspaces" /></>));
    const rail = within(screen.getByRole("navigation", { name: "Sections" }));
    const disabled = (b: HTMLElement) => (b as HTMLButtonElement).disabled;
    expect(disabled(screen.getByRole("button", { name: "Team" }))).toBe(true);
    expect(disabled(rail.getByRole("button", { name: "Workspaces" }))).toBe(false);
    expect(disabled(rail.getByRole("button", { name: "Tasks" }))).toBe(true);
    expect(disabled(rail.getByRole("button", { name: "Settings" }))).toBe(false);
  });

  it("shows badges as symbol plus count with a word label", async () => {
    render(wrap(<Rail />));
    await settle();
    expect(screen.getByRole("img", { name: /waiting for you$/ }).textContent).toMatch(/^◐\d+/);
    expect(screen.getByRole("img", { name: "1 agent working" }).textContent).toBe("●1");
    expect(screen.getByRole("img", { name: "1 open security item" }).textContent).toBe("!1");
    const nav = within(screen.getByRole("navigation", { name: "Sections" }));
    expect(nav.getByRole("button", { name: /^Tasks, \d+ waiting for you$/ })).toBeTruthy();
    expect(nav.getByRole("button", { name: "Workspaces, 1 agent working" })).toBeTruthy();
    expect(nav.getByRole("button", { name: "Dev tools, 1 open security item" })).toBeTruthy();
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
    ["terminal:view", () => emit("terminal:view", { view: "terminal" })],
    ["terminal:attach", () => emit("terminal:attach", info("x1", true, "shell"))],
    ["terminal:new-shell", () => emit("terminal:new-shell")],
    ["terminal:chats", () => emit("terminal:chats")],
  ])("%s opens Hive chat and leaves panelMode hidden", async (_name, fire) => {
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

  it("terminal:send keeps the panel hidden and the view, and offers Open chat", async () => {
    useApp.setState({ view: "home", panelMode: "hidden" });
    await tabs();
    await act(async () => emit("terminal:send", { text: "hello", submit: true }));
    await settle();
    expect(fake.inputs).toEqual([{ data: "hello", submit: true }]);
    expect(useApp.getState().panelMode).toBe("hidden");
    expect(useApp.getState().view).toBe("home");
    const toast = useToasts.getState().toasts.find((t) => t.title === "Sent to Claude");
    expect(toast?.action?.label).toBe("Open chat");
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

  it("terminal:resume resumes the given session", async () => {
    fake.failFirstCreate = true;
    await tabs();
    expect(fake.creates).toHaveLength(1);
    await act(async () => emit("terminal:resume", { sessionId: "s-42" }));
    await settle();
    expect(fake.creates).toHaveLength(2);
    expect(fake.creates[1]).toMatchObject({ kind: "manager", session_id: "s-42", replace: true });
  });
});

describe("backdrop", () => {
  it("is hidden from assistive tech and draws the orbs", () => {
    document.documentElement.dataset.theme = "night";
    const { container } = render(<Backdrop />);
    const root = container.querySelector(".hv-backdrop")!;
    expect(root.getAttribute("aria-hidden")).toBe("true");
    expect(root.querySelector(".hv-comb")).toBeTruthy();
    expect(root.querySelector(".hv-orb-top")).toBeTruthy();
    expect(root.querySelector(".hv-orb-bottom")).toBeTruthy();
    expect(root.querySelector(".hv-vignette")).toBeTruthy();
  });

  it("draws no orbs under contrast", () => {
    document.documentElement.dataset.theme = "contrast";
    const { container } = render(<Backdrop />);
    expect(container.querySelector(".hv-orb-top")).toBeNull();
    expect(container.querySelector(".hv-orb-bottom")).toBeNull();
  });

  it("draws no orbs with reduced motion and drops them when the setting changes", async () => {
    document.documentElement.dataset.theme = "night";
    document.documentElement.dataset.motion = "reduce";
    const { container } = render(<Backdrop />);
    expect(container.querySelector(".hv-orb-top")).toBeNull();
    await act(async () => {
      delete document.documentElement.dataset.motion;
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(container.querySelector(".hv-orb-top")).toBeTruthy();
    await act(async () => {
      document.documentElement.dataset.theme = "contrast";
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(container.querySelector(".hv-orb-top")).toBeNull();
  });

  it("marks the root while the window is hidden", () => {
    const { unmount } = render(<Backdrop />);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(document.documentElement.hasAttribute("data-hidden")).toBe(true);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(document.documentElement.hasAttribute("data-hidden")).toBe(false);
    unmount();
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
