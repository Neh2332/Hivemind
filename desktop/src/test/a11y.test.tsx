import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Workbench } from "@/components/Workbench";
import { queryClient } from "@/lib/queries";
import { useApp, type ViewId } from "@/store";
import { VIEWS } from "@/views/registry";
import { axeViolations, installHarness, renderView } from "./a11y";

const a11yCss = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "styles", "a11y.css"), "utf8").replace(/\r/g, "");

vi.mock("@/terminal/XTermView", () => ({ XTermView: () => null }));

const KNOWN: Partial<Record<ViewId | "shell", string[]>> = {
  build: ["nested-interactive"],
  activity: ["select-name"],
  memory: ["select-name"],
  github: ["select-name"],
  settings: ["select-name"],
};

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

const unexpected = (key: ViewId | "shell", found: { id: string }[]) => found.map((v) => v.id).filter((id) => !(KNOWN[key] ?? []).includes(id));

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("axe harness", () => {
  it("axe reports a button without a name", async () => {
    const { container } = render(
      <div>
        <button type="button" />
        <button type="button">Save</button>
      </div>,
    );
    const found = await axeViolations(container);
    expect(found.map((v) => v.id)).toEqual(["button-name"]);
    expect(found[0].targets).toHaveLength(1);
  });

  it("runs one axe call at a time", async () => {
    const { container } = render(<button type="button" />);
    const both = await Promise.all([axeViolations(container), axeViolations(container)]);
    expect(both.map((r) => r.map((v) => v.id))).toEqual([["button-name"], ["button-name"]]);
  });

  it.each(VIEWS.map((v) => v.id))(
    "axe finds no new violations on %s",
    async (id) => {
      const { container } = renderView(id);
      await settle();
      expect(unexpected(id, await axeViolations(container))).toEqual([]);
    },
    30_000,
  );

  it(
    "axe finds no new violations in the shell",
    async () => {
      installHarness();
      useApp.setState({ slug: "demo", view: "chat", openTask: null, toolsOpen: false, palette: null });
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <Workbench />
        </QueryClientProvider>,
      );
      await settle();
      expect(unexpected("shell", await axeViolations(container))).toEqual([]);
    },
    30_000,
  );
});

function blocks(css: string, at: string): string[] {
  const out: string[] = [];
  for (let i = css.indexOf(at); i >= 0; i = css.indexOf(at, i + 1)) {
    let depth = 0;
    let j = css.indexOf("{", i);
    const start = j;
    for (; j < css.length; j++) {
      if (css[j] === "{") depth++;
      if (css[j] === "}" && --depth === 0) break;
    }
    out.push(css.slice(start + 1, j));
  }
  return out;
}

const selectors = (body: string) => [...body.matchAll(/([^{}]+)\{/g)].map(([, s]) => s.trim());

describe("a11y.css", () => {
  it("draws a 2px focus ring in the focus colour", () => {
    expect(a11yCss).toMatch(/:focus-visible\s*\{\s*outline:\s*2px solid var\(--focus\);\s*outline-offset:\s*2px;/);
  });

  it("reduced motion rules yield to Motion: full", () => {
    const media = blocks(a11yCss, "@media (prefers-reduced-motion: reduce)");
    expect(media.length).toBeGreaterThan(0);
    for (const sel of media.flatMap(selectors).flatMap((s) => s.split(","))) expect(sel.trim()).toMatch(/^:root:not\(\[data-motion="full"\]\)\s/);
  });

  it("every reduced motion rule also applies under data-motion reduce", () => {
    const guarded = blocks(a11yCss, "@media (prefers-reduced-motion: reduce)")
      .flatMap(selectors)
      .flatMap((s) => s.split(","))
      .map((s) => s.trim().replace(/^:root:not\(\[data-motion="full"\]\)\s+/, ""));
    for (const sel of guarded) expect(a11yCss).toContain(`:root[data-motion="reduce"] ${sel}`);
  });

  it("keeps forced-color-adjust none to the honey bar", () => {
    const uses = [...a11yCss.matchAll(/([^{}]+)\{[^}]*forced-color-adjust:\s*none/g)].map(([, s]) => s.trim());
    expect(uses).toEqual(['.hv-rl[aria-current="page"]::before']);
  });
});
