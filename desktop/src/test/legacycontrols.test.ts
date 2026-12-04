import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { declarations, midnightVars, SRC } from "./cssvars";

const clean = (css: string) => css.replace(/\r/g, "");
const sheet = (path: string) => clean(readFileSync(join(SRC, path), "utf8"));
const baseCss = sheet("styles/base.css");
const a11yCss = sheet("styles/a11y.css");
const hiveCss = sheet("styles/hive.css");
const buttonCss = sheet("ui/Button.css");

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return cssFiles(path);
    return e.name.endsWith(".css") ? [path] : [];
  });
}

function stripForcedColors(css: string): string {
  const marker = "@media (forced-colors: active)";
  let out = css;
  for (let at = out.indexOf(marker); at >= 0; at = out.indexOf(marker)) {
    let depth = 0;
    let end = out.indexOf("{", at);
    for (; end < out.length; end++) {
      if (out[end] === "{") depth++;
      if (out[end] === "}" && --depth === 0) break;
    }
    out = out.slice(0, at) + out.slice(end + 1);
  }
  return out;
}

const decls = (css: string, selector: string) => declarations(css, (s) => s === selector);

const BTN_TOKEN = /\.btn(?![\w-])/;

describe("legacy buttons", () => {
  it("legacy .btn never gets a border or a non-pill radius", () => {
    const offenders: string[] = [];
    for (const file of cssFiles(SRC)) {
      const css = stripForcedColors(clean(readFileSync(file, "utf8"))).replace(/\/\*[\s\S]*?\*\//g, "");
      for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!selectors.split(",").some((s) => BTN_TOKEN.test(s))) continue;
        for (const decl of body.split(";")) {
          const at = decl.indexOf(":");
          if (at < 0) continue;
          const prop = decl.slice(0, at).trim();
          const value = decl.slice(at + 1).trim();
          if (prop === "border-radius" && value !== "var(--radius-pill)") offenders.push(`${file} ${selectors.trim()} ${prop}: ${value}`);
          if (prop === "border" && value !== "0") offenders.push(`${file} ${selectors.trim()} ${prop}: ${value}`);
          if (/^border-(?!radius$)/.test(prop)) offenders.push(`${file} ${selectors.trim()} ${prop}: ${value}`);
        }
      }
    }
    expect(offenders).toEqual([]);
    const base = decls(baseCss, ".btn");
    expect(base.border).toBe("0");
    expect(base["border-radius"]).toBe("var(--radius-pill)");
  });

  it("plain .btn renders the Button README ghost", () => {
    const btn = decls(baseCss, ".btn");
    expect(btn.background).toBe("var(--fill-ghost)");
    expect(btn.color).toBe("var(--ink)");
    expect(btn["min-height"]).toBe("var(--control-md)");
    expect(btn.font).toBe("var(--control)");
  });

  it("legacy .btn variants match the hm-btn variants", () => {
    const pick = (d: Record<string, string>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, d[k]]));
    expect(pick(decls(baseCss, ".btn.primary"), ["background", "color"])).toEqual(pick(decls(buttonCss, ".hm-btn--primary"), ["background", "color"]));
    expect(pick(decls(baseCss, ".btn:disabled"), ["background", "color", "cursor"])).toEqual(pick(decls(buttonCss, ".hm-btn:disabled"), ["background", "color", "cursor"]));
    expect(decls(baseCss, ".btn.sm")["min-height"]).toBe(decls(buttonCss, ".hm-btn--sm")["min-height"]);
    expect(decls(baseCss, ".btn.sm").font).toBe(decls(buttonCss, ".hm-btn--sm").font);
    expect(decls(baseCss, ".btn")["min-height"]).toBe(decls(buttonCss, ".hm-btn")["min-height"]);
    expect(decls(baseCss, ".btn")["border-radius"]).toBe(decls(buttonCss, ".hm-btn")["border-radius"]);
    expect(decls(baseCss, ".btn").padding).toBe(decls(buttonCss, ".hm-btn").padding);
  });

  it("disabled comes after primary and danger so it wins", () => {
    const at = (selector: string) => baseCss.indexOf(`\n${selector} {`);
    expect(at(".btn:disabled")).toBeGreaterThan(at(".btn.primary"));
    expect(at(".btn:disabled")).toBeGreaterThan(at(".btn.danger"));
  });

  it("danger keeps its own look and success is gone", () => {
    const danger = decls(baseCss, ".btn.danger");
    expect(danger.background).toBe("var(--danger-soft)");
    expect(danger.color).toBe("var(--danger-ink)");
    expect(baseCss).not.toMatch(/\.btn\.success/);
    expect(baseCss).not.toMatch(/\.btn\.ghost/);
  });

  it("icon buttons are circles at the README sizes", () => {
    const icon = decls(baseCss, ".btn.icon");
    expect(icon.width).toBe("var(--control-md)");
    expect(icon.padding).toBe("0");
    const small = decls(baseCss, ".btn.icon.sm");
    expect(small.width).toBe("var(--control-sm)");
    expect(small.padding).toBe("0");
    const vars = midnightVars(false);
    expect(vars["--control-md"]).toBe("34px");
    expect(vars["--control-sm"]).toBe("30px");
  });

  it("icon-only buttons are transparent at rest and take the ghost hover", () => {
    const quiet = ".btn.icon:not(.primary):not(.danger)";
    expect(decls(baseCss, quiet).background).toBe("transparent");
    expect(decls(baseCss, `${quiet}:hover:not(:disabled)`).background).toBe("linear-gradient(var(--line-subtle), var(--line-subtle)), var(--fill-ghost)");
    expect(baseCss.indexOf(`\n${quiet} {`)).toBeGreaterThan(baseCss.indexOf("\n.btn:disabled {"));
  });

  it("higher contrast draws a control line on every non-primary .btn", () => {
    const more = decls(baseCss, ':root[data-contrast="more"] .btn:not(.primary)');
    expect(more["box-shadow"]).toBe("inset 0 0 0 1px var(--line-control)");
  });
});

