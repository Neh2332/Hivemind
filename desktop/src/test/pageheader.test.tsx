import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LivePill } from "@/components/shell/LivePill";
import { PageHeader } from "@/components/shell/PageHeader";
import { ShellAlerts } from "@/components/shell/ShellAlerts";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { LiveStream, setStream } from "@/lib/stream";
import { useApp } from "@/store";
import { AUTOPILOT, FIXTURES, SYNC, TOOLKIT } from "./fixtures";

const overview = FIXTURES.find(([re]) => String(re).endsWith("overview$/"))![1] as Record<string, unknown>;

const NORMAL: [RegExp, unknown][] = [
  [/\/overview$/, { ...overview, approvals: 0, open_security: 0, paused: false }],
  [/\/toolkit$/, { ...TOOLKIT, summary: { ready: 9, missing: 0 } }],
  [/\/autopilot$/, AUTOPILOT],
  [/\/git\/sync$/, { ...SYNC, ahead: 0, behind: 0 }],
];

class FakeApi extends ApiClient {
  extra: [RegExp, unknown][] = [];
  auto: unknown = { on: false, until: 0 };
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    const bare = path.split("?")[0];
    if (bare === "/api/approvals/auto") {
      if (this.auto === "fail") throw new Error("down");
      return structuredClone(this.auto) as T;
    }
    if (method !== "GET") return { ok: true } as T;
    for (const [re, value] of [...this.extra, ...NORMAL, ...FIXTURES]) if (re.test(bare)) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;

const settle = (ms = 80) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const wrap = (node: React.ReactNode) => <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>;

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  setStream(new LiveStream(fake));
  useApp.setState({ slug: "demo", view: "board", toolsOpen: false });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("PageHeader", () => {
  it("renders the title as a heading and the actions inside .view-header", async () => {
    const { container } = render(wrap(<PageHeader title="Board" actions={<button className="btn primary">New task</button>} />));
    await settle();
    expect(screen.getByRole("heading", { level: 1, name: "Board" })).toBeTruthy();
    const header = container.querySelector(".view-header") as HTMLElement;
    expect(within(header).getByRole("button", { name: "New task" }).className).toContain("primary");
    expect(container.querySelector(".view-header .btn.primary")?.textContent).toBe("New task");
  });

  it("lists the views of the group in a menu and switches view", async () => {
    render(wrap(<PageHeader title="Board" />));
    await settle();
    fireEvent.click(screen.getByTitle("Views in Work"));
    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((i) => i.textContent)).toEqual(["Claude", "Board", "Review", "Plans", "Build", "Inbox", "Notes", "Team", "Channels", "Security"]);
    expect(items[1].getAttribute("aria-checked")).toBe("true");
    fireEvent.click(items[3]);
    expect(useApp.getState().view).toBe("plans");
  });

  it("has no views menu for a view outside every group", async () => {
    useApp.setState({ view: "notifications" });
    const { container } = render(wrap(<PageHeader title="Notifications" />));
    await settle();
    expect(container.querySelector(".views-menu")).toBeNull();
  });

  it("has no views menu when the other views need a workspace and none is open", async () => {
    useApp.setState({ slug: null, view: "home" });
    const { container } = render(wrap(<PageHeader title="Workspaces" />));
    await settle();
    expect(container.querySelector(".views-menu")).toBeNull();
  });
});

interface Case {
  name: string;
  word: RegExp;
  setup: () => void;
  after: () => boolean;
}

const CASES: Case[] = [
  {
    name: "autopilot on",
    word: /^↻ Autopilot on$/,
    setup: () => void (fake.extra = [[/\/autopilot$/, { ...AUTOPILOT, on: true, state: "running" }]]),
    after: () => useApp.getState().view === "build",
  },
  {
    name: "autopilot stopped by the breaker",
    word: /^! Autopilot stopped$/,
    setup: () => void (fake.extra = [[/\/autopilot$/, { ...AUTOPILOT, on: true, state: "open" }]]),
    after: () => useApp.getState().view === "build",
  },
  {
    name: "autopilot waiting",
    word: /^◐ Autopilot waiting$/,
    setup: () => void (fake.extra = [[/\/autopilot$/, { ...AUTOPILOT, on: true, state: "waiting" }]]),
    after: () => useApp.getState().view === "build",
  },
  {
    name: "auto-approve on",
    word: /^! Auto-approve on$/,
    setup: () => void (fake.auto = { on: true, until: Date.now() / 1000 + 3600 }),
    after: () => useApp.getState().view === "security",
  },
  {
    name: "tools missing",
    word: /^! Tools missing$/,
    setup: () => void (fake.extra = [[/\/toolkit$/, TOOLKIT]]),
    after: () => useApp.getState().toolsOpen,
  },
  {
    name: "paused",
    word: /^⏸ Paused$/,
    setup: () => void (fake.extra = [[/\/overview$/, { ...overview, approvals: 0, open_security: 0, paused: true }]]),
    after: () => useApp.getState().view === "team",
  },
  {
    name: "approvals waiting",
    word: /^! 2 approvals$/,
    setup: () => void (fake.extra = [[/\/overview$/, { ...overview, approvals: 2, open_security: 0 }]]),
    after: () => useApp.getState().view === "review",
  },
  {
    name: "one approval waiting",
    word: /^! 1 approval$/,
    setup: () => void (fake.extra = [[/\/overview$/, { ...overview, approvals: 1, open_security: 0 }]]),
    after: () => useApp.getState().view === "review",
  },
  {
    name: "open security",
    word: /^! 1 security$/,
    setup: () => void (fake.extra = [[/\/overview$/, { ...overview, approvals: 0, open_security: 1 }]]),
    after: () => useApp.getState().view === "security",
  },
  {
    name: "behind",
    word: /^↓ Behind 3$/,
    setup: () => void (fake.extra = [[/\/git\/sync$/, { ...SYNC, ahead: 0, behind: 3 }]]),
    after: () => useApp.getState().view === "git",
  },
  {
    name: "diverged",
    word: /^↕ Diverged$/,
    setup: () => void (fake.extra = [[/\/git\/sync$/, { ...SYNC, ahead: 1, behind: 2 }]]),
    after: () => useApp.getState().view === "git",
  },
];

