import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useApp } from "@/store";

const KEY = "hivemind.app";

async function load(state: object, version: number | undefined) {
  localStorage.setItem(KEY, JSON.stringify(version === undefined ? { state } : { state, version }));
  await useApp.persist.rehydrate();
}

const fields = () => useApp.getState() as unknown as Record<string, unknown>;

beforeEach(() => {
  localStorage.clear();
  useApp.setState({ slug: null, view: "home", panelMode: "hidden" });
});

afterEach(() => localStorage.clear());

describe("app store", () => {
  it("starts new installs with the Claude panel hidden", () => {
    expect(useApp.getInitialState().panelMode).toBe("hidden");
  });

  it("opens a workspace on the Claude section and keeps another view that was already open", () => {
    useApp.setState({ slug: null, view: "home" });
    useApp.getState().openWorkspace("demo");
    expect(useApp.getState().view).toBe("chat");
    useApp.setState({ view: "board" });
    useApp.getState().openWorkspace("other");
    expect(useApp.getState().view).toBe("board");
  });

  it("maps setPanelMode max to the chat view and keeps the panel mode", () => {
    useApp.setState({ view: "board", panelMode: "right" });
    useApp.getState().setPanelMode("max");
    expect(useApp.getState().view).toBe("chat");
    expect(useApp.getState().panelMode).toBe("right");
  });

  it("has no claudeView, drafts or promptHistory", () => {
    const initial = useApp.getInitialState() as unknown as Record<string, unknown>;
    for (const key of ["claudeView", "setClaudeView", "drafts", "promptHistory", "pushPrompt", "setDraft"]) expect(key in initial, key).toBe(false);
  });

  it("migrates a saved max panel to the chat view and drops the old chat fields", async () => {
    await load({ panelMode: "max", view: "board", claudeView: "terminal", drafts: { demo: "half typed" }, promptHistory: { demo: ["one"] } }, 0);
    expect(useApp.getState().view).toBe("chat");
    expect(useApp.getState().panelMode).toBe("hidden");
    for (const key of ["claudeView", "drafts", "promptHistory"]) expect(key in fields(), key).toBe(false);
  });

  it("migrates version 1 to 2 by dropping the three fields and keeping the rest", async () => {
    await load(
      { themeId: "night", theme: "light", view: "git", panelMode: "bottom", remoteControl: true, terminalFontSize: 15, recent: ["a"], claudeView: "chat", drafts: { demo: "x" }, promptHistory: { demo: ["y"] } },
      1,
    );
    const s = useApp.getState();
    expect(s.themeId).toBe("night");
    expect(s.theme).toBe("light");
    expect(s.view).toBe("git");
    expect(s.panelMode).toBe("bottom");
    expect(s.remoteControl).toBe(true);
    expect(s.terminalFontSize).toBe(15);
    expect(s.recent).toEqual(["a"]);
    for (const key of ["claudeView", "drafts", "promptHistory"]) expect(key in fields(), key).toBe(false);
  });

  it("loads a saved state with no version field", async () => {
    await load({ panelMode: "right", view: "files" }, undefined);
    expect(useApp.getState().view).toBe("files");
    expect(useApp.getState().panelMode).toBe("right");
  });

  it("keeps a saved chat view", async () => {
    await load({ panelMode: "right", view: "chat" }, 1);
    expect(useApp.getState().view).toBe("chat");
    expect(useApp.getState().panelMode).toBe("right");
  });

  it("keeps every field of a state saved by a newer version", async () => {
    await load({ panelMode: "right", view: "board", drafts: { demo: "keep" }, themeId: "later" }, 99);
    const s = useApp.getState();
    expect(s.view).toBe("board");
    expect(s.panelMode).toBe("right");
    expect(fields().drafts).toEqual({ demo: "keep" });
    expect(s.themeId).toBe("later");
  });

  it("writes version 2 without the removed fields", () => {
    useApp.setState({ view: "files" });
    const saved = JSON.parse(localStorage.getItem(KEY)!);
    expect(saved.version).toBe(2);
    for (const key of ["claudeView", "drafts", "promptHistory"]) expect(key in saved.state, key).toBe(false);
  });
});
