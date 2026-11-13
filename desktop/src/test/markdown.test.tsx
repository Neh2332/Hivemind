import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "@/components/Markdown";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Markdown", () => {
  const text = '<img src=x onerror="alert(1)"><script>alert(1)</script>[x](javascript:alert(1))';

  it("strips scripts and event handlers", () => {
    const { container } = render(<Markdown text={text} />);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
  });

  it("does not open a javascript link", () => {
    const spy = vi.spyOn(window, "open").mockReturnValue(null);
    const { container } = render(<Markdown text={text} />);
    const link = container.querySelector("a");
    if (link) fireEvent.click(link);
    expect(spy).not.toHaveBeenCalled();
  });
});
