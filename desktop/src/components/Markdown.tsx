import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { marked } from "marked";
import { useMemo } from "react";
import { openExternal } from "@/lib/open";
import "./Markdown.css";

marked.setOptions({ gfm: true, breaks: true });

Object.entries({ bash, css, diff, go, ini, javascript, json, markdown, powershell, python, rust, sql, typescript, xml, yaml }).forEach(([name, lang]) =>
  hljs.registerLanguage(name, lang),
);

const MAX_HIGHLIGHT = 50_000;

const purify = DOMPurify(window);
purify.addHook("beforeSanitizeAttributes", (node) => {
  if (node.nodeName !== "CODE" || node.parentNode?.nodeName !== "PRE") return;
  const lang = /(?:^|\s)language-([\w+#-]+)/.exec(node.getAttribute("class") ?? "");
  if (lang) node.setAttribute("data-lang", lang[1]);
});

purify.addHook("afterSanitizeAttributes", (node) => {
  if (node.nodeName !== "A" || node.textContent?.trim() || node.querySelector("img[alt]:not([alt=''])")) return;
  const href = node.getAttribute("href");
  if (href) node.setAttribute("aria-label", href);
});

function shiftHeadings(root: DocumentFragment) {
  root.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach((h) => {
    const next = document.createElement(`h${Math.min(Number(h.tagName[1]) + 1, 6)}`);
    for (const a of Array.from(h.attributes)) next.setAttribute(a.name, a.value);
    next.append(...Array.from(h.childNodes));
    h.replaceWith(next);
  });
}

function highlight(clean: string): string {
  if (!clean.includes("data-lang=") && !/<h[1-6][\s>]/i.test(clean)) return clean;
  const tpl = document.createElement("template");
  tpl.innerHTML = clean;
  shiftHeadings(tpl.content);
  tpl.content.querySelectorAll("pre > code[data-lang]").forEach((code) => {
    const language = code.getAttribute("data-lang") ?? "";
    code.removeAttribute("data-lang");
    const text = code.textContent ?? "";
    if (!hljs.getLanguage(language) || text.length > MAX_HIGHLIGHT) return;
    code.innerHTML = hljs.highlight(text, { language, ignoreIllegals: true }).value;
  });
  return tpl.innerHTML;
}

export function Markdown({ text, className = "" }: { text: string; className?: string }) {
  const html = useMemo(() => {
    const raw = marked.parse(text ?? "", { async: false }) as string;
    const sanitized = purify.sanitize(raw, { USE_PROFILES: { html: true }, FORBID_TAGS: ["style", "form", "input", "iframe"], FORBID_ATTR: ["style"] });
    return highlight(sanitized);
  }, [text]);
  return (
    <div
      className={`markdown ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest("a");
        if (!a) return;
        e.preventDefault();
        const href = a.getAttribute("href") ?? "";
        void openExternal(href);
      }}
    />
  );
}
