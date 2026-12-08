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
      { themeId: "night", theme: "light", view: "git", panelMode: "bottom", terminalFontSize: 15, recent: ["a"], claudeView: "chat", drafts: { demo: "x" }, promptHistory: { demo: ["y"] } },
      1,
    );
    const s = useApp.getState();
    expect(s.contrast).toBe(false);
    expect(s.view).toBe("git");
    expect(s.panelMode).toBe("bottom");
    expect(s.terminalFontSize).toBe(15);
    expect(s.recent).toEqual(["a"]);
    for (const key of ["claudeView", "drafts", "promptHistory"]) expect(key in fields(), key).toBe(false);
  });

  it("has no remoteControl field and ignores an old saved value", async () => {
    expect("remoteControl" in (useApp.getInitialState() as unknown as Record<string, unknown>)).toBe(false);
    await load({ panelMode: "right", view: "files", remoteControl: true }, 5);
    expect("remoteControl" in fields()).toBe(false);
    expect(useApp.getState().view).toBe("files");
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}").version).toBe(5);
    useApp.getState().setPanelMode("bottom");
    expect("remoteControl" in (JSON.parse(localStorage.getItem(KEY) ?? "{}").state ?? {})).toBe(false);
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
    await load({ panelMode: "right", view: "board", drafts: { demo: "keep" }, contrast: true }, 99);
    const s = useApp.getState();
    expect(s.view).toBe("board");
    expect(s.panelMode).toBe("right");
    expect(fields().drafts).toEqual({ demo: "keep" });
    expect(s.contrast).toBe(true);
  });

  it("writes version 5 without the removed fields", () => {
    useApp.setState({ view: "files" });
    const saved = JSON.parse(localStorage.getItem(KEY)!);
    expect(saved.version).toBe(5);
    for (const key of ["claudeView", "drafts", "promptHistory", "glass"]) expect(key in saved.state, key).toBe(false);
  });

  it("version 3 to 4 turns the contrast theme into higher contrast and drops the theme fields", async () => {
    await load({ themeId: "contrast", theme: "dark", themeNotice: true, view: "board" }, 3);
    expect(useApp.getState().contrast).toBe(true);
    for (const key of ["themeId", "theme", "themeNotice"]) expect(key in fields(), key).toBe(false);
  });

  it("version 3 to 4 leaves higher contrast off for every other theme", async () => {
    for (const themeId of ["night", "dusk", "hivemind", "nord", undefined]) {
      await load({ themeId, view: "board" }, 3);
      expect(useApp.getState().contrast, String(themeId)).toBe(false);
    }
  });

  it("version 4 to 5 drops the glass field and keeps the rest", async () => {
    await load({ glass: false, contrast: true, view: "board" }, 4);
    expect("glass" in fields()).toBe(false);
    expect(useApp.getState().contrast).toBe(true);
    expect(useApp.getState().view).toBe("board");
  });

  it("an unknown saved view becomes home", async () => {
    await load({ view: "dev" }, 2);
    expect(useApp.getState().view).toBe("home");
  });

  it("version 0 to 5 runs every step", async () => {
    await load({ panelMode: "max", view: "board", themeId: "contrast", claudeView: "terminal" }, 0);
    const s = useApp.getState();
    expect(s.view).toBe("chat");
    expect(s.panelMode).toBe("hidden");
    expect("claudeView" in fields()).toBe(false);
    expect(s.contrast).toBe(true);
    expect("themeId" in fields()).toBe(false);
  });

  it("version 99 keeps every field", async () => {
    await load({ contrast: true, view: "later-view", zoom: 2.5, motion: "reduce", screenReader: true, extra: 1 }, 99);
    const s = fields();
    expect(s.contrast).toBe(true);
    expect(s.view).toBe("later-view");
    expect(s.zoom).toBe(2.5);
    expect(s.motion).toBe("reduce");
    expect(s.screenReader).toBe(true);
    expect(s.extra).toBe(1);
  });

  it("new fields default to zoom 1, screenReader false, motion system, contrast false", () => {
    const initial = useApp.getInitialState();
    expect(initial.zoom).toBe(1);
    expect(initial.screenReader).toBe(false);
    expect(initial.motion).toBe("system");
    expect("glass" in initial).toBe(false);
    expect(initial.contrast).toBe(false);
    expect("themeId" in initial).toBe(false);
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

  it("setters update screenReader, motion and contrast", () => {
    const s = useApp.getState();
    s.setScreenReader(true);
    s.setMotion("reduce");
    s.setContrast(true);
    const after = useApp.getState();
    expect([after.screenReader, after.motion, after.contrast]).toEqual([true, "reduce", true]);
    after.setScreenReader(false);
    after.setMotion("system");
    after.setContrast(false);
  });

  it("partialize keeps zoom, screenReader, motion and contrast", () => {
    useApp.setState({ zoom: 1.5, screenReader: true, motion: "full", contrast: true });
    const saved = JSON.parse(localStorage.getItem(KEY)!).state;
    expect([saved.zoom, saved.screenReader, saved.motion, saved.contrast]).toEqual([1.5, true, "full", true]);
    expect("glass" in saved).toBe(false);
    useApp.setState({ zoom: 1, screenReader: false, motion: "system", contrast: false });
  });

  it("sessionPanel defaults to open", () => {
    expect(useApp.getInitialState().sessionPanel).toBe(true);
  });

  it("toggleSessionPanel flips it", () => {
    useApp.getState().toggleSessionPanel();
    expect(useApp.getState().sessionPanel).toBe(false);
    useApp.getState().toggleSessionPanel();
    expect(useApp.getState().sessionPanel).toBe(true);
  });

  it("sessionPanel is persisted", () => {
    useApp.setState({ sessionPanel: false });
    expect(JSON.parse(localStorage.getItem(KEY)!).state.sessionPanel).toBe(false);
    useApp.setState({ sessionPanel: true });
  });

  it("setView ignores an unknown id", () => {
    useApp.setState({ view: "board" });
    useApp.getState().setView("nope" as never);
    expect(useApp.getState().view).toBe("board");
    useApp.getState().setView("files");
    expect(useApp.getState().view).toBe("files");
  });

  it("hideAgent stamps each slug and id once and keeps the newest 300", () => {
    useApp.setState({ hiddenAgents: {} });
    const hide = useApp.getState().hideAgent;
    hide("demo", "a1");
    const first = useApp.getState().hiddenAgents["demo:a1"];
    expect(first).toBeGreaterThan(0);
    hide("other", "a1");
    hide("demo", "a1");
    expect(Object.keys(useApp.getState().hiddenAgents)).toEqual(["other:a1", "demo:a1"]);
    for (let i = 0; i < 305; i++) hide("demo", `x${i}`);
    const keys = Object.keys(useApp.getState().hiddenAgents);
    expect(keys).toHaveLength(300);
    expect(keys.at(-1)).toBe("demo:x304");
    expect(keys).not.toContain("demo:a1");
  });

  it("VIEW_IDS lists every registry view", () => {
    expect([...VIEW_IDS].sort()).toEqual(VIEWS.map((v) => v.id).sort());
    expect(new Set(VIEW_IDS).size).toBe(VIEW_IDS.length);
  });
});
