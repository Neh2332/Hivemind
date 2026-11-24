import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toasts } from "@/components/Toasts";
import { ApiError } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { NETWORK_ERROR, run, toast, useToasts } from "@/lib/toast";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  useToasts.setState({ toasts: [] });
});

const showToasts = () => render(createElement(Toasts));

describe("toast regions", () => {
  it("errors go to the assertive region", () => {
    showToasts();
    act(() => {
      toast("error", "Couldn't save");
      toast("success", "Saved");
    });
    const assertive = document.querySelector('[aria-live="assertive"]') as HTMLElement;
    const polite = document.querySelector('[aria-live="polite"]') as HTMLElement;
    expect(assertive.getAttribute("role")).toBe("alert");
    expect(polite.getAttribute("role")).toBe("status");
    expect(assertive.textContent).toContain("Couldn't save");
    expect(assertive.textContent).not.toContain("Saved");
    expect(polite.textContent).toContain("Saved");
  });

  it("each toast says its kind in words", () => {
    showToasts();
    act(() => {
      toast("error", "A");
      toast("success", "B");
      toast("info", "C");
      toast("warning", "D");
    });
    const words = [...document.querySelectorAll(".toast .sr-only")].map((el) => el.textContent);
    expect(words.sort()).toEqual(["Error:", "Info:", "Success:", "Warning:"]);
    expect(screen.getAllByRole("button", { name: "Dismiss notification" })).toHaveLength(4);
  });

  it("a toast pauses while hovered or focused", () => {
    vi.useFakeTimers();
    showToasts();
    act(() => {
      toast("success", "Saved");
    });
    const item = document.querySelector(".toast") as HTMLElement;
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    fireEvent.mouseEnter(item);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByText("Saved")).toBeTruthy();
    fireEvent.focusIn(screen.getByRole("button", { name: "Dismiss notification" }));
    fireEvent.mouseLeave(item);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByText("Saved")).toBeTruthy();
    fireEvent.focusOut(screen.getByRole("button", { name: "Dismiss notification" }));
    act(() => {
      vi.advanceTimersByTime(2900);
    });
    expect(screen.getByText("Saved")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByText("Saved")).toBeNull();
  });

  it("info and success toasts last 6 seconds", () => {
    vi.useFakeTimers();
    act(() => {
      toast("info", "Hello", undefined, 2500);
    });
    act(() => {
      vi.advanceTimersByTime(5900);
    });
    expect(useToasts.getState().toasts).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(useToasts.getState().toasts).toHaveLength(0);
  });

  it("errors and toasts with actions stay until dismissed", () => {
    vi.useFakeTimers();
    showToasts();
    act(() => {
      toast("error", "Broke");
      toast("info", "Saved", undefined, undefined, { label: "Undo", run: () => {} });
    });
    act(() => {
      vi.advanceTimersByTime(600_000);
    });
    expect(useToasts.getState().toasts).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "Dismiss notification" })[0]);
    expect(useToasts.getState().toasts).toHaveLength(1);
  });

  it("a full stack drops the oldest timed toast before a sticky error", () => {
    act(() => {
      toast("error", "E1");
      toast("info", "I1");
      toast("error", "E2");
      toast("info", "I2");
      toast("error", "E3");
      toast("error", "E4");
    });
    expect(useToasts.getState().toasts.map((t) => t.title)).toEqual(["E1", "E2", "I2", "E3", "E4"]);
  });
});

describe("run errors", () => {
  it("run uses the failed title and the server reason", async () => {
    await run(
      async () => {
        throw new ApiError(409, "The note changed on disk.");
      },
      { failed: "Couldn't save the note" },
    );
    const [t] = useToasts.getState().toasts;
    expect(t.kind).toBe("error");
    expect(t.title).toBe("Couldn't save the note");
    expect(t.body).toBe("The note changed on disk.");
  });

  it("a network error says the server isn't answering", async () => {
    await run(async () => {
      throw new ApiError(0, "Can't reach Hivemind's local server.");
    });
    await run(async () => {
      throw new TypeError("Failed to fetch");
    });
    const bodies = useToasts.getState().toasts.map((t) => t.body);
    expect(NETWORK_ERROR).toBe("Hivemind's server isn't answering. It restarts on its own; try again in a few seconds.");
    expect(bodies).toEqual([NETWORK_ERROR, NETWORK_ERROR]);
  });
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
