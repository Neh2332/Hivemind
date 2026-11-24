import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name: string) => readFileSync(join(SRC, "styles", name), "utf8").split(String.fromCharCode(13)).join("");
const baseCss = read("base.css");
const hiveCss = read("hive.css");
const hiveTokensCss = read("hive-tokens.css");
const tokensCss = read("tokens.css");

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
  it("applies the blur only through --glass-filter", () => {
    const filtered = [...hiveCss.matchAll(/([^{}]+)\{[^{}]*backdrop-filter:\s*var\(--glass-filter\)/g)].map((m) => m[1].trim());
    expect(filtered).toEqual([".hv-glass, .hv-glass-strong"]);
  });

  it("has no literal blur in a backdrop-filter outside hive-tokens.css", () => {
    const found = cssFiles(SRC).filter((file) => !file.endsWith("hive-tokens.css") && /backdrop-filter:\s*blur\(/.test(readFileSync(file, "utf8")));
    expect(found).toEqual([]);
  });

  it("defines --glass-filter per theme", () => {
    expect(hiveTokensCss).toMatch(/\[data-theme="night"\], \[data-theme="dusk"\], \[data-theme="contrast"\] \{[^}]*--glass-filter: blur\(var\(--blur-glass\)\) saturate\(150%\);/);
    expect(rule(hiveTokensCss, '[data-theme="contrast"] {\n  --term-bg')).toContain("--glass-filter: none");
    expect(tokensCss).toMatch(/--blur-glass: 0px;\n  --glass-filter: none;/);
  });

  it("turns glass into a plain raised fill when glass is off", () => {
    const off = rule(hiveCss, '[data-glass="off"] .hv-glass,');
    expect(off).toContain('[data-glass="off"] .hv-glass-strong');
    expect(off).toContain("backdrop-filter: none");
    expect(off).toContain("background: var(--bg-raised)");
  });

  it("does the same for reduced transparency", () => {
    const block = rule(hiveCss, "@media (prefers-reduced-transparency: reduce)");
    expect(block).toContain("backdrop-filter: none");
    expect(block).toContain("background: var(--bg-raised)");
  });

  it("has no container style query", () => {
    expect(hiveCss).not.toContain("@container");
  });

  it("gives glass-strong the solid fill", () => {
    expect(hiveCss).toContain(".hv-glass-strong { background: var(--glass-solid); }");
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

  it("leaves the focus ring to a11y.css, which draws it with --focus", () => {
    expect(baseCss).not.toMatch(/^:focus-visible \{/m);
    const focus = rule(read("a11y.css"), "\n:focus-visible {");
    expect(focus).toContain("outline: 2px solid var(--focus)");
    expect(focus).toContain("outline-offset: 2px");
  });

  it("paints the comb from --comb", () => {
    expect(rule(baseCss, ".hex-bg::before {")).toContain("background: var(--comb)");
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
    expect(baseCss).toMatch(/@media \(max-width: 480px\) \{\s*:root \{ --page-pad: var\(--sp-4\); --section-gap: var\(--sp-5\) \}\s*\}/);
  });

  it("keeps the class names the views and tests use", () => {
    for (const name of [".btn.primary", ".btn.danger", ".btn.ghost", ".btn.icon", ".input", ".badge", ".card", ".view-header", ".empty", ".table", ".list-item", ".section-title"]) {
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
