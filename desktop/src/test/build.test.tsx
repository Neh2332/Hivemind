import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ShellAlerts } from "@/components/shell/ShellAlerts";
import { ApiClient, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { buildCommands } from "@/lib/commands";
import { useDialogs } from "@/lib/dialogs";
import { applyChange, queryClient } from "@/lib/queries";
import { LiveStream, setStream } from "@/lib/stream";
import { featureSlug } from "@/lib/workflows";
import { useApp } from "@/store";
import { BuildPanel } from "@/views/BuildView";
import { FilesView } from "@/views/FilesView";
import { GitHubView } from "@/views/GitHubView";
import { ToolsDrawer } from "@/views/ToolsDrawer";
import { axeViolations, renderView } from "./a11y";
import { AUTOPILOT, BEADS, FIXTURES, INSTALL_TERMINAL, TOOLKIT } from "./fixtures";

const BUILD_NEXT =
  'Build the next task: run bd ready --json, take the top issue and claim it with bd update <id> --claim. Make the smallest complete change that does it, with a test. Run the project\'s checks. If they pass, close the issue with bd close <id> -r "<one line on what changed>". Report what you changed. If nothing is ready, say so and stop.';
const SENIOR_REVIEW =
  "Senior PR review: use the ponytail-review skill on this branch's changes against the base branch, including uncommitted changes. Fix every finding that is a real problem, re-run the project's checks, and list what you fixed and what you left and why.";
const SHIP_PR =
  "Ship this branch: run the project's tests and stop if any fail. If they pass, commit the work as one Conventional Commits commit (no Co-Authored-By or generated-by lines), push the branch, then open a pull request with gh pr create, or update the existing one with gh pr edit, with a description of what changed, why and how to test it. Print the PR URL.";
const BUILD_ONE =
  'Build Beads issue bd-1 (Validate email field): claim it with bd update bd-1 --claim. Make the smallest complete change that does it, with a test. Run the project\'s checks. If they pass, close it with bd close bd-1 -r "<one line on what changed>". Report what you changed.';
const PLAN = (feature: string, slug: string) =>
  `Plan this feature with the BMAD method: ${feature}\n\nWork through the phases in order and keep each one short: analyst brief, PM PRD, architecture, then epics and stories. Use the BMAD skills if they are installed (bmad-agent-analyst, bmad-prd, bmad-architecture, bmad-create-epics-and-stories); otherwise play each role yourself. Write the PRD to docs/specs/${slug}/prd.md and the architecture to docs/specs/${slug}/architecture.md. Then create one Beads issue per story with bd create (type story, under one epic issue for the feature, with blocked-by dependencies where a story needs another first) and print the list of issue ids.`;

class FakeApi extends ApiClient {
  calls: { method: string; path: string; body: unknown }[] = [];
  extra: [RegExp, unknown][] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.calls.push({ method, path, body });
    const bare = path.split("?")[0];
    for (const [re, value] of [...this.extra, ...FIXTURES]) if (re.test(bare)) return structuredClone(value) as T;
    if (method !== "GET") return { ok: true, message: "done" } as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;
let sent: { text: string; submit?: boolean }[];
let attached: unknown[];
let restarts: unknown[];
let offs: (() => void)[];

const settle = (ms = 60) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const posts = (suffix: string) => fake.calls.filter((c) => c.method !== "GET" && c.path.endsWith(suffix));

async function mount(ui: React.ReactNode) {
  render(
    <QueryClientProvider client={queryClient}>
      {ui}
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
}

async function click(el: HTMLElement) {
  await act(async () => {
    fireEvent.click(el);
    await new Promise((r) => setTimeout(r, 30));
  });
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  setStream(new LiveStream(fake));
  useApp.setState({ slug: "demo", view: "build", toolsOpen: false });
  sent = [];
  attached = [];
  restarts = [];
  offs = [on("terminal:send", (p) => sent.push(p)), on("terminal:attach", (p) => attached.push(p)), on("terminal:restart", (p) => restarts.push(p))];
});

afterEach(() => {
  for (const off of offs) off();
  vi.unstubAllGlobals();
  cleanup();
  queryClient.clear();
  useDialogs.setState({ confirm: null, named: null });
});

describe("workflow buttons", () => {
  it("each button sends its exact prompt", async () => {
    await mount(<BuildPanel />);
    await click(screen.getByRole("button", { name: /Build next task/ }));
    await click(screen.getByRole("button", { name: /Senior PR review/ }));
    await click(screen.getByRole("button", { name: /Ship PR/ }));
    expect(sent).toEqual([
      { text: BUILD_NEXT, submit: true },
      { text: SENIOR_REVIEW, submit: true },
      { text: SHIP_PR, submit: true },
    ]);
  });

  it("Plan feature asks for a description and uses the slug rule", async () => {
    await mount(<BuildPanel />);
    expect(screen.getByText(/BMAD skills are not installed; Claude plays the roles itself/)).toBeTruthy();
    await click(screen.getByRole("button", { name: /Plan feature \(BMAD\)/ }));
    const feature = "Add Dark mode to the Settings page, please!";
    fireEvent.change(screen.getByPlaceholderText(/Let users reset their password/), { target: { value: feature } });
    await click(screen.getByRole("button", { name: "Send to Claude" }));
    expect(sent).toEqual([{ text: PLAN(feature, "add-dark-mode-to-the-settings"), submit: true }]);
  });

  it("the slug keeps six words, 48 characters and falls back to feature", () => {
    expect(featureSlug("  Hello, World!  ")).toBe("hello-world");
    expect(featureSlug("one two three four five six seven")).toBe("one-two-three-four-five-six");
    expect(featureSlug("")).toBe("feature");
    expect(featureSlug("!!! ???")).toBe("feature");
    const long = featureSlug("internationalization localization configuration administration a b");
    expect(long.length).toBeLessThanOrEqual(48);
    expect(long.endsWith("-")).toBe(false);
  });

  it("palette commands send the same prompts and open the tools", async () => {
    const cmds = buildCommands();
    const ids = cmds.filter((c) => c.group === "Build").map((c) => c.id);
    expect(ids).toEqual(["build.plan", "build.next", "build.review", "build.ship", "build.autopilot", "build.tools"]);
    await cmds.find((c) => c.id === "build.next")!.run();
    await cmds.find((c) => c.id === "build.ship")!.run();
    await cmds.find((c) => c.id === "build.tools")!.run();
    expect(sent.map((s) => s.text)).toEqual([BUILD_NEXT, SHIP_PR]);
    expect(useApp.getState().toolsOpen).toBe(true);
  });

  it("the Autopilot command starts it when it is off", async () => {
    await buildCommands().find((c) => c.id === "build.autopilot")!.run();
    expect(posts("/autopilot/start")).toHaveLength(1);
  });
});

describe("Autopilot card", () => {
  it("shows state and breaker as words and posts start with the limits", async () => {
    await mount(<BuildPanel />);
    const card = screen.getByRole("region", { name: "Autopilot" });
    expect(within(card).getByText("○ off")).toBeTruthy();
    expect(within(card).getByText("✓ breaker closed")).toBeTruthy();
    expect(within(card).getByText("0 / 25")).toBeTruthy();
    expect(within(card).queryByRole("button", { name: /Reset/ })).toBeNull();
    await click(within(card).getByRole("button", { name: /Turn on/ }));
    expect(posts("/autopilot/start").map((c) => c.body)).toEqual([{ max_loops: 25, max_per_hour: 30 }]);
  });

  it("shows Reset only when the breaker is not closed", async () => {
    fake.extra = [[/\/autopilot$/, { ...AUTOPILOT, on: false, state: "open", breaker: "open", last_reason: "3 loops without progress" }]];
    await mount(<BuildPanel />);
    const card = screen.getByRole("region", { name: "Autopilot" });
    expect(within(card).getByText("✗ breaker open")).toBeTruthy();
    expect(within(card).getByText("3 loops without progress")).toBeTruthy();
    await click(within(card).getByRole("button", { name: /Reset/ }));
    expect(posts("/autopilot/reset")).toHaveLength(1);
  });

  it("Turn off posts stop while it runs", async () => {
    fake.extra = [[/\/autopilot$/, { ...AUTOPILOT, on: true, state: "running", loops: 3, last_status: "AUTOPILOT: continue" }]];
    await mount(<BuildPanel />);
    expect(screen.getByText("● running")).toBeTruthy();
    expect(screen.getByText("AUTOPILOT: continue")).toBeTruthy();
    await click(screen.getByRole("button", { name: /Turn off/ }));
    expect(posts("/autopilot/stop")).toHaveLength(1);
  });

  it("says Beads is not set up and disables Turn on", async () => {
    fake.extra = [[/\/beads$/, { ...BEADS, available: false, initialized: false, ready: [], issues: [], error: "bd was not found" }]];
    await mount(<BuildPanel />);
    expect(screen.getByText(/Beads is not set up, so Autopilot/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Turn on/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("bd was not found")).toBeTruthy();
    await click(screen.getByRole("button", { name: /Open tools/ }));
    expect(useApp.getState().toolsOpen).toBe(true);
  });
});

describe("Build accessibility", () => {
  it("build has no axe violations", async () => {
    const { container } = renderView("build");
    await settle();
    expect(await axeViolations(container)).toEqual([]);
  }, 30_000);

  it("Autopilot status is a word", async () => {
    fake.extra = [[/\/autopilot$/, { ...AUTOPILOT, on: true, state: "waiting" }]];
    await mount(<BuildPanel />);
    const card = screen.getByRole("region", { name: "Autopilot" });
    const status = within(card).getByRole("status");
    expect(status.textContent).toBe("Autopilot ◐ waiting");
  });

  it("issue rows are list items with separate buttons", async () => {
    await mount(<BuildPanel />);
    const row = screen.getByTestId("bead-bd-1");
    expect(row.tagName).toBe("LI");
    expect(row.getAttribute("role")).toBeNull();
    expect(row.querySelectorAll("button button")).toHaveLength(0);
    const select = within(row).getByRole("button", { name: /^bd-1 Validate email field/ });
    expect(select.getAttribute("aria-current")).toBeNull();
    expect(select.hasAttribute("aria-pressed")).toBe(false);
  });

  it("one primary action and section headings", async () => {
    await mount(<BuildPanel />);
    expect(Array.from(document.querySelectorAll(".hm-btn--primary")).map((b) => b.textContent?.trim())).toEqual(["Build next task"]);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent?.trim())).toEqual(["Workflows", "Autopilot", "Beads backlog"]);
  });

  it("row actions include the item name", async () => {
    await mount(<BuildPanel />);
    const row = screen.getByTestId("bead-bd-1");
    expect(within(row).getByRole("button", { name: "Build this: bd-1 Validate email field" })).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Close bd-1 Validate email field" })).toBeTruthy();
  });

  it("the keyboard selects an issue", async () => {
    const user = userEvent.setup();
    await mount(<BuildPanel />);
    const select = within(screen.getByTestId("bead-bd-1")).getByRole("button", { name: /^bd-1 Validate email field/ });
    select.focus();
    await act(async () => {
      await user.keyboard("{Enter}");
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(select.getAttribute("aria-current")).toBe("true");
    expect(posts("/context").map((c) => c.body)).toEqual([{ kind: "issue", label: "bd-1 Validate email field" }]);
  });

  it("an empty tab shows an empty state with an action", async () => {
    fake.extra = [[/\/beads$/, { ...BEADS, ready: [] }]];
    await mount(<BuildPanel />);
    expect(screen.getByRole("heading", { level: 2, name: "Nothing is ready" })).toBeTruthy();
    await click(screen.getByRole("button", { name: "Plan a feature…" }));
    expect(screen.getByPlaceholderText(/Let users reset their password/)).toBeTruthy();
  });
});

describe("Beads panel", () => {
  it("shows counts in the tabs and filters by status", async () => {
    await mount(<BuildPanel />);
    expect(screen.getByText("closed 1 of 4")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Ready (1)" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "In progress (1)" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Blocked (1)" })).toBeTruthy();
    expect(screen.queryByText("Hook up the API")).toBeNull();
    await click(screen.getByRole("tab", { name: "Blocked (1)" }));
    expect(screen.getByText("Hook up the API")).toBeTruthy();
    expect(screen.getByText("! blocked")).toBeTruthy();
    await click(screen.getByRole("tab", { name: "All (4)" }));
    expect(screen.getByText("✓ closed")).toBeTruthy();
    expect(within(screen.getByTestId("bead-bd-4")).queryByRole("button", { name: /Build this/ })).toBeNull();
  });

  it("status tabs are a tablist with arrow keys", async () => {
    const user = userEvent.setup();
    await mount(<BuildPanel />);
    const tabs = within(screen.getByRole("tablist", { name: "Issue status" })).getAllByRole("tab");
    const panel = screen.getByRole("tabpanel");
    expect(tabs[0].getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(tabs[0].id);
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1, -1]);
    tabs[0].focus();
    await act(async () => {
      await user.keyboard("{End}");
    });
    expect(document.activeElement).toBe(tabs[3]);
    expect(tabs[3].getAttribute("aria-selected")).toBe("true");
    expect(within(screen.getByRole("tabpanel")).getByText("✓ closed")).toBeTruthy();
    await act(async () => {
      await user.keyboard("{ArrowRight}");
    });
    expect(document.activeElement).toBe(tabs[0]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
  });

  it("status tabs use the compact SegmentedControl", async () => {
    await mount(<BuildPanel />);
    expect(screen.getByRole("tablist", { name: "Issue status" }).className).toBe("hm-seg hm-seg--compact build-tabs");
  });

  it("Build this sends the issue prompt and selecting reports the issue", async () => {
    await mount(<BuildPanel />);
    const row = screen.getByTestId("bead-bd-1");
    expect(within(row).getByText("P1")).toBeTruthy();
    await click(within(row).getByRole("button", { name: /^bd-1 Validate email field/ }));
    expect(posts("/context").map((c) => c.body)).toEqual([{ kind: "issue", label: "bd-1 Validate email field" }]);
    await click(within(row).getByRole("button", { name: /Build this/ }));
    expect(sent).toEqual([{ text: BUILD_ONE, submit: true }]);
  });

  it("Close asks for a reason and posts it", async () => {
    await mount(<BuildPanel />);
    await click(within(screen.getByTestId("bead-bd-1")).getByRole("button", { name: /Close/ }));
    fireEvent.change(screen.getByPlaceholderText("What changed"), { target: { value: "Added the check" } });
    await click(screen.getByRole("button", { name: "Close issue" }));
    expect(posts("/beads/bd-1/status").map((c) => c.body)).toEqual([{ action: "close", reason: "Added the check" }]);
  });

  it("New task posts the dialog body", async () => {
    await mount(<BuildPanel />);
    await click(screen.getByRole("button", { name: /New task/ }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Validate the password" } });
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "story" } });
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "At least 12 characters" } });
    fireEvent.change(screen.getByLabelText("Blocked by"), { target: { value: "bd-1, bd-2" } });
    await click(screen.getByRole("button", { name: "Create" }));
    expect(fake.calls.filter((c) => c.method === "POST" && c.path.endsWith("/beads")).map((c) => c.body)).toEqual([
      { title: "Validate the password", type: "story", priority: 1, description: "At least 12 characters", blocked_by: ["bd-1", "bd-2"] },
    ]);
    expect(useDialogs.getState().named).toBeNull();
  });
});

