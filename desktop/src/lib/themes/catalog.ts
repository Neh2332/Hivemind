import { ensureContrast } from "./contrast";
import { blend, hexToRgb, rgbToHex, shift, withAlpha } from "./opencode/color";
import { resolveThemeVariant } from "./opencode/resolve";
import type { DesktopTheme, HexColor, ThemeVariant } from "./opencode/types";

export interface ThemeEntry {
  id: string;
  name: string;
}

const DEFAULT_ID = "hivemind";
const CACHE_KEY = "hivemind.theme-vars";

const TEXT_VARS = [
  "--text", "--text-2", "--muted", "--danger", "--success", "--warning", "--info",
  ...["comment", "keyword", "string", "primitive", "property", "constant", "type", "operator"].map((s) => `--syntax-${s}`),
];

const SHADOW_DARK = "0 10px 30px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.3)";
const SHADOW_LIGHT = "0 10px 30px rgba(60, 50, 20, 0.14), 0 2px 6px rgba(60, 50, 20, 0.08)";

function validVariant(v: unknown): boolean {
  const x = v as { palette?: unknown; seeds?: unknown } | null;
  return !!x && typeof x === "object" && (typeof x.palette === "object" || typeof x.seeds === "object");
}

function validTheme(t: unknown): t is DesktopTheme {
  const x = t as DesktopTheme | null;
  return !!x && typeof x.id === "string" && typeof x.name === "string" && validVariant(x.light) && validVariant(x.dark);
}

const modules = import.meta.glob("./opencode/themes/*.json", { eager: true, import: "default" });
const bundled = new Map<string, DesktopTheme>();
for (const m of Object.values(modules)) {
  if (validTheme(m)) bundled.set(m.id, m);
}

export const HIVE_THEMES = ["night", "dusk", "contrast"] as const;

export function isHiveTheme(id: string): boolean {
  return (HIVE_THEMES as readonly string[]).includes(id);
}

export function isDarkTheme(): boolean {
  return document.documentElement.dataset.theme !== "light";
}

export function dataThemeFor(themeId: string, shade: "dark" | "light"): string {
  return isHiveTheme(themeId) ? themeId : shade;
}

function savedThemeId(saved: { themeId?: unknown }, version: number): unknown {
  return version < 3 && (saved.themeId === DEFAULT_ID || saved.themeId === undefined) ? "night" : saved.themeId;
}

export function prePaintTheme(
  saved: { themeId?: unknown; theme?: unknown } | undefined,
  prefersDark: boolean,
  version = 3,
): string {
  if (!saved) return "night";
  const id = savedThemeId(saved, version);
  if (typeof id === "string" && isHiveTheme(id)) return id;
  return saved.theme === "light" || (saved.theme === "system" && !prefersDark) ? "light" : "dark";
}

