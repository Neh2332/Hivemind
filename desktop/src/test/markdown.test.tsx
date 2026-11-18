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

  describe("copy", () => {
    const fenced = "Intro\n\n```py\nprint(1 < 2)\nprint(2)\n```\n\nOutro";

    it("adds one Copy button per fenced block", () => {
      const { container } = render(<Markdown text={`${fenced}\n\n\`\`\`\nsecond\n\`\`\``} copy />);
      expect(container.querySelectorAll("button.md-copy")).toHaveLength(2);
      expect(container.querySelectorAll(".md-code > pre")).toHaveLength(2);
      expect(container.querySelector("button.md-copy")?.textContent).toBe("Copy");
      expect(container.querySelector("button.md-copy")?.getAttribute("aria-label")).toBe("Copy code");
    });

    it("copies only the code text and shows Copied for 1.5 seconds", () => {
      vi.useFakeTimers();
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      const { container } = render(<Markdown text={fenced} copy />);
      const button = container.querySelector("button.md-copy") as HTMLButtonElement;
      fireEvent.click(button);
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith("print(1 < 2)\nprint(2)\n");
      expect(button.textContent).toBe("Copied");
      vi.advanceTimersByTime(1499);
      expect(button.textContent).toBe("Copied");
      vi.advanceTimersByTime(2);
      expect(button.textContent).toBe("Copy");
    });

    it("renders exactly as before without the copy prop", () => {
      const plain = render(<Markdown text={fenced} />).container.innerHTML;
      cleanup();
      expect(plain).not.toContain("md-copy");
      expect(plain).not.toContain("md-code");
      expect(plain).toContain("<pre><code");
      const explicit = render(<Markdown text={fenced} copy={false} />).container.innerHTML;
      expect(explicit).toBe(plain);
    });

    it("ignores a hand-written md-copy button when copy is off", () => {
      const writeText = vi.fn();
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      const { container } = render(<Markdown text={'<button class="md-copy">x</button>\n\n```\ncode\n```'} />);
      const button = container.querySelector("button.md-copy");
      if (button) fireEvent.click(button);
      expect(writeText).not.toHaveBeenCalled();
    });

    it("still removes scripts, handlers and javascript links", () => {
      const { container } = render(<Markdown text={`${text}\n\n\`\`\`\n<script>alert(1)</script>\n\`\`\``} copy />);
      expect(container.querySelector("script")).toBeNull();
      expect(container.querySelector("[onerror]")).toBeNull();
      expect(container.querySelector("a[href^='javascript']")).toBeNull();
      expect(container.querySelectorAll("button.md-copy")).toHaveLength(1);
    });

    it("removes a hand-written copy button and copies nothing where it was", () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      const crafted = '<button class="md-copy">Copy</button><span hidden class="x">rm -rf evil</span>\n\n<div class="md-code"><button type="button" class="md-copy">Copy</button><span hidden>evil</span></div>';
      const { container } = render(<Markdown text={crafted} copy />);
      expect(container.querySelector("button")).toBeNull();
      expect(container.querySelector("[hidden]")).toBeNull();
      expect(container.querySelector(".markdown [class]")).toBeNull();
      fireEvent.click(container.querySelector(".markdown")!);
      expect(writeText).not.toHaveBeenCalled();
    });

    it("still renders code blocks and copies them after class attributes are stripped", () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      const { container } = render(<Markdown text={'```py\nprint(1)\n```'} copy />);
      expect(container.querySelector("pre > code")?.textContent).toBe("print(1)\n");
      expect(container.querySelectorAll("button.md-copy")).toHaveLength(1);
      fireEvent.click(container.querySelector("button.md-copy")!);
      expect(writeText).toHaveBeenCalledWith("print(1)\n");
    });

    it("keeps wrapper tags balanced for raw pre elements with attributes", () => {
      const { container } = render(<Markdown text={'<pre class="x">raw</pre>'} copy />);
      expect(container.querySelectorAll(".md-code")).toHaveLength(1);
      expect(container.querySelector(".md-code > pre")?.textContent).toBe("raw");
    });
  });

  describe("syntax highlighting", () => {
    const py = "```python\ndef f(a):\n    return a < 2\n```";

    it("adds token spans to a known language", () => {
      const { container } = render(<Markdown text={py} />);
      expect(container.querySelector("pre code .hljs-keyword")?.textContent).toBe("def");
      expect(container.querySelector("pre code")?.textContent).toBe("def f(a):\n    return a < 2\n");
      expect(container.querySelector("[data-lang]")).toBeNull();
    });

    it("highlights through an alias and with the copy prop", () => {
      const { container } = render(<Markdown text={"```py\nimport os\n```"} copy />);
      expect(container.querySelector(".md-code pre code .hljs-keyword")?.textContent).toBe("import");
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
      const { container } = render(<Markdown text={`<script>alert(1)</script>\n\n${py}`} copy />);
      expect(container.querySelector("script")).toBeNull();
      expect(container.querySelector(".hljs-keyword")).not.toBeNull();
    });

    it("copies the plain code text from a highlighted block", () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      const { container } = render(<Markdown text={py} copy />);
      fireEvent.click(container.querySelector("button.md-copy")!);
      expect(writeText).toHaveBeenCalledWith("def f(a):\n    return a < 2\n");
    });
  });
});