describe("tools drawer", () => {
  it("shows a word and a symbol for every state", async () => {
    await mount(<ToolsDrawer slug="demo" onClose={() => undefined} />);
    for (const id of ["git", "claude", "uv", "node", "serena", "context7", "ponytail"]) expect(within(screen.getByTestId(`tool-${id}`)).getByText("✓ ready")).toBeTruthy();
    expect(screen.getAllByText("✗ missing").length).toBe(2);
    expect(screen.getByText("! needs sign-in")).toBeTruthy();
    expect(screen.getByText("○ off")).toBeTruthy();
  });

  it("Install starts the installer and attaches its terminal", async () => {
    await mount(<ToolsDrawer slug="demo" onClose={() => undefined} />);
    await click(within(screen.getByTestId("tool-beads")).getByRole("button", { name: /Install/ }));
    expect(posts("/toolkit/install/beads")).toHaveLength(1);
    expect(attached).toEqual([INSTALL_TERMINAL]);
  });

  it("Sign in for gh uses the GitHub sign-in route", async () => {
    await mount(<ToolsDrawer slug="demo" onClose={() => undefined} />);
    await click(within(screen.getByTestId("tool-gh")).getByRole("button", { name: /Sign in/ }));
    expect(posts("/github/auth/login")).toHaveLength(1);
  });

  it("the switch patches the tool", async () => {
    await mount(<ToolsDrawer slug="demo" onClose={() => undefined} />);
    await click(within(screen.getByTestId("tool-playwright")).getByRole("button", { name: /Playwright is off/ }));
    await click(within(screen.getByTestId("tool-serena")).getByRole("button", { name: /Serena is on/ }));
    expect(fake.calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([
      { tool: "playwright", enabled: true },
      { tool: "serena", enabled: false },
    ]);
  });

  it("Re-check posts ensure and Restart restarts Claude", async () => {
    await mount(<ToolsDrawer slug="demo" onClose={() => undefined} />);
    await click(screen.getByRole("button", { name: /Re-check/ }));
    expect(posts("/toolkit/ensure")).toHaveLength(1);
    await click(screen.getByRole("button", { name: /Restart Claude to load changes/ }));
    expect(restarts).toEqual([{ fresh: false }]);
  });

  it("hides Restart when nothing changed and closes on Esc", async () => {
    fake.extra = [[/\/toolkit$/, { ...TOOLKIT, restart_needed: false }]];
    const onClose = vi.fn();
    await mount(<ToolsDrawer slug="demo" onClose={onClose} />);
    expect(screen.queryByRole("button", { name: /Restart Claude/ })).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("shell alert chips", () => {
  it("shows missing tools and opens the drawer", async () => {
    await mount(<ShellAlerts />);
    await click(screen.getByRole("button", { name: /Tools missing/ }));
    expect(useApp.getState().toolsOpen).toBe(true);
    expect(screen.queryByText(/Autopilot/)).toBeNull();
  });

  it("shows nothing about tools when none are missing and shows Autopilot while it is on", async () => {
    fake.extra = [
      [/\/toolkit$/, { ...TOOLKIT, summary: { ready: 9, missing: 0 } }],
      [/\/autopilot$/, { ...AUTOPILOT, on: true, state: "waiting" }],
    ];
    useApp.setState({ view: "board" });
    await mount(<ShellAlerts />);
    expect(screen.queryByRole("button", { name: /Tools/ })).toBeNull();
    await click(screen.getByRole("button", { name: /Autopilot waiting/ }));
    expect(useApp.getState().view).toBe("build");
  });
});

describe("selection reports", () => {
  it("GitHub reports the selected pull request", async () => {
    await mount(<GitHubView />);
    await settle(100);
    expect(posts("/context").map((c) => c.body)).toContainEqual({ kind: "pr", label: "PR #7 Dark mode" });
  });

  it("Files reports the opened file", async () => {
    await mount(<FilesView />);
    await click(await screen.findByText("README.md"));
    expect(posts("/context").map((c) => c.body)).toEqual([{ kind: "file", label: "README.md" }]);
  });

  it("topics refresh toolkit, autopilot and beads", () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    applyChange("demo", ["toolkit", "autopilot", "events"]);
    const keys = spy.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
    expect(keys).toEqual(expect.arrayContaining([JSON.stringify(["toolkit", "demo"]), JSON.stringify(["autopilot", "demo"]), JSON.stringify(["beads", "demo"])]));
    spy.mockRestore();
  });
});
