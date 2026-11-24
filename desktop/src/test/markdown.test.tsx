import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "@/components/Markdown";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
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

  describe("syntax highlighting", () => {
    const py = "```python\ndef f(a):\n    return a < 2\n```";

    it("adds token spans to a known language", () => {
      const { container } = render(<Markdown text={py} />);
      expect(container.querySelector("pre code .hljs-keyword")?.textContent).toBe("def");
      expect(container.querySelector("pre code")?.textContent).toBe("def f(a):\n    return a < 2\n");
      expect(container.querySelector("[data-lang]")).toBeNull();
    });

    it("highlights through an alias", () => {
      const { container } = render(<Markdown text={"```py\nimport os\n```"} />);
      expect(container.querySelector("pre code .hljs-keyword")?.textContent).toBe("import");
    });

    it("leaves an unknown language and a block without a language untouched", () => {
      const { container } = render(<Markdown text={"```nosuchlang\ndef x\n```\n\n```\ndef y\n```"} />);
      expect(container.querySelector("[class*='hljs']")).toBeNull();
    });

    it("skips blocks over 50,000 characters", () => {
      const { container } = render(<Markdown text={"```python\n" + "def f(): pass\n".repeat(4000) + "```"} />);
      expect(container.querySelector("pre code")).not.toBeNull();
      expect(container.querySelector("[class*='hljs']")).toBeNull();
    });

    it("does not turn code text into elements", () => {
      const { container } = render(<Markdown text={'```html\n<img src=x onerror="alert(1)"><script>alert(1)</script>\n```'} />);
      expect(container.querySelector("script")).toBeNull();
      expect(container.querySelector("img")).toBeNull();
      expect(container.querySelector("[onerror]")).toBeNull();
      expect(container.querySelector("pre code")?.textContent).toContain("<script>alert(1)</script>");
    });

    it("still removes raw script tags written next to a highlighted block", () => {
      const { container } = render(<Markdown text={`<script>alert(1)</script>\n\n${py}`} />);
      expect(container.querySelector("script")).toBeNull();
      expect(container.querySelector(".hljs-keyword")).not.toBeNull();
    });
  });
});
