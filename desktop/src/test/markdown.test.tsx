import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Markdown } from "@/components/Markdown";
import { axeViolations } from "./a11y";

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

  it("links are underlined and named", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "components", "Markdown.css"), "utf8");
    expect(css).toMatch(/\.markdown a\s*\{[^}]*text-decoration:\s*underline/);
    const { container } = render(<Markdown text={"[the docs](https://example.com/docs) and [](https://example.com/bare)"} />);
    const links = Array.from(container.querySelectorAll("a"));
    expect(links.map((a) => a.textContent)).toEqual(["the docs", ""]);
    expect(links[0].hasAttribute("aria-label")).toBe(false);
    expect(links[1].getAttribute("aria-label")).toBe("https://example.com/bare");
  });

  it("markdown headings never render an h1", () => {
    const { container } = render(<Markdown text={"# Title\n\n## Part\n\n###### Deep\n\n<h1 id=\"x\">Raw</h1>"} />);
    expect(container.querySelector("h1")).toBeNull();
    expect(Array.from(container.querySelectorAll("h2, h3, h4, h5, h6")).map((h) => [h.tagName, h.textContent])).toEqual([
      ["H2", "Title"],
      ["H3", "Part"],
      ["H6", "Deep"],
      ["H2", "Raw"],
    ]);
  });

  it("every shifted heading level has a style and the dead h1 rule is gone", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "..");
    const css = readFileSync(join(src, "components", "Markdown.css"), "utf8");
    for (const h of ["h4", "h5", "h6"]) expect(css, h).toMatch(new RegExp(`div\\.markdown ${h}[\\s,{]`));
    const base = readFileSync(join(src, "styles", "base.css"), "utf8");
    expect(base).not.toMatch(/\.markdown h1\s*\{/);
  });

  it("markdown has no axe violations", async () => {
    const { container } = render(<Markdown text={"# Plan\n\nSee [the docs](https://example.com) and [](https://example.com/bare).\n\n```python\nx = 1\n```"} />);
    expect(await axeViolations(container)).toEqual([]);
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
