import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { Menu } from "@/components/Menu";
import { Toasts } from "@/components/Toasts";
import { ApiClient, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { ask, useDialogs } from "@/lib/dialogs";
import { useFilesNav } from "@/lib/filesNav";
import { queryClient } from "@/lib/queries";
import { toast, useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { CommandBar } from "@/ui/CommandBar";
import { axeViolations } from "./a11y";
import { TOOLKIT_GELATO } from "./fixtures";

let toolkitReply: unknown = { tools: [] };
let tasksReply: unknown[] = [];

class EmptyApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(_method: string, path: string): Promise<T> {
    if (path.endsWith("/toolkit")) return toolkitReply as T;
    if (path.endsWith("/overview")) return { agents: [{ id: "api-worker", name: "api-worker", status: "working" }] } as T;
    if (path.includes("/files/search")) return { hits: [{ path: "src\\app.py", line: 7, text: "  needle = 1" }], engine: "x", truncated: false } as T;
    if (path.includes("/github/pulls")) return { pulls: [{ number: 42, title: "Add needle", author: "nehmat" }], error: "" } as T;
    return (path.includes("/tasks") ? { tasks: tasksReply } : []) as T;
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
  useFilesNav.getState().clear();
  toolkitReply = { tools: [] };
  tasksReply = [];
  queryClient.clear();
});

function renderPalette(slug: string | null = null, mode: "commands" | "tasks" = "commands") {
  useApp.setState({ palette: mode, slug });
  return render(
    <QueryClientProvider client={queryClient}>
      <CommandBar />
    </QueryClientProvider>,
  );
}

const input = () => screen.getByRole("combobox", { name: "Search" });
const pressed = () => screen.getAllByRole("button", { pressed: true }).map((b) => b.textContent);
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });

describe("palette semantics", () => {
  it("input is a combobox controlling a listbox", () => {
    renderPalette();
    const dialog = screen.getByRole("dialog", { name: "Search anything" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(input().getAttribute("aria-expanded")).toBe("true");
    const list = screen.getByRole("listbox");
    expect(input().getAttribute("aria-controls")).toBe(list.id);
    expect(screen.getAllByRole("option").length).toBeGreaterThan(3);
  });

  it("arrow keys move aria-activedescendant and aria-selected", () => {
    renderPalette();
    const options = screen.getAllByRole("option");
    expect(input().getAttribute("aria-activedescendant")).toBe(options[0].id);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    const moved = screen.getAllByRole("option");
    expect(input().getAttribute("aria-activedescendant")).toBe(moved[1].id);
    expect(moved[1].getAttribute("aria-selected")).toBe("true");
    expect(moved[0].getAttribute("aria-selected")).toBe("false");
  });

  it("result count is announced", () => {
    renderPalette();
    const count = screen.getAllByRole("option").length;
    const status = screen.getByRole("status");
    expect(status.classList.contains("sr-only")).toBe(true);
    expect(status.textContent).toBe(`${count} results`);
    fireEvent.change(input(), { target: { value: "keyboard shortcuts" } });
    expect(screen.getByRole("status").textContent).toMatch(/^\d+ results?$/);
  });

  it("an empty result list drops aria-activedescendant", () => {
    renderPalette();
    fireEvent.change(input(), { target: { value: "zzzzqqqxxj" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("No results");
  });

  it("Escape closes and returns focus", async () => {
    const opener = document.createElement("button");
    opener.textContent = "opener";
    document.body.append(opener);
    opener.focus();
    renderPalette();
    await settle();
    expect(document.activeElement).toBe(input());
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(useApp.getState().palette).toBeNull();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("the esc button closes and returns focus to the opener", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    renderPalette();
    fireEvent.click(screen.getByRole("button", { name: "Close search" }));
    expect(useApp.getState().palette).toBeNull();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("clicking an option runs it", () => {
    renderPalette();
    fireEvent.change(input(), { target: { value: "keyboard shortcuts" } });
    fireEvent.click(screen.getByRole("option", { name: /Keyboard shortcuts/ }));
    expect(useApp.getState().palette).toBeNull();
  });
});

describe("command bar scopes", () => {
  it("lists the scope chips, without Gelato orders when the station is off", () => {
    renderPalette();
    const chips = screen.getAllByRole("button", { name: /^(All|@ Agents|Files|# PRs|Gelato orders|> Actions)$/ }).map((b) => b.textContent);
    expect(chips).toEqual(["All", "@ Agents", "Files", "# PRs", "> Actions"]);
  });

  it("shows the Gelato orders chip with an empty state when the station is on", async () => {
    toolkitReply = TOOLKIT_GELATO;
    renderPalette("demo");
    fireEvent.click(await screen.findByRole("button", { name: "Gelato orders" }));
    expect(pressed()).toEqual(["Gelato orders"]);
    expect(screen.getByText("Gelato orders are not available yet.")).toBeTruthy();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  it("Tab and Shift+Tab cycle the scope and keep focus in the input", async () => {
    renderPalette();
    await settle();
    expect(pressed()).toEqual(["All"]);
    expect(fireEvent.keyDown(input(), { key: "Tab" })).toBe(false);
    expect(pressed()).toEqual(["@ Agents"]);
    fireEvent.keyDown(input(), { key: "Tab" });
    expect(pressed()).toEqual(["Files"]);
    fireEvent.keyDown(input(), { key: "Tab", shiftKey: true });
    fireEvent.keyDown(input(), { key: "Tab", shiftKey: true });
    expect(pressed()).toEqual(["All"]);
    fireEvent.keyDown(input(), { key: "Tab", shiftKey: true });
    expect(pressed()).toEqual(["> Actions"]);
    expect(document.activeElement).toBe(input());
  });

  it("typing a prefix switches scope and drops the prefix from the query", () => {
    renderPalette();
    fireEvent.change(input(), { target: { value: ">" } });
    expect(pressed()).toEqual(["> Actions"]);
    expect((input() as HTMLInputElement).value).toBe("");
    expect(screen.getAllByRole("option").every((o) => o.getAttribute("data-type") === "Action")).toBe(true);
    fireEvent.keyDown(input(), { key: "Backspace" });
    expect(pressed()).toEqual(["All"]);
    fireEvent.change(input(), { target: { value: "@" } });
    expect(pressed()).toEqual(["@ Agents"]);
    fireEvent.keyDown(input(), { key: "Backspace" });
    fireEvent.change(input(), { target: { value: "#" } });
    expect(pressed()).toEqual(["# PRs"]);
  });

  it("clicking a chip changes the scope", () => {
    renderPalette();
    fireEvent.click(screen.getByRole("button", { name: "> Actions" }));
    expect(pressed()).toEqual(["> Actions"]);
  });

  it("the PRs scope says so when there is no GitHub repository", () => {
    renderPalette();
    fireEvent.click(screen.getByRole("button", { name: "# PRs" }));
    expect(screen.getByText(/Pull requests are not available/)).toBeTruthy();
  });

  it("shows at most six numbered results", () => {
    renderPalette();
    const rows = screen.getAllByRole("option");
    expect(rows.length).toBeLessThanOrEqual(6);
    expect(rows.map((r) => r.querySelector(".cb-key")!.textContent)).toEqual(rows.map((_, i) => String(i + 1)));
  });
});

describe("command bar data scopes", () => {
  it("opens an agent, a file and a pull request in their views", async () => {
    renderPalette("demo");
    fireEvent.click(screen.getByRole("button", { name: "@ Agents" }));
    fireEvent.click(await screen.findByRole("option", { name: /api-worker/ }));
    expect(useApp.getState().view).toBe("team");

    act(() => useApp.setState({ palette: "commands", view: "home" }));
    fireEvent.click(screen.getByRole("button", { name: "Files" }));
    fireEvent.change(input(), { target: { value: "needle" } });
    fireEvent.click(await screen.findByRole("option", { name: /src\/app\.py:7/ }));
    expect(useApp.getState().view).toBe("files");
    expect(useFilesNav.getState()).toMatchObject({ path: "src/app.py", line: 7 });

    act(() => useApp.setState({ palette: "commands", view: "home" }));
    fireEvent.click(screen.getByRole("button", { name: "# PRs" }));
    fireEvent.click(await screen.findByRole("option", { name: /#42 Add needle/ }));
    expect(useApp.getState().view).toBe("github");
  });
});

describe("command bar keys", () => {
  it("a digit on an empty input opens that result", () => {
    renderPalette();
    expect(fireEvent.keyDown(input(), { key: "3" })).toBe(false);
    expect(useApp.getState().palette).not.toBe("commands");
  });

  it("a digit does not open a result in tasks mode, so a task number can be typed", async () => {
    tasksReply = [
      { id: 1, title: "first", status: "backlog" },
      { id: 12, title: "twelfth", status: "backlog" },
    ];
    renderPalette("demo", "tasks");
    await screen.findByRole("option", { name: /#12 twelfth/ });
    expect(fireEvent.keyDown(input(), { key: "1" })).toBe(true);
    expect(useApp.getState().palette).toBe("tasks");
    expect(useApp.getState().openTask).toBeNull();
    fireEvent.change(input(), { target: { value: "12" } });
    expect(screen.getAllByRole("option")[0].textContent).toContain("#12 twelfth");
    expect(fireEvent.keyDown(input(), { key: "1", altKey: true })).toBe(false);
    expect(useApp.getState().palette).not.toBe("tasks");
  });

  it("a digit after the # prefix does not open the first pull request", async () => {
    renderPalette("demo");
    fireEvent.change(input(), { target: { value: "#" } });
    await screen.findByRole("option", { name: /#42 Add needle/ });
    expect(fireEvent.keyDown(input(), { key: "1" })).toBe(true);
    expect(useApp.getState().palette).toBe("commands");
    expect(useApp.getState().view).not.toBe("github");
  });

  it("digits typed into a query stay in the query, and Alt+digit still opens a result", () => {
    renderPalette();
    fireEvent.change(input(), { target: { value: "go" } });
    expect(fireEvent.keyDown(input(), { key: "2" })).toBe(true);
    expect(useApp.getState().palette).toBe("commands");
    fireEvent.change(input(), { target: { value: "go2" } });
    expect((input() as HTMLInputElement).value).toBe("go2");
    fireEvent.change(input(), { target: { value: "go" } });
    expect(fireEvent.keyDown(input(), { key: "1", altKey: true })).toBe(false);
    expect(useApp.getState().palette).not.toBe("commands");
  });

  it("Ctrl+Enter sends the query to the manager and closes", () => {
    const sent: { text: string; submit?: boolean }[] = [];
    const off = on("terminal:send", (p) => sent.push(p));
    renderPalette();
    fireEvent.keyDown(input(), { key: "Enter", ctrlKey: true });
    expect(sent).toEqual([]);
    fireEvent.change(input(), { target: { value: "plan the login page" } });
    fireEvent.keyDown(input(), { key: "Enter", ctrlKey: true });
    off();
    expect(sent).toEqual([{ text: "plan the login page", submit: true }]);
    expect(useApp.getState().palette).toBeNull();
  });

  it("the Send to manager button is disabled when empty and sends when clicked", () => {
    const sent: { text: string }[] = [];
    const off = on("terminal:send", (p) => sent.push(p));
    renderPalette();
    const button = screen.getByRole("button", { name: "Send to manager" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(input(), { target: { value: "zzzzqqqxxj" } });
    expect(screen.getByText("No matches. Press Enter to ask Manager instead.")).toBeTruthy();
    fireEvent.click(button);
    off();
    expect(sent.map((p) => p.text)).toEqual(["zzzzqqqxxj"]);
  });

  it("Enter with no match sends to the manager", () => {
    const sent: { text: string }[] = [];
    const off = on("terminal:send", (p) => sent.push(p));
    renderPalette();
    fireEvent.change(input(), { target: { value: "zzzzqqqxxj" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    off();
    expect(sent.map((p) => p.text)).toEqual(["zzzzqqqxxj"]);
  });
});

describe("command bar file search", () => {
  it("Enter does nothing while file hits are pending, and Ctrl+Enter still sends", async () => {
    const sent: { text: string }[] = [];
    const off = on("terminal:send", (p) => sent.push(p));
    renderPalette("demo");
    fireEvent.change(input(), { target: { value: "zzzzqqqxxj" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(sent).toEqual([]);
    expect(useApp.getState().palette).toBe("commands");
    fireEvent.keyDown(input(), { key: "Enter", ctrlKey: true });
    off();
    expect(sent.map((p) => p.text)).toEqual(["zzzzqqqxxj"]);
  });

  it("Enter opens the file hit once it arrives", async () => {
    renderPalette("demo");
    fireEvent.change(input(), { target: { value: "zzzzqqqxxj" } });
    await screen.findByRole("option", { name: /src\/app\.py:7/ });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(useFilesNav.getState()).toMatchObject({ path: "src/app.py", line: 7 });
  });
});

describe("overlay axe", () => {
  it(
    "the open command bar, a danger confirm, a menu and toasts have no axe violations",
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
      fireEvent.click(screen.getByRole("button", { name: /^Actions/ }));
      expect(await axeViolations(document.body)).toEqual([]);
      fireEvent.change(input(), { target: { value: "zzzzqqqxxj" } });
      expect(await axeViolations(document.body)).toEqual([]);
    },
    30_000,
  );
});

describe("palette backdrop", () => {
  it("backdrop closes on click, not on press", () => {
    renderPalette();
    const backdrop = document.querySelector(".cb-backdrop") as HTMLElement;
    fireEvent.pointerDown(backdrop);
    fireEvent.mouseDown(backdrop);
    expect(useApp.getState().palette).toBe("commands");
    fireEvent.click(backdrop);
    expect(useApp.getState().palette).toBeNull();
  });

  it("a press inside the bar that ends on the backdrop does not close", () => {
    renderPalette();
    fireEvent.pointerDown(screen.getByRole("dialog", { name: "Search anything" }));
    fireEvent.click(document.querySelector(".cb-backdrop") as HTMLElement);
    expect(useApp.getState().palette).toBe("commands");
  });
});
