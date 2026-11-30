import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import viteConfig from "../../vite.config.ts?raw";
import { ApiClient } from "@/lib/api";
import { connect, inTauri } from "@/lib/connection";
import { fakeFetch, installFakeApi, isLocalUrl } from "@/dev/fakeApi";

const sources = import.meta.glob(["../**/*.ts", "../**/*.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

let uninstall: (() => void) | null = null;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  uninstall?.();
  uninstall = null;
});

function firstMessage(url: string): Promise<unknown> {
  return new Promise((resolve) => {
    const w = new WebSocket(url);
    w.onmessage = (ev) => {
      resolve(JSON.parse(ev.data));
      w.close();
    };
  });
}

describe("preview harness", () => {
  it("keeps preview.html out of the production build", () => {
    expect(viteConfig).not.toContain("preview.html");
    expect(viteConfig).not.toContain("rollupOptions");
  });

  it("loads the same stylesheets as main.tsx, in the same order", () => {
    const sheets = (text: string) => [...text.matchAll(/(?:import\s+|import\()["']([^"']+\.css)["']/g)].map(([, p]) => p.replace(/^(\.\/|@\/)/, ""));
    const main = sheets(sources["../main.tsx"]).filter((p) => !p.startsWith("components/"));
    const preview = sheets(sources["../dev/preview.tsx"]);
    expect(main).toEqual(["styles/fonts.css", "@xterm/xterm/css/xterm.css", "styles/tokens.css", "styles/hive-tokens.css", "styles/midnight.css", "styles/legacy-aliases.css", "styles/base.css", "styles/a11y.css"]);
    expect(preview).toEqual(main);
  });

  it("sets data-preview on html before the first render", () => {
    const preview = sources["../dev/preview.tsx"];
    const mark = preview.indexOf('root.dataset.preview = "1"');
    expect(mark).toBeGreaterThan(-1);
    expect(mark).toBeLessThan(preview.indexOf("useApp.setState("));
    expect(mark).toBeLessThan(preview.indexOf("createRoot("));
  });

  it("sets data-design and ignores the theme query value", () => {
    const preview = sources["../dev/preview.tsx"];
    expect(preview).toContain('root.dataset.design = "midnight"');
    expect(preview).not.toContain('q.get("theme")');
  });

  it("main applies the persisted contrast preference before the first render", () => {
    const main = sources["../main.tsx"];
    expect(main.match(/localStorage\.getItem\(/g)).toHaveLength(1);
    expect(main).toContain("applyDesign(persisted?.state?.contrast === true)");
    expect(main.indexOf("applyDesign(")).toBeLessThan(main.indexOf("createRoot("));
  });

  it("is imported only from inside src/dev", () => {
    const offenders = Object.entries(sources)
      .filter(([path]) => !path.startsWith("../dev/") && !path.startsWith("../test/"))
      .filter(([, text]) => /from\s+["'](@\/dev|\.\.?\/dev)\//.test(text) || /import\(["'](@\/dev|\.\.?\/dev)\//.test(text));
    expect(offenders.map(([p]) => p)).toEqual([]);
  });

  it("fakeApi answers local requests and refuses other hosts", async () => {
    expect(isLocalUrl("http://127.0.0.1:1/api/health")).toBe(true);
    expect(isLocalUrl("https://example.com/api/health")).toBe(false);
    expect(isLocalUrl("http://127.0.0.1.evil.com/")).toBe(false);
    const ok = await fakeFetch("http://127.0.0.1:1/api/health");
    expect(await ok.json()).toMatchObject({ ok: true });
    const write = await fakeFetch("http://127.0.0.1:1/api/anything", { method: "POST", body: "{}" });
    expect(write.status).toBe(200);
    expect(await (await fakeFetch("http://127.0.0.1:1/api/workspaces/demo/approvals")).json()).toEqual([]);
    const term = await fakeFetch("http://127.0.0.1:1/api/workspaces/demo/terminals", { method: "POST", body: JSON.stringify({ kind: "manager" }) });
    expect(await term.json()).toMatchObject({ kind: "manager", alive: true, argv: ["claude"] });
    await expect(fakeFetch("https://example.com/api/health")).rejects.toThrow(/non-localhost/);
  });

  it("fake WebSocket refuses non-localhost and answers the two socket paths", async () => {
    uninstall = installFakeApi();
    expect(() => new WebSocket("wss://example.com/api/stream")).toThrow();
    expect(() => new WebSocket("ws://10.0.0.5:1420/api/stream")).toThrow();
    expect(await firstMessage("ws://127.0.0.1:1/api/stream?token=x")).toMatchObject({ type: "hello" });
    expect(await firstMessage("ws://127.0.0.1:1/api/terminals/s1/io?token=x")).toMatchObject({ t: "replay" });
  });

  it("echoes input on the io socket and serves the screen named in the options", async () => {
    uninstall = installFakeApi({ screen: "busy" });
    const w = new WebSocket("ws://127.0.0.1:1/api/terminals/s1/io?token=x");
    const got: { t: string; d?: string }[] = [];
    w.onmessage = (ev) => got.push(JSON.parse(ev.data));
    await vi.waitFor(() => expect(got.length).toBe(1));
    expect(got[0].d).toContain("Thinking");
    w.send(JSON.stringify({ t: "i", d: "hi" }));
    await vi.waitFor(() => expect(got[1]).toEqual({ t: "o", d: "hi" }));
    w.close();
  });

  it("connects with no Tauri global present", async () => {
    uninstall = installFakeApi();
    expect(inTauri()).toBe(false);
    const conn = await connect();
    const health = await new ApiClient(conn).get<{ ok: boolean }>("/api/health");
    expect(health.ok).toBe(true);
  });

  it("renders the app shell with no Tauri global present", async () => {
    uninstall = installFakeApi();
    expect(inTauri()).toBe(false);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    expect(() => render(createElement(App))).not.toThrow();
    await vi.waitFor(() => expect(document.querySelector(".shell")).not.toBeNull());
  });

  it("axe=1 installs window.__runAxe", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    window.history.replaceState(null, "", "/?axe=1");
    document.body.appendChild(Object.assign(document.createElement("div"), { id: "root" }));
    const win = window as unknown as { __runAxe?: () => Promise<{ violations: unknown[]; toolOptions: { runOnly?: { values?: string[] } } }> };
    expect(win.__runAxe).toBeUndefined();
    await import("@/dev/preview");
    expect(document.documentElement.dataset.preview).toBe("1");
    expect(typeof win.__runAxe).toBe("function");
    const result = await win.__runAxe!();
    expect(Array.isArray(result.violations)).toBe(true);
    expect(result.toolOptions.runOnly?.values).toContain("wcag22aa");
  }, 30_000);
});
