import { describe, expect, it } from "vitest";
import { pickDiffFile } from "@/views/ReviewView";

const files = [{ path: "a" }, { path: "b" }];

describe("pickDiffFile", () => {
  it("keeps the current file while it is still in the diff", () => {
    expect(pickDiffFile("b", files)).toBe("b");
  });

  it("falls back to the first file when the current one is gone", () => {
    expect(pickDiffFile("c", files)).toBe("a");
  });

  it("returns null when there are no files", () => {
    expect(pickDiffFile(null, [])).toBeNull();
    expect(pickDiffFile("a", undefined)).toBeNull();
  });
});
