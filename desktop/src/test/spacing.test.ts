import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

type Check = "space" | "font" | "radius" | "height" | "target" | "outline";

const BASELINE: Record<string, Partial<Record<Check, number>>> = {};

const OWNED = [
  "styles/base.css",
  "styles/hive.css",
  "components/controls.css",
  "components/Shell.css",
  "components/OverflowTip.css",
  "components/SplitView.css",
  "components/Boot.css",
];

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

interface Rule {
  selector: string;
  decls: [string, string][];
  keyframes: boolean;
}

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return cssFiles(path);
    return e.name.endsWith(".css") ? [path] : [];
  });
}

function splitTop(text: string, sep: (ch: string) => boolean): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let buf = "";
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && sep(ch)) {
      out.push(buf);
      buf = "";
      continue;
    }
    buf += ch;
  }
  out.push(buf);
  return out.map((s) => s.trim()).filter(Boolean);
}

function parse(source: string): Rule[] {
  const css = source.split(String.fromCharCode(13)).join("").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [];
  const stack: string[] = [];
  let buf = "";
  let quote = "";
  for (const ch of css) {
    if (quote) {
      if (ch === quote) quote = "";
      buf += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
    } else if (ch === "{") {
      stack.push(buf.trim());
      buf = "";
    } else if (ch === "}") {
      const selector = stack.pop() ?? "";
      if (!selector.startsWith("@")) {
        const decls = splitTop(buf, (c) => c === ";")
          .map((d) => d.indexOf(":") > 0 ? ([d.slice(0, d.indexOf(":")).trim().toLowerCase(), d.slice(d.indexOf(":") + 1).replace(/!important/, "").trim()] as [string, string]) : null)
          .filter((d): d is [string, string] => d !== null);
        rules.push({ selector, decls, keyframes: stack.some((s) => s.startsWith("@keyframes")) });
      }
      buf = "";
    } else buf += ch;
  }
  return rules;
}

function lastCompounds(selector: string): string[] {
  return splitTop(selector, (c) => c === ",").map((s) => {
    const parts = splitTop(s, (c) => /[\s>+~]/.test(c));
    return parts[parts.length - 1] ?? "";
  });
}

function withoutVars(value: string): string {
  let out = value;
  for (let prev = ""; prev !== out; ) {
    prev = out;
    out = out.replace(/var\([^()]*\)/g, "");
  }
  return out;
}

const SPACE_PROP = /^(padding|margin)(-(top|right|bottom|left|inline|block)(-(start|end))?)?$|^(gap|row-gap|column-gap)$/;
const RADIUS_PROP = /^border(-(top|bottom)-(left|right))?-radius$/;

const SPACE_TOKENS = ["0-75", "1", "1-5", "2", "2-5", "2-75", "3", "3-5", "4", "4-5", "5", "5-5", "6", "6-5", "7", "8", "9", "10", "20"];
const RADIUS_TOKENS = ["code", "xs", "sm", "md", "lg", "card", "bubble", "xl", "composer", "2xl", "pill"];
const TYPE_TOKENS = [
  "display-xl", "display-lg", "stat", "display-md", "display-sm", "body", "body-strong", "nav", "control", "caption", "micro", "terminal", "code-sm",
  "title-serif", "prose", "bubble", "composer", "label", "label-strong", "small", "fine", "body-sm", "avatar", "code-xs", "code-md", "diff",
];

