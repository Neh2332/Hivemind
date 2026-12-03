import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectClaudeDialog } from "@/components/ConnectClaude";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { axeViolations, renderView } from "./a11y";

const SECTIONS = ["Permissions", "Models", "Integrations", "Usage limits", "Appearance", "Terminal", "Accounts", "Notifications", "About"];

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

async function show() {
  const view = renderView("settings");
  await settle();
  return view;
}

const readout = () => screen.getByRole("status", { name: "Text size" });

beforeEach(() => {
  useApp.setState({ zoom: 1, motion: "system", screenReader: false, contrast: false, approvalChime: true, finishChime: true });
  useDialogs.setState({ named: null });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("settings view", () => {
  it("settings has no axe violations", async () => {
    const { container } = await show();
    expect(await axeViolations(container)).toEqual([]);
  }, 30_000);

  it("On this page links jump to each section", async () => {
    await show();
    const toc = screen.getByRole("navigation", { name: "On this page" });
    const links = within(toc).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual(SECTIONS);
    for (const link of links) {
      const id = link.getAttribute("href")!.replace(/^#/, "");
      const heading = document.getElementById(id)!;
      expect(heading.tagName).toBe("H2");
      expect(heading.textContent).toBe(link.textContent);
      fireEvent.click(link);
      expect(document.activeElement).toBe(heading);
    }
  });

  it("keyboard: Enter on an On this page link moves focus to that section", async () => {
    const user = userEvent.setup();
    await show();
    const link = within(screen.getByRole("navigation", { name: "On this page" })).getByRole("link", { name: "Notifications" });
    link.focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Notifications" }));
  });

  it("zoom buttons change the percent and name their keys", async () => {
    await show();
    expect(readout().textContent).toBe("100%");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in (Ctrl+=)" }));
    expect(readout().textContent).toBe("110%");
    expect(useApp.getState().zoom).toBe(1.1);
    fireEvent.click(screen.getByRole("button", { name: "Zoom out (Ctrl+-)" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out (Ctrl+-)" }));
    expect(readout().textContent).toBe("90%");
    fireEvent.click(screen.getByRole("button", { name: "Reset zoom to 100%" }));
    expect(readout().textContent).toBe("100%");
    expect(useApp.getState().zoom).toBe(1);
  });

  it("zoom readout goes to 300%", async () => {
    await show();
    const zoomIn = screen.getByRole("button", { name: "Zoom in (Ctrl+=)" });
    for (let i = 0; i < 40; i++) fireEvent.click(zoomIn);
    expect(readout().textContent).toBe("300%");
    expect(useApp.getState().zoom).toBe(3);
    expect(zoomIn.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement === zoomIn || zoomIn.matches(":enabled")).toBe(true);
    const zoomOut = screen.getByRole("button", { name: "Zoom out (Ctrl+-)" });
    for (let i = 0; i < 40; i++) fireEvent.click(zoomOut);
    expect(readout().textContent).toBe("80%");
    expect(zoomOut.getAttribute("aria-disabled")).toBe("true");
    expect(zoomIn.getAttribute("aria-disabled")).toBe("false");
  });

  it("Motion is a SegmentedControl radiogroup with arrow keys", async () => {
    await show();
    const motion = screen.getByRole("radiogroup", { name: "Motion" });
    expect(motion.classList.contains("hm-seg")).toBe(true);
    const radios = within(motion).getAllByRole("radio");
    const start = radios.findIndex((r) => r.getAttribute("aria-checked") === "true");
    radios[start].focus();
    fireEvent.keyDown(radios[start], { key: "ArrowRight" });
    const next = radios[(start + 1) % radios.length];
    expect(document.activeElement).toBe(next);
    expect(next.getAttribute("aria-checked")).toBe("true");
  });

  it("reduce motion and screen reader controls change the store", async () => {
    await show();
    const motion = screen.getByRole("radiogroup", { name: "Motion" });
    fireEvent.click(within(motion).getByRole("radio", { name: "Reduce" }));
    expect(useApp.getState().motion).toBe("reduce");
    expect(within(motion).getByRole("radio", { name: "Reduce" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("switch", { name: "Glass effects" })).toBeNull();
    const reader = screen.getByRole("switch", { name: "Terminal screen reader mode" });
    expect(reader.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(reader.getAttribute("aria-describedby")!)!.textContent).toMatch(/NVDA, JAWS or Narrator/);
    fireEvent.click(reader);
    expect(useApp.getState().screenReader).toBe(true);
  });

  it("has no theme picker and a Higher contrast switch that sets the preference", async () => {
    await show();
    expect(screen.queryByRole("combobox", { name: "Theme" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Shade" })).toBeNull();
    const contrast = screen.getByRole("switch", { name: "Higher contrast" });
    expect(contrast.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(contrast);
    expect(useApp.getState().contrast).toBe(true);
    expect(contrast.getAttribute("aria-checked")).toBe("true");
  });

  it("every select has a visible label", async () => {
    await show();
    const names = screen.getAllByRole("combobox").map((s) => s.getAttribute("id") && document.querySelector(`label[for="${s.id}"]`)?.textContent);
    expect(names).toEqual(["Claude panel position"]);
  });

  it("chimes are switches", async () => {
    await show();
    const approval = screen.getByRole("switch", { name: "Chime for approvals" });
    fireEvent.click(approval);
    expect(useApp.getState().approvalChime).toBe(false);
    expect(approval.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("switch", { name: "Chime when a prompt finishes" }));
    expect(useApp.getState().finishChime).toBe(false);
  });

  it("changing a control never changes the view", async () => {
    const { container } = await show();
    const body = within(container.querySelector<HTMLElement>(".view-body")!);
    for (const sw of body.getAllByRole("switch")) fireEvent.click(sw);
    for (const group of body.getAllByRole("radiogroup")) for (const b of within(group).getAllByRole("radio")) fireEvent.click(b);
    for (const select of body.getAllByRole("combobox") as HTMLSelectElement[])
      for (const o of [...select.options]) fireEvent.change(select, { target: { value: o.value } });
    await settle();
    expect(useApp.getState().view).toBe("settings");
    expect(useDialogs.getState().named).toBeNull();
  });

  it("Keyboard shortcuts… opens the Ctrl+/ dialog", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts… (Ctrl+/)" }));
    expect(useDialogs.getState().named).toBe("shortcuts");
    await settle();
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
  });

  it("Claude Code status shows a symbol and a word", async () => {
    queryClient.setQueryData(["claude-status"], { cli: "C:/bin/claude.exe", cli_found: false, hm: [], targets: [{ target: "claude", ok: true, detail: "" }] });
    await show();
    const status = (word: string) => screen.getByText((_, el) => !!el?.classList.contains("hv-status") && el.textContent?.trim().endsWith(word) === true);
    expect(status("Not found").querySelector('[aria-hidden="true"]')?.textContent).toBe("✕");
    expect(status("Connected").querySelector('[aria-hidden="true"]')?.textContent).toBe("✓");
  });

  it("the Connect dialog shows each target as a symbol and a word", async () => {
    queryClient.setQueryData(["claude-status"], {
      cli: "C:/bin/claude.exe",
      cli_found: true,
      hm: [],
      targets: [
        { target: "claude", ok: true, detail: "claude: registered" },
        { target: "zed", ok: false, detail: "zed: not set up" },
      ],
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ConnectClaudeDialog onClose={() => undefined} />
      </QueryClientProvider>,
    );
    const dialog = screen.getByRole("dialog");
    const words = [...dialog.querySelectorAll(".hv-status")].map((s) => s.textContent?.replace(/\s+/g, " ").trim());
    expect(words).toEqual(["✓ Found", "✓ Connected", "✕ Not connected"]);
    expect(await axeViolations(dialog)).toEqual([]);
  });

  it("without a workspace the Accounts section says to open one for GitHub", async () => {
    renderView("settings");
    useApp.setState({ slug: null });
    await settle();
    const integrations = screen.getByRole("heading", { level: 2, name: "Integrations" }).closest("section")!;
    expect(within(integrations).getByText("Open a workspace to link GitHub.")).toBeTruthy();
  });

  it("the permissions, models and integrations rows open the views that own them", async () => {
    for (const [name, view] of [
      ["Open Security", "security"],
      ["Open Review", "review"],
      ["Open Agents", "team"],
    ] as const) {
      await show();
      fireEvent.click(screen.getByRole("button", { name }));
      expect(useApp.getState().view).toBe(view);
      cleanup();
    }
  });

  it("usage limits says caps have no desktop control", async () => {
    await show();
    const limits = screen.getByRole("heading", { level: 2, name: "Usage limits" }).closest("section")!;
    expect(within(limits).getByText(/Caps per model are set with hm caps in a terminal/)).toBeTruthy();
  });

  it("one h1 and an h2 per section", async () => {
    await show();
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Settings"]);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(SECTIONS);
  });
});
