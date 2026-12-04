import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Hex, blend, contrastRatio } from "./color";

const HERE = dirname(fileURLToPath(import.meta.url));
const tokens = JSON.parse(readFileSync(join(HERE, "..", "..", "..", "design-system", "midnight-terminal-hivemind", "tokens.json"), "utf8"));
const color: Record<string, string> = Object.fromEntries(tokens.color.tokens.map((t: { name: string; value: string }) => [t.name, t.value]));

const GROUNDS = ["bg-000", "bg-050", "bg-100", "bg-150", "bg-200", "bg-250", "bg-300", "bg-350", "bg-panel", "bg-surface", "bg-raised", "bg-well", "bg-track", "bg-bubble", "bg-indicator"].filter((n) => n in color);
const INKS = ["ink-strong", "ink", "ink-soft", "ink-muted", "ink-dim", "ink-body", "ink-user", "ink-max", "ink-quiet", "accent-text"];
const MIN = 4.5;

function over(name: string, ground: string): Hex {
  const m = color[name].match(/^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/)!;
  return blend(`#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`, color[ground] as Hex, Number(m[4]));
}

function inkIn(name: string, more: boolean): string {
  return more && (name === "ink-faint" || name === "ink-muted" || name === "ink-dim") ? color["ink-soft"] : color[name];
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
  it("has the eight bg-000 to bg-350 grounds and the seven chat grounds", () => {
    expect(GROUNDS).toHaveLength(15);
  });

  it("the chat inks and ink-muted read at 4.5:1 on every ground", () => {
    expect(failures(INKS, false)).toEqual([]);
  });

  it("ink-faint is the only token below 4.5:1, and it is a hint colour", () => {
    expect(failures(["ink-faint"], false).length).toBeGreaterThan(0);
    expect(failures(["ink-faint"], false).every((f) => f.startsWith("ink-faint"))).toBe(true);
  });

  it("higher contrast: every ink including ink-faint reads at 4.5:1 on every ground", () => {
    expect(failures([...INKS, "ink-faint"], true)).toEqual([]);
  });

  it("higher contrast swaps ink-faint, ink-muted and ink-dim for ink-soft", () => {
    const css = readFileSync(join(HERE, "..", "styles", "midnight.css"), "utf8");
    expect(css).toMatch(/\[data-contrast="more"\]\s*\{[^}]*--ink-faint:\s*var\(--ink-soft\);[^}]*--ink-muted:\s*var\(--ink-soft\);[^}]*--ink-dim:\s*var\(--ink-soft\);/);
  });

  it("accent and danger read at 4.5:1 on every ground and accent-ink reads on accent", () => {
    expect(failures(["accent", "danger"], false)).toEqual([]);
    expect(contrastRatio(color["accent-ink"] as Hex, color.accent as Hex)).toBeGreaterThanOrEqual(MIN);
  });

  it("ink-dim #8a8c91 passes 4.5:1 on every ground", () => {
    expect(color["ink-dim"]).toBe("#8a8c91");
    expect(failures(["ink-dim"], false)).toEqual([]);
  });

  it("ink-placeholder passes 4.5:1 on bg-raised, bg-000 and bg-100", () => {
    for (const ground of ["bg-raised", "bg-000", "bg-100"]) expect(contrastRatio(color["ink-placeholder"] as Hex, color[ground] as Hex), ground).toBeGreaterThanOrEqual(MIN);
  });

  it("ink-avatar passes 4.5:1 on bg-avatar", () => {
    expect(contrastRatio(color["ink-avatar"] as Hex, color["bg-avatar"] as Hex)).toBeGreaterThanOrEqual(MIN);
  });

  it.each([
    ["added-line", "added-soft", "bg-well"],
    ["removed-line", "removed-soft", "bg-well"],
    ["danger-ink", "danger-tint", "bg-surface"],
    ["accent", "accent-wash", "bg-000"],
  ])("%s passes 4.5:1 on %s over %s", (ink, wash, ground) => {
    expect(contrastRatio(color[ink] as Hex, over(wash, ground))).toBeGreaterThanOrEqual(MIN);
  });
});
