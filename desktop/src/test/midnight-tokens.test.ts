import { readFileSync } from "node:fs";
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
const css = readFileSync(join(HERE, "..", "styles", "midnight.css"), "utf8").replace(/\r/g, "");

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  const out: Record<string, string> = {};
  for (const decl of body.split(";")) {
    const at = decl.indexOf(":");
    if (at > 0) out[decl.slice(0, at).trim()] = decl.slice(at + 1).trim();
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
for (const k of ["spacing", "radius", "shadow", "size", "zIndex"]) put(tokens[k].tokens);

const SCOPE = ':root[data-design="midnight"]';

describe("midnight.css", () => {
  const root = block(SCOPE);

  it("has every token from tokens.json with the same value", () => {
    const wrong = Object.entries(expected).flatMap(([name, value]) => (root[name] === value ? [] : [`${name}: expected "${value}", got "${root[name]}"`]));
    expect(wrong).toEqual([]);
  });

  it("has no custom property that tokens.json does not define", () => {
    expect(Object.keys(root).filter((n) => !(n in expected))).toEqual([]);
  });

  it("scopes the higher-contrast overrides to data-contrast=more", () => {
    expect(block(`${SCOPE}[data-contrast="more"]`)).toEqual({
      "--ink-faint": "var(--ink-soft)",
      "--ink-muted": "var(--ink-soft)",
      "--edge": "inset 0 0 0 1px var(--line-strong)",
    });
  });
});
