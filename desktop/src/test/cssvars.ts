import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
export const hiveCss = readFileSync(join(SRC, "styles", "hive-tokens.css"), "utf8");
export const legacyCss = readFileSync(join(SRC, "styles", "tokens.css"), "utf8");

export function declarations(css: string, match: (selector: string) => boolean): Record<string, string> {
  const out: Record<string, string> = {};
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, selectors, body] of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(",").some((s) => match(s.trim()))) continue;
    for (const decl of body.split(";")) {
      const at = decl.indexOf(":");
      if (at < 0) continue;
      out[decl.slice(0, at).trim()] = decl.slice(at + 1).trim();
    }
  }
  return out;
}

export const effective = (theme: string) =>
  declarations(hiveCss, (s) => s === ":root" || s === `[data-theme="${theme}"]`);
