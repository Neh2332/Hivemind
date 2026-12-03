import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name: string) => readFileSync(join(SRC, "styles", name), "utf8").split(String.fromCharCode(13)).join("");
const baseCss = read("base.css");
const hiveCss = read("hive.css");

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return cssFiles(path);
    return e.name.endsWith(".css") ? [path] : [];
  });
}

function rule(css: string, selector: string): string {
  const at = css.indexOf(selector);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
}

describe("glass rules", () => {
  it("never blurs glass panes", () => {
    const glass = rule(hiveCss, ".hv-glass, .hv-glass-strong {");
    expect(glass).toContain("backdrop-filter: none");
    expect(glass).toContain("background: var(--bg-100)");
    expect(glass).toContain("box-shadow: var(--edge)");
    expect(glass).not.toMatch(/border:/);
    expect(hiveCss).not.toContain("saturate(");
  });

  it("has no literal blur in a backdrop-filter", () => {
    const found = cssFiles(SRC).filter((file) => /backdrop-filter:\s*blur\(/.test(readFileSync(file, "utf8")));
    expect(found).toEqual([]);
  });

  it("has no glass switch: no data-glass rules remain", () => {
    expect(cssFiles(SRC).filter((file) => readFileSync(file, "utf8").includes("data-glass"))).toEqual([]);
  });

  it("keeps the reduced-transparency rule", () => {
    const block = rule(hiveCss, "@media (prefers-reduced-transparency: reduce)");
    expect(block).toContain("backdrop-filter: none");
    expect(block).toContain("background: var(--bg-100)");
  });

  it("has no container style query", () => {
    expect(hiveCss).not.toContain("@container");
  });

  it("gives glass-strong the solid fill", () => {
    expect(hiveCss).toContain(".hv-glass-strong { background: var(--bg-100); }");
  });

  it("has no bare honey colour or removed token names", () => {
    for (const name of ["--accent-2", "--accent-fg", "--glass-strong", "--focus-ring", "--comb-line", "--scrim"]) {
      expect(hiveCss + baseCss, name).not.toContain(name);
    }
  });
});

describe("base.css", () => {
  it("imports hive.css first", () => {
    expect(baseCss.trimStart().startsWith('@import "./hive.css";')).toBe(true);
  });

  it("leaves the focus ring to a11y.css, which draws it with --accent", () => {
    expect(baseCss).not.toMatch(/^:focus-visible \{/m);
    const focus = rule(read("a11y.css"), "\n:focus-visible {");
    expect(focus).toContain("outline: 2px solid var(--accent)");
    expect(focus).toContain("outline-offset: 2px");
  });

  it("leaves the comb transparent", () => {
    expect(rule(baseCss, ".hex-bg::before {")).toContain("background: transparent");
  });

  it("covers reduced motion from the setting and from the system", () => {
    const media = rule(baseCss, "@media (prefers-reduced-motion: reduce)");
    expect(media).toContain(':root:not([data-motion="full"]) *,');
    expect(rule(baseCss, ':root[data-motion="reduce"] *,')).toContain("animation-duration: 0.01ms");
    expect(hiveCss).not.toMatch(/(^|[\s,])\[data-motion="reduce"\]/);
    const hiveMedia = hiveCss.slice(hiveCss.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(hiveMedia.slice(0, hiveMedia.indexOf("\n}"))).not.toMatch(/\n {2}\.hv-/);
  });

  it("shrinks the page padding on narrow windows", () => {
    expect(baseCss).toMatch(/@media \(max-width: 480px\) \{\s*:root\[data-design="midnight"\] \{ --page-pad: var\(--space-4\); --section-gap: var\(--space-6\) \}\s*\}/);
  });

  it("keeps the class names the views and tests use", () => {
    for (const name of [".btn.primary", ".btn.danger", ".btn.sm", ".btn.icon", ".input", ".badge", ".card", ".view-header", ".empty", ".table", ".list-item", ".section-title"]) {
      expect(baseCss, name).toContain(name);
    }
  });
});

describe("headings", () => {
  it("never upper-case a label", () => {
    const found = cssFiles(SRC).filter((file) => /text-transform:\s*uppercase/.test(readFileSync(file, "utf8")));
    expect(found).toEqual([]);
  });
});