describe("ShellAlerts", () => {
  it("renders nothing in the normal fixture", async () => {
    const { container } = render(wrap(<ShellAlerts />));
    await settle();
    expect(container.querySelector(".shell-alerts")).toBeNull();
    expect(container.textContent).toBe("");
  });

  it.each(CASES)("$name shows symbol and word and opens its place", async ({ word, setup, after }) => {
    setup();
    render(wrap(<ShellAlerts />));
    await settle();
    const chips = screen.getAllByRole("button");
    expect(chips).toHaveLength(1);
    const chip = chips[0];
    expect(chip.textContent?.trim()).toMatch(word);
    expect(chip.textContent).toMatch(/^[^\w\s]\s?\S/);
    expect(chip.getAttribute("title")).toBeTruthy();
    fireEvent.click(chip);
    expect(after()).toBe(true);
  });

  it("marks auto-approve as unknown when it cannot be read", async () => {
    fake.auto = "fail";
    render(wrap(<ShellAlerts />));
    await settle();
    const chip = screen.getByRole("button", { name: /Auto-approve unknown/ });
    expect(chip.textContent).toMatch(/^[^\w\s]\s?\S/);
    fireEvent.click(chip);
    expect(useApp.getState().view).toBe("security");
  });

  it("shows several alerts together, each its own button", async () => {
    fake.extra = [
      [/\/overview$/, { ...overview, approvals: 2, open_security: 1, paused: true }],
      [/\/git\/sync$/, { ...SYNC, ahead: 0, behind: 3 }],
    ];
    render(wrap(<ShellAlerts />));
    await settle();
    expect(screen.getAllByRole("button").map((b) => b.textContent?.trim())).toEqual(["⏸ Paused", "! 2 approvals", "! 1 security", "↓ Behind 3"]);
  });

  it("shows nothing about the workspace when none is open", async () => {
    useApp.setState({ slug: null });
    fake.extra = [[/\/toolkit$/, TOOLKIT]];
    const { container } = render(wrap(<ShellAlerts />));
    await settle();
    expect(container.querySelector(".shell-alerts")).toBeNull();
  });
});

describe("status bar removal", () => {
  const css = (...parts: string[]) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", ...parts), "utf8");

  it("drops the status bar tokens and rules", () => {
    const tokens = css("styles", "midnight.css");
    expect(tokens).not.toContain("--statusbar-h");
    expect(tokens).not.toContain("--activity-w");
    expect(css("components", "Shell.css")).not.toContain(".statusbar");
  });

  it("no longer ships a StatusBar component", () => {
    expect(existsSync(join(dirname(fileURLToPath(import.meta.url)), "..", "components", "StatusBar.tsx"))).toBe(false);
  });
});

describe("LivePill", () => {
  const withStream = (connected: boolean) => {
    let handler: (on: boolean) => void = () => {};
    setStream({ connected, onStatus: (h: (on: boolean) => void) => ((handler = h), () => {}) } as unknown as LiveStream);
    return (on: boolean) => handler(on);
  };

  it("says Live with a symbol while connected and Offline after a drop", async () => {
    const flip = withStream(true);
    render(<LivePill />);
    expect(screen.getByText("Live").closest(".live-pill")?.textContent).toBe("● Live");
    await act(async () => flip(false));
    expect(screen.getByText("Offline").closest(".live-pill")?.textContent).toBe("○ Offline");
  });

  it("starts Offline when the stream is not connected", () => {
    withStream(false);
    render(<LivePill />);
    expect(screen.getByText("Offline").closest(".live-pill")?.textContent).toBe("○ Offline");
  });
});
