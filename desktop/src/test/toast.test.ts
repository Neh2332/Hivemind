import { afterEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queries";
import { run, useToasts } from "@/lib/toast";

afterEach(() => {
  vi.restoreAllMocks();
  useToasts.setState({ toasts: [] });
});

describe("run", () => {
  it("invalidates only the keys it was given", async () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
    await run(async () => ({ ok: true }), { invalidate: [["notes", "demo"]], quiet: true });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ queryKey: ["notes", "demo"] });
  });

  it("invalidates the given keys and shows an error when the call fails", async () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
    const res = await run(
      async () => {
        throw new Error("boom");
      },
      { invalidate: [["notes", "demo"]] },
    );
    expect(res).toBeUndefined();
    expect(spy).toHaveBeenCalledWith({ queryKey: ["notes", "demo"] });
    expect(useToasts.getState().toasts.some((t) => t.kind === "error" && t.body === "boom")).toBe(true);
  });

  it("never invalidates everything", async () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
    await run(async () => ({ ok: true }), { quiet: true });
    expect(spy).not.toHaveBeenCalled();
  });
});
