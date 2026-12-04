import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "test" ? [] : sources(path);
    return /\.(ts|tsx)$/.test(e.name) ? [path] : [];
  });
}

const FILES = sources(SRC).map((path) => ({ name: relative(SRC, path).split("\\").join("/"), text: readFileSync(path, "utf8") }));

const DOWN = /onPointerDown|onMouseDown|onTouchStart|["'](pointerdown|mousedown|touchstart)["']/;

const ALLOWED = [
  "chat/ChatHeader.tsx",
  "chat/Pickers.tsx",
  "components/Workbench.tsx",
  "components/SplitView.tsx",
  "components/ApprovalWatcher.tsx",
  "components/Menu.tsx",
  "components/ContextMenu.tsx",
  "components/OverflowTip.tsx",
  "terminal/TerminalPanel.tsx",
  "lib/overlays.ts",
];

describe("pointer input", () => {
  it("down-event handlers are only on the allowed files", () => {
    expect(FILES.filter((f) => DOWN.test(f.text)).map((f) => f.name).filter((n) => !ALLOWED.includes(n))).toEqual([]);
  });

  it("backdrops do not close on press", () => {
    for (const name of ["components/Modal.tsx", "ui/CommandBar.tsx"]) {
      const file = FILES.find((f) => f.name === name)!;
      expect(file, name).toBeTruthy();
      expect(file.text, name).not.toMatch(/onMouseDown|onPointerDown/);
    }
  });

  it("no onPaste handler prevents default", () => {
    const hits = FILES.filter((f) => /onPaste=\{[^}]*preventDefault/.test(f.text) || /["']paste["'][\s\S]{0,200}preventDefault/.test(f.text)).map((f) => f.name);
    expect(hits).toEqual([]);
  });
});
