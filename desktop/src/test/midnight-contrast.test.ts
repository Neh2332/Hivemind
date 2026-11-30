import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Hex, contrastRatio } from "./color";

const HERE = dirname(fileURLToPath(import.meta.url));
const tokens = JSON.parse(readFileSync(join(HERE, "..", "..", "..", "design-system", "midnight-terminal-hivemind", "tokens.json"), "utf8"));
const color: Record<string, string> = Object.fromEntries(tokens.color.tokens.map((t: { name: string; value: string }) => [t.name, t.value]));

const GROUNDS = ["bg-000", "bg-050", "bg-100", "bg-150", "bg-200", "bg-250", "bg-300", "bg-350"].filter((n) => n in color);
const INKS = ["ink-strong", "ink", "ink-soft", "ink-muted"];
const MIN = 4.5;

function inkIn(name: string, more: boolean): string {
  return more && (name === "ink-faint" || name === "ink-muted") ? color["ink-soft"] : color[name];
}

function failures(inks: string[], more: boolean): string[] {
  return inks.flatMap((ink) =>
    GROUNDS.flatMap((ground) => {
      const ratio = contrastRatio(inkIn(ink, more) as Hex, color[ground] as Hex);
      return ratio < MIN ? [`${ink} on ${ground} ${ratio.toFixed(2)}`] : [];
    }),
  );
}

describe("midnight ink on ground", () => {
  it("has bg-000 to bg-350 grounds", () => {
    expect(GROUNDS).toHaveLength(8);
  });

  it("ink-strong, ink, ink-soft and ink-muted read at 4.5:1 on every ground", () => {
    expect(failures(INKS, false)).toEqual([]);
  });

  it("ink-faint is the only token below 4.5:1, and it is a hint colour", () => {
    expect(failures(["ink-faint"], false).length).toBeGreaterThan(0);
    expect(failures(["ink-faint"], false).every((f) => f.startsWith("ink-faint"))).toBe(true);
  });

  it("higher contrast: every ink including ink-faint reads at 4.5:1 on every ground", () => {
    expect(failures([...INKS, "ink-faint"], true)).toEqual([]);
  });

  it("higher contrast swaps ink-faint and ink-muted for ink-soft", () => {
    const css = readFileSync(join(HERE, "..", "styles", "midnight.css"), "utf8");
    expect(css).toMatch(/\[data-contrast="more"\]\s*\{[^}]*--ink-faint:\s*var\(--ink-soft\);[^}]*--ink-muted:\s*var\(--ink-soft\);/);
  });

  it("accent and danger read at 4.5:1 on every ground and accent-ink reads on accent", () => {
    expect(failures(["accent", "danger"], false)).toEqual([]);
    expect(contrastRatio(color["accent-ink"] as Hex, color.accent as Hex)).toBeGreaterThanOrEqual(MIN);
  });
});
