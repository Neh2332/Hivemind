import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openExternal } from "@/lib/open";

let spy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  spy = vi.spyOn(window, "open").mockReturnValue(null);
});

afterEach(() => vi.restoreAllMocks());

describe("openExternal", () => {
  it("refuses anything that is not http or https", async () => {
    await openExternal("javascript:alert(1)");
    await openExternal("file:///c:/x");
    await openExternal("not a url");
    expect(spy).not.toHaveBeenCalled();
  });

  it("opens an https link in a new window without an opener", async () => {
    await openExternal("https://github.com/a");
    expect(spy).toHaveBeenCalledWith("https://github.com/a", "_blank", "noopener");
  });
});