function varNames(value: string): string[] {
  return [...value.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
}

function badSpaceToken(value: string): boolean {
  return varNames(value).some((n) => /^--(sp|space)-/.test(n) && !SPACE_TOKENS.includes(n.replace(/^--(sp|space)-/, "")) || /^--sp-/.test(n));
}

function rawSpace(value: string): boolean {
  if (badSpaceToken(value)) return true;
  for (const m of withoutVars(value).matchAll(/(-?\d*\.?\d+)([a-z%]*)/gi)) {
    const n = Math.abs(Number(m[1]));
    const unit = m[2].toLowerCase();
    if (!unit || unit === "%" || n === 0) continue;
    if (unit === "px" && (n === 1 || n === 2)) continue;
    return true;
  }
  return false;
}

function rawFont(prop: string, value: string): boolean {
  if (prop === "font") {
    if (value === "inherit") return false;
    const m = /^var\(--([\w-]+)\)$/.exec(value);
    return !m || !TYPE_TOKENS.includes(m[1]);
  }
  if (prop !== "font-size") return false;
  return !/^(inherit|\d*\.?\d+(em|%))$/.test(value);
}

function rawRadius(value: string): boolean {
  if (varNames(value).some((n) => /^--radius/.test(n) && !RADIUS_TOKENS.includes(n.replace(/^--radius-/, "")))) return true;
  return /(?<![\w.-])\d*\.?[1-9]\d*(px|rem|em)/.test(withoutVars(value));
}

const TEXT_CONTROL = /\.(btn|hv-chip|hv-nav|input|select|textarea)(?![\w-])|(^|[^\w.-])(button|input|select|textarea)(?![\w-])/;
const SMALL_CONTROL = /\.btn(?![\w-])|(^|[^\w.-])button(?![\w-])|\[role=/;

function count(rules: Rule[], check: Check, fileHasFocusRing: boolean): string[] {
  const hits: string[] = [];
  for (const r of rules) {
    if (r.keyframes) continue;
    const props = new Set(r.decls.map(([p]) => p));
    const compounds = lastCompounds(r.selector);
    for (const [prop, value] of r.decls) {
      const where = `${r.selector} { ${prop}: ${value} }`;
      if (check === "space" && SPACE_PROP.test(prop) && rawSpace(value)) hits.push(where);
      if (check === "font" && rawFont(prop, value)) hits.push(where);
      if (check === "radius" && RADIUS_PROP.test(prop) && rawRadius(value)) hits.push(where);
      if (check === "height" && prop === "height" && value !== "auto" && !props.has("width") && compounds.some((c) => TEXT_CONTROL.test(` ${c}`))) hits.push(where);
      if (check === "target" && ["width", "height", "min-width", "min-height"].includes(prop) && /^\d*\.?\d+px$/.test(value) && parseFloat(value) < 24 && compounds.some((c) => SMALL_CONTROL.test(` ${c}`))) hits.push(where);
      if (check === "outline" && prop === "outline" && /^(none|0)$/.test(value)) {
        const ring = r.decls.some(([p, v]) => (p === "box-shadow" || /^border(-(top|right|bottom|left))?(-color)?$/.test(p)) && !/^(none|0)$/.test(v));
        if (!ring && !fileHasFocusRing) hits.push(where);
      }
    }
  }
  return hits;
}

const FILES = cssFiles(SRC).map((path) => {
  const rules = parse(readFileSync(path, "utf8"));
  const focusRing = rules.some((r) => r.selector.includes(":focus-visible") && r.decls.some(([p, v]) => p === "outline" && !/^(none|0)$/.test(v)));
  return { name: relative(SRC, path).split("\\").join("/"), rules, focusRing };
});

function ratchet(check: Check) {
  const over: string[] = [];
  for (const f of FILES) {
    const hits = count(f.rules, check, f.focusRing);
    const allowed = BASELINE[f.name]?.[check] ?? 0;
    if (hits.length > allowed) over.push(`${f.name}: ${hits.length} > ${allowed}\n  ${hits.join("\n  ")}`);
    if (hits.length < allowed) over.push(`${f.name}: ${hits.length} < ${allowed}, lower the BASELINE`);
  }
  for (const name of Object.keys(BASELINE)) {
    if (!FILES.some((f) => f.name === name)) over.push(`${name}: file is gone, remove it from BASELINE`);
  }
  expect(over, over.join("\n")).toEqual([]);
}

describe("spacing and type scale", () => {
  it("padding, margin and gap use the space tokens (no new raw values)", () => ratchet("space"));
  it("font sizes use type tokens (no new raw values)", () => ratchet("font"));
  it("radii use the radius tokens, 0 or 50%", () => ratchet("radius"));
  it("text controls use min-height, not height", () => ratchet("height"));
  it("small control selectors are at least 24px", () => ratchet("target"));
  it("outline none always has a replacement ring", () => ratchet("outline"));

  it("owned files are already at zero", () => {
    for (const name of OWNED) expect(BASELINE[name], name).toBeUndefined();
  });

  it("owned files never remove the outline or dim with opacity", () => {
    const found: string[] = [];
    for (const f of FILES.filter((x) => OWNED.includes(x.name))) {
      for (const r of f.rules.filter((x) => !x.keyframes)) {
        for (const [p, v] of r.decls) {
          if (p === "outline" && /^(none|0)$/.test(v)) found.push(`${f.name}: ${r.selector}`);
          if (p === "opacity" && Number(v) > 0 && Number(v) < 1) found.push(`${f.name}: ${r.selector}`);
        }
      }
    }
    expect(found).toEqual([]);
  });
});
