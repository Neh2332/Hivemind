import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useApp } from "@/store";

const KEY = "hivemind.app";

async function load(state: object, version: number | undefined) {
  localStorage.setItem(KEY, JSON.stringify(version === undefined ? { state } : { state, version }));
  await useApp.persist.rehydrate();
}

beforeEach(() => {
  localStorage.clear();
  useApp.setState({ slug: null, view: "home", panelMode: "hidden", drafts: {}, promptHistory: {} });
});

afterEach(() => localStorage.clear());

describe("app store", () => {
  it("starts new installs with the Claude panel hidden", () => {
    expect(useApp.getInitialState().panelMode).toBe("hidden");
  });

  it("opens a workspace on Hive chat and keeps another view that was already open", () => {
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

  it("migrates a saved max panel to the chat view and keeps drafts and history", async () => {
    await load({ panelMode: "max", view: "board", drafts: { demo: "half typed" }, promptHistory: { demo: ["one", "two"] } }, 0);
    expect(useApp.getState().view).toBe("chat");
    expect(useApp.getState().panelMode).toBe("hidden");
    expect(useApp.getState().drafts).toEqual({ demo: "half typed" });
    expect(useApp.getState().promptHistory).toEqual({ demo: ["one", "two"] });
  });

  it("loads a saved state from before versions with a normal panel unchanged", async () => {
    await load({ panelMode: "bottom", view: "git", drafts: { demo: "x" } }, 0);
    expect(useApp.getState().view).toBe("git");
    expect(useApp.getState().panelMode).toBe("bottom");
    expect(useApp.getState().drafts).toEqual({ demo: "x" });
  });

  it("loads a saved state with no version field", async () => {
    await load({ panelMode: "right", view: "files" }, undefined);
    expect(useApp.getState().view).toBe("files");
    expect(useApp.getState().panelMode).toBe("right");
  });

  it("keeps every field of a state saved by a newer version", async () => {
    await load({ panelMode: "right", view: "board", drafts: { demo: "keep" }, promptHistory: { demo: ["a"] }, themeId: "later" }, 99);
    const s = useApp.getState();
    expect(s.view).toBe("board");
    expect(s.panelMode).toBe("right");
    expect(s.drafts).toEqual({ demo: "keep" });
    expect(s.promptHistory).toEqual({ demo: ["a"] });
    expect(s.themeId).toBe("later");
  });

  it("writes version 1", () => {
    useApp.setState({ view: "files" });
    expect(JSON.parse(localStorage.getItem(KEY)!).version).toBe(1);
  });
});
