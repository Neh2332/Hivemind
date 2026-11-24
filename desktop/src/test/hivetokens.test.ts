import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import design from "../../../docs/design/hive-glass/tokens.json";
import { themeVars } from "../lib/themes/catalog";
import { blend, contrastRatio, rgbToHex } from "../lib/themes/opencode/color";
import type { HexColor } from "../lib/themes/opencode/types";
import { SRC, declarations, effective, hiveCss, legacyCss } from "./cssvars";

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "test" ? [] : walk(path);
    return /\.(css|tsx)$/.test(e.name) ? [path] : [];
  });
}

const THEMES = ["night", "dusk", "contrast"] as const;
type Theme = (typeof THEMES)[number];

const TWEAKS: Record<Theme, Record<string, string>> = {
  night: { "line-control": "rgba(255,255,255,0.34)", idle: "#7a746b" },
  dusk: { "line-control": "rgba(255,255,255,0.35)", idle: "#78726a" },
  contrast: {},
};

const ROOT_TWEAKS: Record<string, string> = {
  "rail-width": "76px",
};

const ADDED: Record<string, string> = {
  "--sp-1": "4px",
  "--sp-2": "8px",
  "--sp-3": "12px",
  "--sp-4": "16px",
  "--sp-5": "24px",
  "--sp-6": "32px",
  "--sp-7": "48px",
  "--fs-caption": "12px",
  "--fs-meta": "12.5px",
  "--fs-label": "13px",
  "--fs-body": "13.5px",
  "--fs-row": "14.5px",
  "--fs-section": "16px",
  "--fs-drawer": "18px",
  "--fs-page": "22px",
  "--lh-tight": "1.3",
  "--lh-body": "1.55",
  "--lh-code": "1.45",
  "--page-pad": "var(--space-28)",
  "--section-gap": "var(--sp-6)",
  "--block-gap": "var(--sp-4)",
  "--measure": "72ch",
  "--rail-width": "76px",
  "--rail-item-h": "52px",
};

const flat = (value: string) => value.replace(/\s+/g, "");

const PLAIN_GROUPS = [
  design.spacing,
  design.radius,
  design.shadow,
  design.blur,
  design.duration,
  design.easing,
  design.layout,
  design.zIndex,
];

function colour(value: string, over?: HexColor): HexColor {
  if (value.startsWith("#")) return value as HexColor;
  const m = value.match(/^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/);
  if (!m || !over) throw new Error(`unusable colour: ${value}`);
  return blend(rgbToHex(+m[1] / 255, +m[2] / 255, +m[3] / 255), over, +m[4]);
}

