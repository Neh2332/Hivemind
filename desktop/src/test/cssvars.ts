import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const sheet = (name: string) => readFileSync(join(SRC, "styles", name), "utf8").replace(/\r/g, "");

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

const MIDNIGHT = ':root[data-design="midnight"]';

export function midnightVars(more: boolean): Record<string, string> {
  const only = (selector: string) => (s: string) => s === selector;
  return {
    ...declarations(sheet("tokens.css"), only(":root")),
    ...declarations(sheet("hive-tokens.css"), only(":root")),
    ...declarations(sheet("midnight.css"), only(MIDNIGHT)),
    ...declarations(sheet("midnight-deferred.css"), only(MIDNIGHT)),
    ...declarations(sheet("legacy-aliases.css"), only(MIDNIGHT)),
    ...(more ? declarations(sheet("midnight.css"), only(`${MIDNIGHT}[data-contrast="more"]`)) : {}),
    ...(more ? declarations(sheet("legacy-aliases.css"), only(`${MIDNIGHT}[data-contrast="more"]`)) : {}),
  };
}
