import { describe, expect, it } from "vitest";

const sources = import.meta.glob(["../**/*.ts", "../**/*.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const REMOVED = /["'][^"']*terminal\/(ChatView|Composer|SlashPicker|MentionPicker|ChatApprovals|ChatChanges|TestCard|PreviewTab|answering)["']|@\/lib\/(chat|slash)["']|screenFixtures|ChatChanges|PreviewTab/;

describe("removed chat", () => {
  it("reads the whole source tree", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
  });

  it("has no import of a removed chat module", () => {
    const offenders: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      if (file.endsWith("removedchat.test.ts")) continue;
      for (const line of text.split("\n")) {
        if (/^\s*(import|export)\b[^;]*\bfrom\b|^\s*import\s*["']|import\(|vi\.mock\(/.test(line) && REMOVED.test(line)) offenders.push(`${file}: ${line.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("has no multi-line import from a removed module", () => {
    const offenders: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      if (file.endsWith("removedchat.test.ts")) continue;
      for (const m of text.matchAll(/\bfrom\s*(["'][^"']+["'])/g)) if (REMOVED.test(m[1])) offenders.push(`${file}: ${m[1]}`);
    }
    expect(offenders).toEqual([]);
  });
});
