import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { listThemes, themeVars } from "../lib/themes/catalog";
import { blend, contrastRatio, hexToRgb, rgbToHex } from "../lib/themes/opencode/color";
import type { HexColor } from "../lib/themes/opencode/types";
import { SRC, declarations, hiveCss, legacyCss } from "./cssvars";

type Vars = Record<string, string>;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "test" ? [] : walk(path);
    return /\.(css|tsx?)$/.test(e.name) ? [path] : [];
  });
}

const sources = walk(SRC).map((file) => [file, readFileSync(file, "utf8")] as const);

const TEXT_USE = /(?<![-\w])color:\s*["'`]?var\((--[a-z0-9-]+)\)/g;
const HONEY_TEXT_USE = /(?<![-\w])color:\s*["'`]?var\(--(accent|honey)\)/;

const PAIRED = ["--on-honey", "--accent-ink"];
const FLOOR = [
  "--ink", "--ink-soft", "--ink-muted", "--ink-faint", "--text", "--text-2", "--muted", "--honey-text",
  "--success", "--warning", "--danger", "--info", "--ok", "--fail", "--amber", "--ink-chat",
  "--diff-add-text", "--diff-del-text",
  ...["comment", "keyword", "string", "primitive", "property", "constant", "type", "operator"].map((s) => `--syntax-${s}`),
];
const USED = sources.flatMap(([, text]) => [...text.matchAll(TEXT_USE)].map((m) => m[1]));
const TEXT = [...new Set([...FLOOR, ...USED])].filter((t) => !PAIRED.includes(t)).sort();
const STATUS = ["--success", "--warning", "--danger", "--info", "--ok", "--fail", "--amber"];
const LINES = ["--focus", "--line-control", "--idle"];

const classic = (shade: "dark" | "light"): Vars =>
  declarations(legacyCss, (s) => s === ":root" || s === `[data-theme="${shade}"]`);

const hive = (theme: string): Vars => ({
  ...classic("dark"),
  ...declarations(hiveCss, (s) => s === ":root" || s === `[data-theme="${theme}"]`),
});

const opencode = (id: string, dark: boolean): Vars => ({
  ...classic(dark ? "dark" : "light"),
  ...(themeVars(id, dark) ?? {}),
});

const THEMES: [string, Vars][] = [
  ["night", hive("night")],
  ["dusk", hive("dusk")],
  ["contrast", hive("contrast")],
  ["classic dark", classic("dark")],
  ["classic light", classic("light")],
];

const OPENCODE: [string, Vars][] = listThemes()
  .slice(4)
  .flatMap(({ id }): [string, Vars][] => [
    [`${id} dark`, opencode(id, true)],
    [`${id} light`, opencode(id, false)],
  ]);

function lookup(vars: Vars, value: string, hops = 0): string {
  const m = value.trim().match(/^var\((--[\w-]+)(?:,\s*(.+))?\)$/);
  if (!m) return value.trim();
  if (hops > 10) throw new Error(`loop at ${m[1]}`);
  const next = vars[m[1]] ?? m[2];
  if (next === undefined) throw new Error(`${m[1]} is undefined`);
  return lookup(vars, next, hops + 1);
}

function paint(vars: Vars, value: string, over: HexColor): HexColor {
  const v = lookup(vars, value);
  if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v)) {
    const { r, g, b } = hexToRgb(v as HexColor);
    return rgbToHex(r, g, b);
  }
  const rgba = v.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (rgba) return blend(rgbToHex(+rgba[1] / 255, +rgba[2] / 255, +rgba[3] / 255), over, rgba[4] === undefined ? 1 : +rgba[4]);
  const mix = v.match(/^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%,\s*transparent\)$/);
  if (mix) return blend(paint(vars, mix[1], over), over, +mix[2] / 100);
  throw new Error(`unusable colour: ${v}`);
}

function surfaces(vars: Vars): [string, HexColor][] {
  const bg = paint(vars, "var(--bg)", "#000000");
  return [
    ["--bg", bg],
    ["raised", paint(vars, "var(--bg-raised)", bg)],
    ["glass", paint(vars, "var(--glass)", bg)],
  ];
}

function classicGrounds(vars: Vars): [string, HexColor][] {
  const bg = paint(vars, "var(--bg)", "#000000");
  const raised = paint(vars, "var(--bg-raised)", bg);
  const sunken = paint(vars, "var(--bg-sunken)", bg);
  return [
    ["sunken", sunken],
    ["surface-3", paint(vars, "var(--surface-3)", bg)],
    ["selected nav", paint(vars, "var(--fill-selected)", raised)],
    ["active note", paint(vars, "var(--accent-soft)", sunken)],
  ];
}

function failures(vars: Vars, tokens: string[], min: number, grounds = surfaces(vars)): string[] {
  return tokens.flatMap((token) =>
    grounds.flatMap(([where, ground]) => {
      const ratio = contrastRatio(paint(vars, `var(${token})`, ground), ground);
      return ratio < min ? [`${token} on ${where} ${ratio.toFixed(2)}`] : [];
    }),
  );
}

