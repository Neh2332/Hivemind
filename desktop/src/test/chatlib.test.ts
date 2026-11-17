import { describe, expect, it, vi } from "vitest";
import { emit, on } from "@/lib/bus";
import { buildCommands } from "@/lib/commands";
import { useApp } from "@/store";
import { type ChatItem, type ChatStreamState, chatReducer, initialChat, toUnifiedDiff } from "@/lib/chat";

const item = (id: string, kind: ChatItem["kind"], extra: Partial<ChatItem> = {}): ChatItem => ({ id, kind, ts: "2026-11-17T10:00:00Z", text: id, ...extra });

const reset = (items: ChatItem[], extra: Record<string, unknown> = {}) => chatReducer(initialChat, { t: "reset", items, ...extra });

describe("chatReducer", () => {
  it("starts waiting with nothing in it", () => {
    expect(initialChat.conn.state).toBe("waiting");
    expect(initialChat.items).toEqual([]);
  });

  it("stores the state message and defaults missing fields", () => {
    const s = chatReducer(initialChat, { t: "state", state: "live", session_id: "abc", busy: true });
    expect(s.conn).toEqual({ state: "live", session_id: "abc", busy: true, attention: null, reason: "" });
    const u = chatReducer(s, { t: "state", state: "unavailable", reason: "The transcript file is missing." });
    expect(u.conn).toEqual({ state: "unavailable", session_id: "", busy: false, attention: null, reason: "The transcript file is missing." });
  });

  it("replaces the list on reset and keeps more and before", () => {
    const s = reset([item("a", "user"), item("b", "assistant")], { more: true, before: 4096 });
    expect(s.items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(s.more).toBe(true);
    expect(s.before).toBe(4096);
    const again = chatReducer(s, { t: "reset", items: [item("c", "user")] });
    expect(again.items.map((i) => i.id)).toEqual(["c"]);
    expect(again.more).toBe(false);
    expect(again.before).toBe(0);
  });

  it("appends unknown ids and replaces known ones in place", () => {
    const s = reset([item("a", "assistant", { text: "old" }), item("t", "tool")]);
    const next = chatReducer(s, { t: "items", items: [item("a", "assistant", { text: "new" }), item("z", "assistant")] });
    expect(next.items.map((i) => i.id)).toEqual(["a", "t", "z"]);
    expect(next.items[0].text).toBe("new");
    expect(next.items[1]).toBe(s.items[1]);
  });

  it("handles a repeated id inside one message", () => {
    const next = chatReducer(initialChat, { t: "items", items: [item("a", "assistant", { text: "1" }), item("a", "assistant", { text: "2" })] });
    expect(next.items).toHaveLength(1);
    expect(next.items[0].text).toBe("2");
  });

  it("counts only newly added typed user items", () => {
    let s: ChatStreamState = reset([item("u0", "user", { origin: "typed" })]);
    expect(s.typedArrivals).toBe(0);
    s = chatReducer(s, { t: "items", items: [item("u1", "user", { origin: "typed" }), item("u2", "user", { origin: "other" }), item("a1", "assistant")] });
    expect(s.typedArrivals).toBe(1);
    s = chatReducer(s, { t: "items", items: [item("u1", "user", { origin: "typed", text: "changed" })] });
    expect(s.typedArrivals).toBe(1);
    s = chatReducer(s, { t: "reset", items: [item("u9", "user", { origin: "typed" })] });
    expect(s.typedArrivals).toBe(1);
  });

  it("records the trimmed typed texts of a reset and counts resets", () => {
    const s = reset([item("u1", "user", { origin: "typed", text: " hi \n" }), item("u2", "user", { origin: "other", text: "x" }), item("a", "assistant")]);
    expect(s.resets).toBe(1);
    expect(s.resetTyped).toEqual(["hi"]);
    const empty = chatReducer(s, { t: "reset", items: [] });
    expect(empty.resets).toBe(2);
    expect(empty.resetTyped).toEqual([]);
    expect(empty.items).toEqual([]);
  });

  it("prepends earlier items without duplicates", () => {
    const s = reset([item("c", "user"), item("d", "assistant")], { more: true, before: 900 });
    const next = chatReducer(s, { t: "earlier", items: [item("a", "user"), item("b", "assistant"), item("c", "user")], more: false, before: 0 });
    expect(next.items.map((i) => i.id)).toEqual(["a", "b", "c", "d"]);
    expect(next.more).toBe(false);
    expect(next.before).toBe(0);
    expect(next.typedArrivals).toBe(0);
  });
});

describe("toUnifiedDiff", () => {
  it("builds the headers, hunk lines and lines for DiffView", () => {
    const diff = toUnifiedDiff("src/a.py", [
      { old_start: 3, old_lines: 2, new_start: 3, new_lines: 3, lines: [" keep", "-gone", "+added", "+more"] },
      { old_start: 20, old_lines: 1, new_start: 21, new_lines: 1, lines: ["-x", "+y"] },
    ]);
    expect(diff.split("\n")).toEqual(["--- a/src/a.py", "+++ b/src/a.py", "@@ -3,2 +3,3 @@", " keep", "-gone", "+added", "+more", "@@ -20,1 +21,1 @@", "-x", "+y"]);
  });

  it("gives only the headers for no hunks", () => {
    expect(toUnifiedDiff("f.txt", [])).toBe("--- a/f.txt\n+++ b/f.txt");
  });
});

describe("view commands", () => {
  it("lists Show Claude chat and Show Claude terminal for a workspace", () => {
    useApp.setState({ slug: "demo", claudeView: "chat" });
    const titles = buildCommands().map((c) => c.title);
    expect(titles).toContain("Show Claude chat");
    expect(titles).toContain("Show Claude terminal");
  });

  it("sets the stored view and emits terminal:view", () => {
    useApp.setState({ slug: "demo", claudeView: "chat" });
    const seen = vi.fn();
    const off = on("terminal:view", seen);
    void buildCommands().find((c) => c.title === "Show Claude terminal")!.run();
    expect(useApp.getState().claudeView).toBe("terminal");
    expect(seen).toHaveBeenCalledWith({ view: "terminal" });
    void buildCommands().find((c) => c.title === "Show Claude chat")!.run();
    expect(useApp.getState().claudeView).toBe("chat");
    expect(seen).toHaveBeenLastCalledWith({ view: "chat" });
    off();
    emit("terminal:view", { view: "chat" });
  });
});
