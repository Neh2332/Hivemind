import { describe, expect, it } from "vitest";
import { filterCommands, slashAction, slashQueryOf, terminalNeeded, type SlashCommand } from "@/chat/slash";

const row = (name: string, opens: SlashCommand["opens"], source = "built-in", aliases: string[] = []): SlashCommand => ({
  name,
  description: name,
  source,
  aliases,
  opens,
});

const COMMANDS = [
  row("clear", "output", "built-in", ["reset", "new"]),
  row("model", "dialog"),
  row("permissions", "dialog", "built-in", ["allowed-tools"]),
  row("plan", "output"),
  row("compact", "output"),
  row("config", "dialog", "built-in", ["settings"]),
  row("doctor", "turn"),
  row("diff", "dialog"),
  row("context", "output"),
  row("deploy-check", "turn", "project"),
  row("mine", "dialog", "user"),
];

describe("slash mapping", () => {
  it("maps the commands that have a chat equivalent", () => {
    expect(slashAction("model", COMMANDS)).toEqual({ kind: "model" });
    expect(slashAction("clear", COMMANDS)).toEqual({ kind: "new" });
    expect(slashAction("new", COMMANDS)).toEqual({ kind: "new" });
    expect(slashAction("reset", COMMANDS)).toEqual({ kind: "new" });
    expect(slashAction("permissions", COMMANDS)).toEqual({ kind: "mode" });
    expect(slashAction("allowed-tools", COMMANDS)).toEqual({ kind: "mode" });
    expect(slashAction("plan", COMMANDS)).toEqual({ kind: "mode", mode: "plan" });
  });

  it("sends compact, custom commands, skills and unknown names as prompt text", () => {
    expect(slashAction("compact", COMMANDS)).toEqual({ kind: "prompt" });
    expect(slashAction("context", COMMANDS)).toEqual({ kind: "prompt" });
    expect(slashAction("deploy-check", COMMANDS)).toEqual({ kind: "prompt" });
    expect(slashAction("mine", COMMANDS)).toEqual({ kind: "prompt" });
    expect(slashAction("brand-new-skill")).toEqual({ kind: "prompt" });
  });

  it("sends terminal-only commands and unmapped built-in dialogs to the terminal", () => {
    for (const name of ["config", "settings", "login", "logout", "doctor", "terminal-setup", "vim", "diff"]) {
      expect(slashAction(name, COMMANDS)).toEqual({ kind: "terminal" });
    }
  });

  it("accepts a leading slash and any case", () => {
    expect(slashAction("/Model", COMMANDS)).toEqual({ kind: "model" });
  });

  it("words the terminal toast", () => {
    expect(terminalNeeded("config")).toBe("/config needs Claude Code's own terminal. Open a shell and run claude there.");
    expect(terminalNeeded("/vim")).toBe("/vim needs Claude Code's own terminal. Open a shell and run claude there.");
  });
});

describe("slash filtering", () => {
  it("reads the query only while the text is one slash word", () => {
    expect(slashQueryOf("/mo")).toBe("mo");
    expect(slashQueryOf("/")).toBe("");
    expect(slashQueryOf("/model now")).toBeNull();
    expect(slashQueryOf("hi /model")).toBeNull();
  });

  it("puts prefix matches first and matches aliases", () => {
    const names = (q: string) => filterCommands(COMMANDS, q).map((c) => c.name);
    expect(names("co")).toEqual(["compact", "config", "context"]);
    expect(names("reset")).toEqual(["clear"]);
    expect(names("eck")).toEqual(["deploy-check"]);
    expect(names("")).toHaveLength(COMMANDS.length);
  });
});
