import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, setApi } from "@/lib/api";
import { devUrl } from "@/lib/chat";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import type { Shell } from "@/lib/types";
import { PREVIEW_SANDBOX, PreviewTab } from "@/terminal/PreviewTab";

const opened = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock("@/lib/open", () => ({ openExternal: async (u: string) => void opened.urls.push(u) }));

function shell(over: Partial<Shell>): Shell {
  return {
    id: "bdev0001",
    tool: "Bash",
    command: "npm run dev",
    description: "Start the dev server",
    title: "Dev server",
    kind: "server",
    label: "Dev server",
    session_id: "",
    cwd: "C:/demo",
    agent: "manager",
    task: null,
    started: Date.now() / 1000 - 30,
    stopped: null,
    stopped_by: null,
    ended: null,
    status: "running",
    pids: [11],
    processes: [{ pid: 11, name: "node.exe" }],
    has_output: true,
    size: 10,
    can_stop: true,
    ...over,
  };
}

let shells: Shell[] = [];
let outputs: Record<string, string> = {};

class FakeApi extends ApiClient {
  calls: string[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    this.calls.push(`${method} ${path}`);
    const bare = path.split("?")[0];
    const out = bare.match(/\/shells\/([a-z0-9]+)\/output$/);
    if (out) {
      const text = outputs[out[1]] ?? "";
      return { text, offset: text.length, size: text.length, start: 0, more: false, missing: false } as T;
    }
    if (bare.endsWith("/shells") && method === "GET") return structuredClone(shells) as T;
    return { ok: true } as T;
  }
}

let fake: FakeApi;

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  opened.urls = [];
  shells = [shell({})];
  outputs = {};
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useDialogs.setState({ confirm: null });
});

async function settle(ms = 60) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function mountPreview() {
  render(
    <QueryClientProvider client={queryClient}>
      <PreviewTab slug="demo" />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
}

describe("devUrl", () => {
  it("finds the address in Vite output", () => {
    const text = "  VITE v5.4.0  ready in 312 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host to expose\n";
    expect(devUrl(text)).toBe("http://localhost:5173/");
  });

  it("finds the address in Next output", () => {
    const text = "   ▲ Next.js 14.2.3\n   - Local:        http://localhost:3000\n   - Environments: .env\n\n ✓ Ready in 2.1s\n";
    expect(devUrl(text)).toBe("http://localhost:3000");
  });

  it("finds the address in Django output", () => {
    const text = "Django version 5.0, using settings 'app.settings'\nStarting development server at http://127.0.0.1:8000/\nQuit the server with CTRL-BREAK.\n";
    expect(devUrl(text)).toBe("http://127.0.0.1:8000/");
  });

  it("takes the last address and ignores colour codes", () => {
    expect(devUrl("Local: http://localhost:5173/\nPort in use, now http://localhost:\x1b[1m5174\x1b[22m/\n")).toBe("http://localhost:5174/");
  });

  it("shows 0.0.0.0 as localhost and ignores other hosts", () => {
    expect(devUrl("Listening on http://0.0.0.0:8080/app")).toBe("http://localhost:8080/app");
    expect(devUrl("see https://example.com:443/docs")).toBeNull();
    expect(devUrl("")).toBeNull();
  });

  it("refuses an address whose real host is not local", () => {
    expect(devUrl("Local: http://localhost:80@evil.com/")).toBeNull();
    expect(devUrl("Local: http://127.0.0.1:80%40evil.com/")).toBeNull();
    expect(devUrl("Local: http://[::1]:5173/")).toBe("http://[::1]:5173/");
  });
});

describe("PreviewTab", () => {
  it("shows the empty state when no dev server runs", async () => {
    shells = [shell({ kind: "tests", title: "Run tests" }), shell({ id: "bold00001", status: "finished" })];
    await mountPreview();
    expect(screen.getByText("No dev server is running. Ask Claude to start one, and it shows up here.")).toBeTruthy();
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("embeds a localhost server with the exact sandbox and shows the address", async () => {
    outputs = { bdev0001: "ready\n  ➜  Local:   http://localhost:5173/\n" };
    await mountPreview();
    expect(screen.getByTestId("preview-url").textContent).toBe("http://localhost:5173/");
    const frame = document.querySelector("iframe")!;
    expect(frame.getAttribute("src")).toBe("http://localhost:5173/");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-same-origin");
    expect(PREVIEW_SANDBOX).toBe("allow-scripts allow-forms allow-same-origin");
  });

  it("embeds a 127.0.0.1 server and a 0.0.0.0 server shown as localhost", async () => {
    outputs = { bdev0001: "Starting development server at http://127.0.0.1:8000/\n" };
    await mountPreview();
    expect(document.querySelector("iframe")?.getAttribute("src")).toBe("http://127.0.0.1:8000/");
    cleanup();
    queryClient.clear();
    outputs = { bdev0001: "Listening on http://0.0.0.0:3000\n" };
    await mountPreview();
    expect(screen.getByTestId("preview-url").textContent).toBe("http://localhost:3000");
    expect(document.querySelector("iframe")?.getAttribute("src")).toBe("http://localhost:3000");
  });

  it("gives an IPv6 address the buttons but no iframe", async () => {
    outputs = { bdev0001: "Local: http://[::1]:5173/\n" };
    await mountPreview();
    expect(screen.getByTestId("preview-url").textContent).toBe("http://[::1]:5173/");
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.getByRole("button", { name: /Open in browser/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Reload/ })).toBeNull();
  });

  it("opens the address in the browser", async () => {
    outputs = { bdev0001: "Local: http://localhost:5173/\n" };
    await mountPreview();
    fireEvent.click(screen.getByRole("button", { name: /Open in browser/ }));
    expect(opened.urls).toEqual(["http://localhost:5173/"]);
  });

  it("reloads the frame", async () => {
    outputs = { bdev0001: "Local: http://localhost:5173/\n" };
    await mountPreview();
    const before = document.querySelector("iframe");
    fireEvent.click(screen.getByRole("button", { name: /Reload/ }));
    await settle(10);
    const after = document.querySelector("iframe");
    expect(after).not.toBe(before);
    expect(after?.getAttribute("sandbox")).toBe(PREVIEW_SANDBOX);
  });

  it("stops the server only after the confirm", async () => {
    outputs = { bdev0001: "Local: http://localhost:5173/\n" };
    await mountPreview();
    fireEvent.click(screen.getByRole("button", { name: /Stop server/ }));
    await settle();
    expect(fake.calls.some((c) => c.endsWith("/stop"))).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: /Stop shell/ }));
    await settle();
    expect(fake.calls).toContain("POST /api/ws/demo/shells/bdev0001/stop");
  });

  it("shows the logs with the shell panel", async () => {
    outputs = { bdev0001: "Local: http://localhost:5173/\n" };
    await mountPreview();
    fireEvent.click(screen.getByRole("button", { name: /Logs/ }));
    await settle();
    expect(screen.getByTestId("shell-output").textContent).toContain("http://localhost:5173/");
  });
});
