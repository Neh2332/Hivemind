import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { declarations, midnightVars, SRC } from "./cssvars";

const css = (...parts: string[]) => readFileSync(join(SRC, ...parts), "utf8").replace(/\r/g, "");
const rule = (file: string, selector: string) => declarations(css(...file.split("/")), (s) => s === selector);

const GHOST_HOVER = "linear-gradient(var(--line-subtle), var(--line-subtle)), var(--fill-ghost)";

describe("component values", () => {
  it("Switch OFF track stays the nearest token", () => {
    expect(rule("ui/Switch.css", ".hv-track").background).toBe("var(--bg-350)");
    expect(midnightVars(false)).not.toHaveProperty("--switch-off");
  });

  it("LogoSearchButton keeps its 8px gap so the label fits the sidebar, and the nearest radius", () => {
    const logo = rule("ui/LogoSearchButton.css", ".hm-logo-search");
    expect(logo.gap).toBe("var(--space-2)");
    expect(logo["border-radius"]).toBe("var(--radius-md)");
  });

  it("AgentRow has the README 14px gap", () => {
    expect(rule("ui/AgentRow.css", ".hm-agent").gap).toBe("calc(var(--space-3) + 2px)");
    expect(midnightVars(false)["--space-3"]).toBe("12px");
  });

  it("ghost buttons hover with the README overlay", () => {
    expect(rule("ui/Button.css", ".hm-btn--ghost:hover:not(:disabled)").background).toBe(GHOST_HOVER);
    expect(rule("styles/base.css", ".btn:hover:not(:disabled)").background).toBe(GHOST_HOVER);
    expect(midnightVars(false)["--line-subtle"]).toBe("rgba(255,255,255,0.05)");
  });

  it("the command bar results card blurs 20px and drops it for reduced transparency", () => {
    const source = css("ui", "CommandBar.css");
    const base = source.slice(source.indexOf(".cb-results {"), source.indexOf("@media (prefers-reduced-transparency: reduce)"));
    expect(base).toContain("-webkit-backdrop-filter: var(--blur-results);");
    expect(base).toContain("\n  backdrop-filter: var(--blur-results);");
    expect(midnightVars(false)["--blur-results"]).toBe("blur(20px)");
    const reduced = source.slice(source.indexOf("@media (prefers-reduced-transparency: reduce)"));
    const block = reduced.slice(0, reduced.indexOf("}\n}") + 3);
    expect(block).toContain("-webkit-backdrop-filter: none;");
    expect(block).toContain("\n    backdrop-filter: none;");
    expect(block).toContain("background: var(--bg-150);");
  });
});
