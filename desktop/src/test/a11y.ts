import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import axe from "axe-core";
import { createElement } from "react";
import { vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { LiveStream, setStream } from "@/lib/stream";
import { useApp, type ViewId } from "@/store";
import { ViewHost } from "@/views/ViewHost";
import { FIXTURES } from "./fixtures";

export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const OPTIONS: axe.RunOptions = {
  runOnly: { type: "tag", values: AXE_TAGS },
  rules: {
    "color-contrast": { enabled: false },
    region: { enabled: false },
    "target-size": { enabled: false },
  },
};

export interface AxeHit {
  id: string;
  targets: string[];
}

let queue: Promise<unknown> = Promise.resolve();

export function axeViolations(node: Element | Document): Promise<AxeHit[]> {
  const run = queue.then(() => axe.run(node, OPTIONS));
  queue = run.catch(() => undefined);
  return run.then((r) => r.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target.map(String).join(" ")) })));
}

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const bare = path.split("?")[0];
    if (method === "POST" && /\/terminals$/.test(bare)) {
      const kind = (body as { kind?: string } | undefined)?.kind ?? "manager";
      return { id: "t1", workspace: "demo", kind, title: "Claude", argv: ["claude"], rows: 24, cols: 80, created: 0, alive: true, exit_code: null, error: "", remote_control: false } as T;
    }
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    if (method !== "GET") return { ok: true, message: "done" } as T;
    throw new Error(`no fixture for ${path}`);
  }
}

export function installHarness() {
  const api = new FakeApi();
  setApi(api);
  setStream(new LiveStream(api));
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-color-scheme: dark"),
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
}

export function renderView(id: ViewId) {
  installHarness();
  useApp.setState({ slug: "demo", view: id, openTask: null });
  return render(createElement(QueryClientProvider, { client: queryClient }, createElement(ViewHost), createElement(Dialogs)));
}