describe("legacy inputs", () => {
  const inputs = (css: string) => declarations(css, (s) => s === ".input" || s === ".textarea" || s === ".select");

  it("input, textarea and select use the input look with an inset line and no border", () => {
    const d = decls(baseCss, ".input");
    expect(d.border).toBe("0");
    expect(d.background).toBe("var(--bg-200)");
    expect(d["border-radius"]).toBe("var(--radius-md)");
    expect(d["min-height"]).toBe("var(--control-md)");
    expect(d["box-shadow"]).toBe("inset 0 0 0 1px var(--line-control)");
    expect(inputs(baseCss).border).toBe("0");
  });

  it("focus shows the accent edge and the tint ring", () => {
    expect(decls(baseCss, ".input:focus")["box-shadow"]).toBe("var(--edge-accent), 0 0 0 3px var(--accent-tint)");
    expect(decls(baseCss, ".input:focus")["border-color"]).toBeUndefined();
  });

  it("kbd draws its line as an inset shadow", () => {
    const kbd = decls(baseCss, "kbd");
    expect(kbd.border).toBeUndefined();
    expect(kbd["box-shadow"]).toBe("inset 0 0 0 1px var(--line-control)");
  });
});

describe("legacy cards", () => {
  it(".card and .hv-pane use the Card edge, never a border", () => {
    const card = declarations(baseCss, (s) => s === ".card" || s === ".hv-pane");
    expect(card["box-shadow"]).toBe("var(--edge)");
    expect(card.border).toBeUndefined();
    expect(card["border-radius"]).toBe("var(--radius-lg)");
    expect(card.background).toBe("var(--bg-100)");
  });

  it(".card.selected uses the accent edge", () => {
    expect(decls(baseCss, ".card.selected")["box-shadow"]).toBe("var(--edge-accent)");
  });

  it("markdown code blocks use the edge", () => {
    const pre = decls(baseCss, ".markdown pre");
    expect(pre["box-shadow"]).toBe("var(--edge)");
    expect(pre.border).toBeUndefined();
  });
});

