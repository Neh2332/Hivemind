import { describe, expect, it } from "vitest";
import { AGENT_STATUS_TONE, STATUS_LABEL, STATUS_TONE } from "@/lib/format";
import { STATUS_SYMBOL, statusLook } from "@/lib/status";

describe("status symbols", () => {
  it("covers every task status and agent status", () => {
    for (const key of [...Object.keys(STATUS_TONE), ...Object.keys(AGENT_STATUS_TONE)]) {
      expect(STATUS_SYMBOL[key], key).toBeTruthy();
    }
  });

  it("covers the kinds ok, warn, fail, info and idle", () => {
    for (const key of ["ok", "warn", "fail", "info", "idle"]) expect(STATUS_SYMBOL[key], key).toBeTruthy();
  });

  it("uses the design package symbols", () => {
    expect(STATUS_SYMBOL.working).toBe("●");
    expect(STATUS_SYMBOL.idle).toBe("○");
    expect(STATUS_SYMBOL.done).toBe("✓");
    expect(STATUS_SYMBOL.stopped).toBe("✕");
    expect(STATUS_SYMBOL["needs you"]).toBe("!");
    expect(STATUS_SYMBOL.in_review).toBe("◆");
    expect(STATUS_SYMBOL.paused).toBe("⏸");
    expect(STATUS_SYMBOL.planning).toBe("↻");
  });
});

describe("statusLook", () => {
  it("uses the task label as the word", () => {
    for (const [key, label] of Object.entries(STATUS_LABEL)) expect(statusLook(key, "task").word).toBe(label);
  });

  it("capitalises agent statuses", () => {
    expect(statusLook("needs you", "agent")).toEqual({ symbol: "!", word: "Needs you", tone: "waiting" });
    expect(statusLook("paused", "agent")).toEqual({ symbol: "⏸", word: "Paused", tone: "paused" });
  });

  it("never returns an empty symbol or word, even for an unknown status", () => {
    const look = statusLook("something_new");
    expect(look.symbol).toBeTruthy();
    expect(look.word).toBe("Something new");
  });

  it("limits the lookup to the given kind", () => {
    expect(statusLook("done", "task").symbol).toBe("✓");
    expect(statusLook("planning", "agent").symbol).toBe("○");
  });
});
