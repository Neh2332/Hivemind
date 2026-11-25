import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { ToolsDrawer } from "@/views/ToolsDrawer";
import { axeViolations } from "./a11y";
import { FIXTURES, TOOLKIT } from "./fixtures";

const gelato = (state: string, extra: Record<string, unknown> = {}) => ({
  id: "gelato",
  label: "Gelato",
  purpose: "Drive the Gelato Connect skills from a Hivemind section.",
  state,
  version: "",
  detail: "",
  installable: false,
  toggle: true,
  enabled: true,
  optional: true,
  ...extra,
});

class FakeApi extends ApiClient {
  toolkit: unknown = TOOLKIT;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    const bare = path.split("?")[0];
    if (/\/toolkit$/.test(bare)) return structuredClone(this.toolkit) as T;
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    if (method !== "GET") return { ok: true, message: "done" } as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;

const settle = (ms = 60) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

function Host() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Tools</button>
      {open && <ToolsDrawer slug="demo" onClose={() => setOpen(false)} />}
    </>
  );
}

async function mount(ui: React.ReactNode) {
  const r = render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
  await settle();
  return r;
}

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  useApp.setState({ slug: "demo" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("ToolsDrawer", () => {
  it("tools drawer traps and returns focus", async () => {
    await mount(<Host />);
    const opener = screen.getByRole("button", { name: "Tools" });
    opener.focus();
    fireEvent.click(opener);
    await settle();
    const dialog = screen.getByRole("dialog", { name: "Environment and tools" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    const buttons = within(dialog).getAllByRole("button");
    const last = buttons[buttons.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0], { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("Gelato row reads Gelato with a symbol and word", async () => {
    fake.toolkit = { ...TOOLKIT, tools: [...TOOLKIT.tools, gelato("ready", { version: "1.2.0" })] };
    await mount(<ToolsDrawer slug="demo" onClose={() => undefined} />);
    const row = screen.getByTestId("tool-gelato");
    expect(within(row).getByRole("heading", { level: 3, name: "Gelato" })).toBeTruthy();
    expect(within(row).getByText("✓ ready")).toBeTruthy();
  });

  it("optional Gelato without the plugin shows Not installed in info tone", async () => {
    const hint = "Install the Gelato Connect skills, then press Re-check.";
    fake.toolkit = { ...TOOLKIT, tools: [...TOOLKIT.tools, gelato("missing", { detail: hint })] };
    await mount(<ToolsDrawer slug="demo" onClose={() => undefined} />);
    const row = screen.getByTestId("tool-gelato");
    const badge = within(row).getByText("○ Not installed");
    expect(badge.className).toContain("info");
    expect(badge.className).not.toMatch(/warning|danger/);
    expect(within(row).queryByText(/missing/i)).toBeNull();
    expect(within(row).getByText(hint)).toBeTruthy();
    expect(row.getAttribute("aria-describedby")).toBe(within(row).getByText(hint).id);
  });

  it("a required missing tool still reads missing", async () => {
    await mount(<ToolsDrawer slug="demo" onClose={() => undefined} />);
    expect(within(screen.getByTestId("tool-beads")).getByText("✗ missing").className).toContain("danger");
  });

  it("row actions include the tool name", async () => {
    await mount(<ToolsDrawer slug="demo" onClose={() => undefined} />);
    expect(within(screen.getByTestId("tool-beads")).getByRole("button", { name: "Install Beads" })).toBeTruthy();
    expect(within(screen.getByTestId("tool-gh")).getByRole("button", { name: "Sign in to GitHub CLI" })).toBeTruthy();
  });

  it("the tools drawer has no axe violations", async () => {
    fake.toolkit = { ...TOOLKIT, tools: [...TOOLKIT.tools, gelato("missing", { detail: "hint" })] };
    const { container } = await mount(<ToolsDrawer slug="demo" onClose={() => undefined} />);
    expect(await axeViolations(container)).toEqual([]);
  });
});