describe("forced colors", () => {
  it("shared controls that lost their border get a CanvasText border in forced colors", () => {
    const at = a11yCss.indexOf("@media (forced-colors: active)");
    const block = a11yCss.slice(at);
    const selectors = block.slice(block.indexOf("{") + 1, block.indexOf("{", block.indexOf("{") + 1));
    const list = selectors.split(",").map((s) => s.trim());
    for (const name of [".btn", ".hv-pane", ".card", ".hv-glass", ".input", ".textarea", ".select"]) expect(list, name).toContain(name);
    expect(block).toContain("border: 1px solid CanvasText");
  });

  it("chat selected states get a CanvasText outline and the composer box a border", () => {
    const block = a11yCss.slice(a11yCss.indexOf("@media (forced-colors: active)"));
    const rule = (selector: string) => block.split("}").find((r) => r.includes(selector)) ?? "";
    for (const sel of ['.chat-tab[aria-selected="true"]', '.chat-wheel-option[data-dist="0"]', '.chat-panel-toggle[aria-pressed="true"]', '.session-panel .hm-agent[aria-pressed="true"]']) {
      expect(rule(sel), sel).toContain("outline: 2px solid CanvasText");
    }
    expect(rule(".composer-box")).toContain("border: 1px solid CanvasText");
  });
});

describe("glass and overlays", () => {
  const ruleBody = (css: string, selector: string) => {
    const at = css.indexOf(`\n${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf("}", at));
  };

  it("overlays add the line-strong edge to the overlay shadow", () => {
    const overlay = ruleBody(hiveCss, ":is(.modal, .toast, .ctx-menu, .menu-pop, .palette, .overflow-tip)");
    expect(overlay).toContain("box-shadow: inset 0 0 0 1px var(--line-strong), var(--overlay);");
    expect(hiveCss.indexOf(":is(.modal, .toast")).toBeGreaterThan(hiveCss.indexOf("\n.hv-glass, .hv-glass-strong {"));
  });

  it("no dead legacy hive controls remain", () => {
    const dead = [".hv-ghost", ".hv-btn", ".hv-cta", ".hv-tool", ".hv-icon-btn", ".hv-path", ".hv-removable", ".hv-live-pill", ".hv-approval", ".hv-bubble", ".hv-mark-tile", ".hv-bee", ".hv-composer", ".hv-select", ".hv-kbd", ".hv-icon-tile"];
    expect(dead.filter((name) => hiveCss.includes(name))).toEqual([]);
  });

  it("the mini composer focus ring is a shadow, not a border colour", () => {
    const focus = ruleBody(hiveCss, ".hv-mini:focus-within");
    expect(focus).toContain("box-shadow: var(--edge-accent)");
    expect(focus).not.toMatch(/border/);
    expect(hiveCss).toContain(".hv-send {");
  });
});

describe("box borders", () => {
  const ALLOWED: Record<string, string> = {
    ".panel": "terminal panel frame, out of scope, and the xterm canvas would cover an inset edge",
    ".gelato-table-scroll": "its sticky table header paints bg-100 over an inset top edge",
    ".fv-markdown th": "table grid, shares its rule with td",
    ".fv-markdown td": "table grid",
    ".hv-chip": "alert chips in the page header, out of scope",
    ".seg": "FileViewer's own toggle in NotesView.css, not one of the restyled controls",
  };

  it("full 1px box borders exist only on the allowlisted rules", () => {
    const found = new Set<string>();
    const offenders: string[] = [];
    for (const file of cssFiles(SRC)) {
      const css = stripForcedColors(clean(readFileSync(file, "utf8"))).replace(/\/\*[\s\S]*?\*\//g, "");
      for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!body.split(";").some((d) => /^\s*border\s*:\s*1px solid/.test(d))) continue;
        for (const selector of selectors.split(",").map((s) => s.trim())) {
          if (selector in ALLOWED) found.add(selector);
          else offenders.push(`${file} ${selector}`);
        }
      }
    }
    expect(offenders).toEqual([]);
    expect([...found].sort()).toEqual(Object.keys(ALLOWED).sort());
  });
});