function pairFailures(vars: Vars): string[] {
  const bg = paint(vars, "var(--bg)", "#000000");
  const raised = paint(vars, "var(--bg-raised)", bg);
  const honey = paint(vars, "var(--honey)", bg);
  const accent = paint(vars, "var(--accent)", bg);
  const addGrounds: [string, HexColor][] = [bg, raised].map((g, i) => [`add bg ${i}`, paint(vars, "var(--success-soft)", g)]);
  const delGrounds: [string, HexColor][] = [bg, raised].map((g, i) => [`del bg ${i}`, paint(vars, "var(--danger-soft)", g)]);
  return [
    ...failures(vars, ["--on-honey"], 4.5, [["--honey", honey]]),
    ...failures(vars, ["--accent-ink"], 4.5, [["--accent", accent]]),
    ...failures(vars, ["--diff-add-text"], 4.5, addGrounds),
    ...failures(vars, ["--diff-del-text"], 4.5, delGrounds),
  ];
}

describe("text contrast", () => {
  it("derives the text tokens from the CSS and TSX", () => {
    expect(USED.length).toBeGreaterThan(100);
    expect(TEXT).toContain("--ink-muted");
    expect(TEXT).not.toContain("--on-honey");
  });

  it.each(THEMES)("%s: every text token reads at 4.5:1 on every surface", (_name, vars) => {
    expect(failures(vars, TEXT, 4.5)).toEqual([]);
  });

  it("contrast theme text reads at 7:1", () => {
    expect(failures(hive("contrast"), TEXT, 7)).toEqual([]);
  });

  it.each(THEMES)("%s: focus ring and control lines reach 3:1", (_name, vars) => {
    expect(failures(vars, LINES, 3)).toEqual([]);
  });

  it("status tokens read as text (4.5:1) and as fills (3:1)", () => {
    const problems = THEMES.flatMap(([name, vars]) =>
      [...failures(vars, STATUS, 4.5), ...failures(vars, STATUS, 3)].map((p) => `${name} ${p}`),
    );
    expect(problems).toEqual([]);
  });

  it.each(OPENCODE)("opencode %s passes after ensureContrast", (_name, vars) => {
    expect([...failures(vars, TEXT, 4.5), ...failures(vars, ["--focus", "--line-control"], 3), ...pairFailures(vars)]).toEqual([]);
  });

  it("no CSS or TSX uses --accent or --honey as a text colour", () => {
    const found = sources.flatMap(([file, text]) =>
      text.split("\n").flatMap((line, i) => (HONEY_TEXT_USE.test(line) ? [`${relative(SRC, file)}:${i + 1}`] : [])),
    );
    expect(found).toEqual([]);
  });

  it("--honey-text is defined in every theme", () => {
    for (const [name, vars] of [...THEMES, ...OPENCODE]) {
      expect(vars["--honey-text"], name).toBeDefined();
      expect(() => paint(vars, "var(--honey-text)", "#000000"), name).not.toThrow();
    }
  });

  it.each(THEMES.filter(([name]) => name.startsWith("classic")))("%s: muted text reads on sunken lists, surface-3, the selected nav row and the active note", (_name, vars) => {
    expect(failures(vars, ["--ink-muted", "--muted", "--ink-faint"], 4.5, classicGrounds(vars))).toEqual([]);
  });

  it.each(THEMES.filter(([name]) => name.startsWith("classic")))("%s: diff text reads on diff rows inside a sunken pane", (_name, vars) => {
    const sunken = paint(vars, "var(--bg-sunken)", paint(vars, "var(--bg)", "#000000"));
    expect([
      ...failures(vars, ["--diff-add-text"], 4.5, [["add on sunken", paint(vars, "var(--success-soft)", sunken)]]),
      ...failures(vars, ["--diff-del-text"], 4.5, [["del on sunken", paint(vars, "var(--danger-soft)", sunken)]]),
      ...failures(vars, ["--info"], 4.5, [["hunk on sunken", paint(vars, "var(--info-soft)", sunken)]]),
    ]).toEqual([]);
  });

  it.each(THEMES)("%s: the active note row keeps its preview and time readable", (_name, vars) => {
    const sunken = paint(vars, "var(--bg-sunken)", paint(vars, "var(--bg)", "#000000"));
    expect(failures(vars, ["--ink-soft"], 4.5, [["active note", paint(vars, "var(--accent-soft)", sunken)]])).toEqual([]);
  });

  it("pair rules: on-honey on honey, accent-ink on accent, diff text on diff backgrounds", () => {
    const problems = THEMES.flatMap(([name, vars]) => pairFailures(vars).map((p) => `${name} ${p}`));
    expect(problems).toEqual([]);
  });
});