export function listThemes(): ThemeEntry[] {
  const rest = [...bundled.values()]
    .map(({ id, name }) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return [
    { id: "night", name: "Night" },
    { id: "dusk", name: "Dusk" },
    { id: "contrast", name: "Contrast" },
    { id: DEFAULT_ID, name: "Classic" },
    ...rest,
  ];
}

function solid(value: string | undefined, over: HexColor): HexColor {
  if (value?.startsWith("#")) {
    const { r, g, b } = hexToRgb(value as HexColor);
    return rgbToHex(r, g, b);
  }
  const m = value?.match(/^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/);
  if (m) return blend(rgbToHex(+m[1] / 255, +m[2] / 255, +m[3] / 255), over, +m[4]);
  throw new Error(`unusable colour: ${value}`);
}

function buildVars(variant: ThemeVariant, dark: boolean): Record<string, string> {
  const t: Record<string, string> = resolveThemeVariant(variant, dark);
  const plain: Record<string, string> = resolveThemeVariant({ ...variant, overrides: undefined }, dark);
  const follow = (m: Record<string, string>, name: string) => {
    let v: string | undefined = m[name];
    for (let i = 0; i < 4 && v?.startsWith("var(--"); i++) v = m[v.slice(6, -1)];
    return v;
  };
  const raw = (name: string) => follow(t, name) ?? follow(plain, name);
  const base = (variant.palette ?? variant.seeds)!;
  const ink = (variant.palette?.ink ?? solid(raw("text-strong"), "#000000")) as HexColor;

  const bg = solid(raw("background-base"), solid(raw("background-weak"), "#000000"));
  const pick = (name: string) => solid(raw(name), bg);
  const keep = (name: string) => {
    const v = raw(name);
    return v?.startsWith("#") ? pick(name) : v!;
  };

  const surface3 = pick("surface-raised-stronger");
  const text = pick("text-strong");
  const text2 = pick("text-base");
  const muted = pick("text-weak");
  const accent = pick("surface-brand-base");
  const danger = pick("icon-critical-base");
  const success = pick("icon-success-base");
  const warning = pick("icon-warning-base");
  const info = pick("icon-info-base");
  const bright = (c: HexColor) => shift(c, { l: dark ? 0.08 : -0.08 });
  const keyword = pick("syntax-keyword");
  const property = pick("syntax-property");
  const surface = pick("surface-raised-base");
  const grounds = [bg, surface];
  const readable = (c: HexColor, on = grounds) => ensureContrast(c, on, 4.5);
  const onSoft = (name: string) => grounds.map((g) => solid(raw(name), g));

  const vars: Record<string, string> = {
    "--bg": bg,
    "--bg-sunken": dark ? shift(bg, { l: -0.02 }) : blend(ink, bg, 0.03),
    "--surface": surface,
    "--surface-2": pick("surface-raised-strong"),
    "--surface-3": surface3,
    "--hover": keep("surface-base-hover"),
    "--active": keep("surface-base-active"),
    "--border": keep("border-weak-base"),
    "--border-strong": keep("border-strong-base"),
    "--text": text,
    "--text-2": text2,
    "--muted": muted,
    "--accent": accent,
    "--accent-hover": pick("surface-brand-hover"),
    "--accent-ink": pick("text-on-brand-base"),
    "--accent-soft": withAlpha(base.primary, 0.14),
    "--danger": danger,
    "--success": success,
    "--warning": warning,
    "--info": info,
    "--danger-soft": keep("surface-critical-weak"),
    "--success-soft": keep("surface-success-weak"),
    "--warning-soft": keep("surface-warning-weak"),
    "--info-soft": keep("surface-info-weak"),
    "--term-bg": dark ? pick("background-stronger") : bg,
    "--shadow": dark ? SHADOW_DARK : SHADOW_LIGHT,
    "--hex-stroke": withAlpha(accent, dark ? 0.05 : 0.07),
    "--honey": accent,
    "--honey-strong": pick("surface-brand-hover"),
    "--honey-soft": withAlpha(accent, 0.14),
    "--honey-faint": withAlpha(accent, 0.06),
    "--diff-add-text": pick("text-diff-add-base"),
    "--diff-del-text": pick("text-diff-delete-base"),
    "--ansi-black": surface3,
    "--ansi-red": danger,
    "--ansi-green": success,
    "--ansi-yellow": warning,
    "--ansi-blue": info,
    "--ansi-magenta": keyword,
    "--ansi-cyan": property,
    "--ansi-white": text2,
    "--ansi-bright-black": muted,
    "--ansi-bright-red": bright(danger),
    "--ansi-bright-green": bright(success),
    "--ansi-bright-yellow": bright(warning),
    "--ansi-bright-blue": bright(info),
    "--ansi-bright-magenta": bright(keyword),
    "--ansi-bright-cyan": bright(property),
    "--ansi-bright-white": text,
    "--syntax-comment": pick("syntax-comment"),
    "--syntax-keyword": keyword,
    "--syntax-string": pick("syntax-string"),
    "--syntax-primitive": pick("syntax-primitive"),
    "--syntax-property": property,
    "--syntax-constant": pick("syntax-constant"),
    "--syntax-type": pick("syntax-type"),
    "--syntax-operator": pick("syntax-operator"),
  };
  for (const name of TEXT_VARS) vars[name] = readable(vars[name] as HexColor);
  return {
    ...vars,
    "--honey-text": readable(accent),
    "--accent-ink": readable(vars["--accent-ink"] as HexColor, [accent]),
    "--diff-add-text": readable(vars["--diff-add-text"] as HexColor, [...grounds, ...onSoft("surface-success-weak")]),
    "--diff-del-text": readable(vars["--diff-del-text"] as HexColor, [...grounds, ...onSoft("surface-critical-weak")]),
    "--focus": ensureContrast(pick("border-interactive-focus"), grounds, 3),
    "--line-control": ensureContrast(pick("border-strong-base"), grounds, 3),
  };
}

export function themeVars(id: string, dark: boolean): Record<string, string> | null {
  const theme = bundled.get(id);
  if (!theme) return null;
  return buildVars(dark ? theme.dark : theme.light, dark);
}

let names: string[] | null = null;

function varNames(): string[] {
  if (!names) {
    const first = bundled.keys().next().value;
    names = first ? Object.keys(themeVars(first, true) ?? {}) : [];
  }
  return names;
}

export function applyTheme(id: string, dark: boolean): void {
  const style = document.documentElement.style;
  for (const name of varNames()) style.removeProperty(name);
  const vars = themeVars(id, dark);
  if (!vars) return;
  for (const [name, value] of Object.entries(vars)) style.setProperty(name, value);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ id, dark, vars }));
  } catch {
    return;
  }
}

export function applyCachedTheme(): void {
  try {
    const app = JSON.parse(localStorage.getItem("hivemind.app") ?? "{}");
    const saved = savedThemeId(app?.state ?? {}, typeof app?.version === "number" ? app.version : 0);
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
    const dark = isDarkTheme();
    if (!cached?.vars || cached.id !== saved || cached.dark !== dark) return;
    const style = document.documentElement.style;
    for (const [name, value] of Object.entries(cached.vars)) style.setProperty(name, String(value));
  } catch {
    return;
  }
}
