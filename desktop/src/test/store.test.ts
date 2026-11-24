import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useApp, VIEW_IDS } from "@/store";
import { VIEWS } from "@/views/registry";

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

  it("writes version 3 without the removed fields", () => {
    useApp.setState({ view: "files" });
    const saved = JSON.parse(localStorage.getItem(KEY)!);
    expect(saved.version).toBe(3);
    for (const key of ["claudeView", "drafts", "promptHistory"]) expect(key in saved.state, key).toBe(false);
  });

  it("version 2 to 3 maps hivemind to night and sets themeNotice", async () => {
    await load({ themeId: "hivemind", view: "board" }, 2);
    expect(useApp.getState().themeId).toBe("night");
    expect(useApp.getState().themeNotice).toBe(true);
  });

  it("version 2 to 3 with no themeId sets night and themeNotice", async () => {
    useApp.setState({ themeId: "dusk", themeNotice: false });
    await load({ view: "board" }, 2);
    expect(useApp.getState().themeId).toBe("night");
    expect(useApp.getState().themeNotice).toBe(true);
  });

  it("version 2 to 3 keeps a chosen non-default theme", async () => {
    useApp.setState({ themeNotice: false });
    await load({ themeId: "dusk" }, 2);
    expect(useApp.getState().themeId).toBe("dusk");
    expect(useApp.getState().themeNotice).toBe(false);
    await load({ themeId: "opencode:tokyonight" }, 2);
    expect(useApp.getState().themeId).toBe("opencode:tokyonight");
    expect(useApp.getState().themeNotice).toBe(false);
  });

  it("an unknown saved view becomes home", async () => {
    await load({ view: "dev", themeId: "night" }, 2);
    expect(useApp.getState().view).toBe("home");
  });

  it("version 0 to 3 runs every step", async () => {
    useApp.setState({ themeNotice: false });
    await load({ panelMode: "max", view: "board", themeId: "hivemind", claudeView: "terminal" }, 0);
    const s = useApp.getState();
    expect(s.view).toBe("chat");
    expect(s.panelMode).toBe("hidden");
    expect("claudeView" in fields()).toBe(false);
    expect(s.themeId).toBe("night");
    expect(s.themeNotice).toBe(true);
  });

  it("version 99 keeps every field", async () => {
    useApp.setState({ themeNotice: false });
    await load({ themeId: "hivemind", view: "later-view", zoom: 2.5, motion: "reduce", glass: false, screenReader: true, extra: 1 }, 99);
    const s = fields();
    expect(s.themeId).toBe("hivemind");
    expect(s.view).toBe("later-view");
    expect(s.zoom).toBe(2.5);
    expect(s.motion).toBe("reduce");
    expect(s.glass).toBe(false);
    expect(s.screenReader).toBe(true);
    expect(s.extra).toBe(1);
    expect(s.themeNotice).toBe(false);
  });

  it("new fields default to zoom 1, screenReader false, motion system, glass true", () => {
    const initial = useApp.getInitialState();
    expect(initial.zoom).toBe(1);
    expect(initial.screenReader).toBe(false);
    expect(initial.motion).toBe("system");
    expect(initial.glass).toBe(true);
    expect(initial.themeNotice).toBe(false);
    expect(initial.themeId).toBe("night");
  });

  it("setZoom clamps to 0.8..3 and rounds to 0.1", () => {
    const { setZoom } = useApp.getState();
    setZoom(0.5);
    expect(useApp.getState().zoom).toBe(0.8);
    setZoom(3.4);
    expect(useApp.getState().zoom).toBe(3);
    setZoom(1.26);
    expect(useApp.getState().zoom).toBe(1.3);
    setZoom(1.1 + 0.1);
    expect(useApp.getState().zoom).toBe(1.2);
    setZoom(Number.NaN);
    expect(useApp.getState().zoom).toBe(1);
  });

  it("setters update screenReader, motion, glass and clear the theme notice", () => {
    const s = useApp.getState();
    s.setScreenReader(true);
    s.setMotion("reduce");
    s.setGlass(false);
    useApp.setState({ themeNotice: true });
    useApp.getState().clearThemeNotice();
    const after = useApp.getState();
    expect([after.screenReader, after.motion, after.glass, after.themeNotice]).toEqual([true, "reduce", false, false]);
    after.setScreenReader(false);
    after.setMotion("system");
    after.setGlass(true);
  });

  it("partialize keeps zoom, screenReader, motion, glass and themeNotice", () => {
    useApp.setState({ zoom: 1.5, screenReader: true, motion: "full", glass: false, themeNotice: true });
    const saved = JSON.parse(localStorage.getItem(KEY)!).state;
    expect([saved.zoom, saved.screenReader, saved.motion, saved.glass, saved.themeNotice]).toEqual([1.5, true, "full", false, true]);
    useApp.setState({ zoom: 1, screenReader: false, motion: "system", glass: true, themeNotice: false });
  });

  it("setView ignores an unknown id", () => {
    useApp.setState({ view: "board" });
    useApp.getState().setView("nope" as never);
    expect(useApp.getState().view).toBe("board");
    useApp.getState().setView("files");
    expect(useApp.getState().view).toBe("files");
  });

  it("VIEW_IDS lists every registry view", () => {
    expect([...VIEW_IDS].sort()).toEqual(VIEWS.map((v) => v.id).sort());
    expect(new Set(VIEW_IDS).size).toBe(VIEW_IDS.length);
  });
});
