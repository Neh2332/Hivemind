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
    expect(main).toEqual(["styles/fonts.css", "@xterm/xterm/css/xterm.css", "styles/tokens.css", "styles/hive-tokens.css", "styles/base.css"]);
    expect(preview).toEqual(main);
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

  it("fake WebSocket refuses non-localhost and answers the three socket paths", async () => {
    uninstall = installFakeApi();
    expect(() => new WebSocket("wss://example.com/api/stream")).toThrow();
    expect(() => new WebSocket("ws://10.0.0.5:1420/api/stream")).toThrow();
    expect(await firstMessage("ws://127.0.0.1:1/api/stream?token=x")).toMatchObject({ type: "hello" });
    expect(await firstMessage("ws://127.0.0.1:1/api/terminals/s1/chat?token=x")).toMatchObject({ t: "state", state: "live" });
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
});