describe("hive-tokens.css matches the design package", () => {
  it.each(THEMES)("%s colour tokens", (theme) => {
    const vars = effective(theme);
    for (const token of design.color.tokens) {
      const expected = TWEAKS[theme][token.name] ?? token.value[theme];
      expect(flat(vars[`--${token.name}`] ?? "missing"), `${theme} --${token.name}`).toBe(flat(expected));
    }
  });

  it.each(THEMES)("%s spacing, radius, shadow, blur, duration, easing, layout and z-index tokens", (theme) => {
    const vars = effective(theme);
    for (const group of PLAIN_GROUPS) {
      for (const token of group.tokens) {
        const expected = ROOT_TWEAKS[token.name] ?? token.value;
        expect(flat(vars[`--${token.name}`] ?? "missing"), `${theme} --${token.name}`).toBe(flat(expected));
      }
    }
  });

  it("defines the task 23 spacing, type and layout tokens", () => {
    const root = declarations(hiveCss, (s) => s === ":root");
    expect(Object.fromEntries(Object.keys(ADDED).map((name) => [name, root[name]]))).toEqual(ADDED);
  });

  it("keeps Classic out of the night block", () => {
    expect(declarations(hiveCss, (s) => s === ":root")["--bg"]).toBeUndefined();
    expect(declarations(hiveCss, (s) => s === ":root")["--blur-glass"]).toBeUndefined();
  });

  it("points the sans font at the user-overridable --font-ui", () => {
    expect(declarations(hiveCss, (s) => s === ":root")["--font-sans"]).toBe("var(--font-ui)");
  });

  it("has no type classes", () => {
    expect(hiveCss).not.toMatch(/^\.[a-z-]+\s*\{/m);
  });

  it("has a night, dusk and contrast theme in the design", () => {
    expect(design.color.themes.map((t) => t.id)).toEqual([...THEMES]);
  });
});

describe("hive theme contrast", () => {
  const ratio = (fg: string, bg: string) => contrastRatio(colour(fg, bg as HexColor), bg as HexColor);

  describe.each(THEMES)("%s", (theme) => {
    const vars = effective(theme);
    const bg = vars["--bg"] as HexColor;
    const glass = colour(vars["--glass"], bg);
    const strong = theme === "contrast";
    const textMin = strong ? 7 : 4.5;

    it.each([
      ["--ink", textMin],
      ["--ink-soft", textMin],
    ])("%s reads on the ground and on glass", (name, min) => {
      const fg = vars[name];
      expect(ratio(fg, bg), `${name} on --bg`).toBeGreaterThanOrEqual(min);
      expect(ratio(fg, glass), `${name} on glass`).toBeGreaterThanOrEqual(min);
    });

    it("--ink-muted reads as body text at 4.5:1 (7:1 in contrast)", () => {
      const min = textMin;
      expect(ratio(vars["--ink-muted"], bg), "--ink-muted on --bg").toBeGreaterThanOrEqual(min);
      expect(ratio(vars["--ink-muted"], glass), "--ink-muted on glass").toBeGreaterThanOrEqual(min);
    });

    it("--on-honey reads on --honey", () => {
      expect(ratio(vars["--on-honey"], vars["--honey"])).toBeGreaterThanOrEqual(textMin);
    });

    it.each(["--ok", "--fail", "--amber", "--info"])("%s is visible on the ground", (name) => {
      expect(ratio(vars[name], bg), name).toBeGreaterThanOrEqual(strong ? 7 : 3);
    });

    it("--line-control is visible on the ground", () => {
      expect(ratio(vars["--line-control"], bg)).toBeGreaterThanOrEqual(3);
    });
  });
});

describe("hive tokens under every theme", () => {
  const legacyNames = Object.keys(declarations(legacyCss, () => true));
  const hiveBlocks = declarations(
    hiveCss,
    (s) => s === '[data-theme="night"]' || s === '[data-theme="dusk"]' || s === '[data-theme="contrast"]',
  );

  it("defines every colour, line, fill, shadow and glass token of the hive themes for Classic", () => {
    const missing = Object.keys(hiveBlocks).filter(
      (name) => !name.startsWith("--radius") && !legacyNames.includes(name),
    );
    expect(missing).toEqual([]);
  });

  const classic = (selector: string) => (s: string) => s === ":root" || s === selector;
  const contexts: [string, Record<string, string>][] = [
    ["classic dark", declarations(legacyCss, classic('[data-theme="dark"]'))],
    ["classic light", declarations(legacyCss, classic('[data-theme="light"]'))],
    ...THEMES.map((theme): [string, Record<string, string>] => [
      theme,
      {
        ...declarations(legacyCss, classic('[data-theme="dark"]')),
        ...declarations(hiveCss, classic(`[data-theme="${theme}"]`)),
      },
    ]),
    ["opencode dark", { ...declarations(legacyCss, classic('[data-theme="dark"]')), ...(themeVars("nord", true) ?? {}) }],
    ["opencode light", { ...declarations(legacyCss, classic('[data-theme="light"]')), ...(themeVars("nord", false) ?? {}) }],
  ];

  function resolve(vars: Record<string, string>, name: string, hops: number): string[] {
    if (hops > 10) return [`${name}: loop`];
    const value = vars[name];
    if (value === undefined) return [`${name}: undefined`];
    return [...value.matchAll(/var\((--[a-zA-Z0-9-]+)/g)].flatMap(([, ref]) => resolve(vars, ref, hops + 1));
  }

  it.each(contexts)("%s resolves every token without a loop", (_label, vars) => {
    const problems = Object.keys(vars).flatMap((name) => resolve(vars, name, 0));
    expect(problems).toEqual([]);
  });

  it.each(THEMES)("%s keeps the legacy aliases the hive set did not define", (theme) => {
    const vars = effective(theme);
    const all = declarations(hiveCss, (s) => s === ":root" || s.startsWith("[data-theme="));
    for (const name of ["--surface-3", "--active", "--focus", "--danger-soft", "--success-soft", "--warning-soft", "--info-soft", "--hex-stroke"]) {
      expect(vars[name] ?? all[name], `${theme} ${name}`).toBeDefined();
    }
  });
});

const sources = Object.fromEntries(walk(SRC).map((file) => [file, readFileSync(file, "utf8")]));

describe("css variables", () => {
  const defined = new Set<string>([
    ...Object.keys(declarations(legacyCss, () => true)),
    ...Object.keys(declarations(hiveCss, () => true)),
    ...Object.keys(themeVars("nord", true) ?? {}),
  ]);
  for (const [file, text] of Object.entries(sources)) {
    if (file.endsWith(".css")) for (const name of Object.keys(declarations(text, () => true))) defined.add(name);
    else for (const [, name] of text.matchAll(/["'`](--[a-z0-9-]+)["'`]\s*:/g)) defined.add(name);
  }

  it("resolve every var(--x) to a defined name", () => {
    const missing: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      for (const [, name] of text.matchAll(/var\((--[a-zA-Z0-9-]+)/g)) {
        if (!defined.has(name)) missing.push(`${file} ${name}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("never import a stylesheet from a url", () => {
    const found = Object.entries(sources)
      .filter(([file, text]) => file.endsWith(".css") && /@import\s+url\(/.test(text))
      .map(([file]) => file);
    expect(found).toEqual([]);
  });
});
