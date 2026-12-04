import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

interface Item {
  name: string;
  value: string;
}
interface Style {
  name: string;
  fontSize: string;
  lineHeight: number;
  fontWeight: number;
  letterSpacing?: string;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const tokens = JSON.parse(readFileSync(join(HERE, "..", "..", "..", "design-system", "midnight-terminal-hivemind", "tokens.json"), "utf8"));
const sheet = (name: string) => readFileSync(join(HERE, "..", "styles", name), "utf8").replace(/\r/g, "");
const css = sheet("midnight.css");

function blocks(selector: string, source = css): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  for (let at = source.indexOf(`${selector} {`); at >= 0; at = source.indexOf(`${selector} {`, at + 1)) {
    const body = source.slice(source.indexOf("{", at) + 1, source.indexOf("}", at));
    const decls: Record<string, string> = {};
    for (const decl of body.split(";")) {
      const colon = decl.indexOf(":");
      if (colon > 0) decls[decl.slice(0, colon).trim()] = decl.slice(colon + 1).trim();
    }
    out.push(decls);
  }
  return out;
}

const expected: Record<string, string> = {};
const put = (items: Item[]) => items.forEach((i) => (expected[`--${i.name}`] = i.value));
put(tokens.color.tokens);
for (const [k, v] of Object.entries(tokens.type.families)) expected[`--font-${k}`] = v as string;
for (const g of tokens.type.groups) {
  for (const s of g.styles as Style[]) {
    expected[`--${s.name}`] = `${s.fontWeight} ${s.fontSize}/${s.lineHeight} var(--font-${g.family})`;
    if (s.letterSpacing) expected[`--${s.name}-tracking`] = s.letterSpacing;
  }
}
for (const k of ["spacing", "radius", "shadow", "size", "motion", "zIndex"]) put(tokens[k].tokens);

const SCOPE = ':root[data-design="midnight"]';

describe("midnight.css", () => {
  const [root, app] = blocks(SCOPE);
  const more = blocks(`${SCOPE}[data-contrast="more"]`);

  it("has every token from tokens.json with the same value", () => {
    const wrong = Object.entries(expected).flatMap(([name, value]) => (root[name] === value ? [] : [`${name}: expected "${value}", got "${root[name]}"`]));
    expect(wrong).toEqual([]);
  });

  it("has no custom property in the token block that tokens.json does not define", () => {
    expect(Object.keys(root).filter((n) => n.startsWith("--") && !(n in expected))).toEqual([]);
  });

  it("keeps app-only values in a second block that never redefines a token", () => {
    expect(app).toBeDefined();
    expect(Object.keys(app).filter((n) => n in expected)).toEqual([]);
    expect(Object.keys(app).filter((n) => /^--(sp|fs)-|^--space-\d{2,}$|^--radius-\d/.test(n))).toEqual([]);
  });

  it("gives the terminal the Ghostty palette", () => {
    const ghostty = readFileSync(join(HERE, "..", "..", "..", "design-system", "midnight-terminal-hivemind", "ghostty", "midnight-terminal-hivemind"), "utf8");
    const palette = [...ghostty.matchAll(/palette = (\d+)=(#[0-9a-f]{6})/g)];
    expect(palette).toHaveLength(16);
    for (const [, index, value] of palette) expect(app[`--ansi-${index}`], `--ansi-${index}`).toBe(value);
    const get = (key: string) => new RegExp(`^${key} = (.+)$`, "m").exec(ghostty)![1];
    expect(app["--term-bg"]).toBe(get("background"));
    expect(app["--term-fg"]).toBe(get("foreground"));
    expect(app["--term-cursor"]).toBe(get("cursor-color"));
    expect(app["--term-cursor-text"]).toBe(get("cursor-text"));
    expect(app["--term-selection"]).toBe(get("selection-background"));
    expect(app["--term-selection-fg"]).toBe(get("selection-foreground"));
  });

  it("scopes the higher-contrast overrides to data-contrast=more", () => {
    expect(more[0]).toEqual({
      "--ink-faint": "var(--ink-soft)",
      "--ink-muted": "var(--ink-soft)",
      "--ink-dim": "var(--ink-soft)",
      "--edge": "inset 0 0 0 1px var(--line-strong)",
    });
    expect(more[1]).toEqual({ "--line-control": "var(--ink-faint)" });
  });

  it("has deleted the legacy token sheets", () => {
    for (const name of ["tokens.css", "hive-tokens.css", "legacy-aliases.css", "midnight-deferred.css"]) {
      expect(existsSync(join(HERE, "..", "styles", name)), name).toBe(false);
    }
  });
});
