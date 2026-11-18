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

function highlight(clean: string): string {
  if (!clean.includes("data-lang=")) return clean;
  const tpl = document.createElement("template");
  tpl.innerHTML = clean;
  tpl.content.querySelectorAll("pre > code[data-lang]").forEach((code) => {
    const language = code.getAttribute("data-lang") ?? "";
    code.removeAttribute("data-lang");
    const text = code.textContent ?? "";
    if (!hljs.getLanguage(language) || text.length > MAX_HIGHLIGHT) return;
    code.innerHTML = hljs.highlight(text, { language, ignoreIllegals: true }).value;
  });
  return tpl.innerHTML;
}

const COPY_BUTTON = '<div class="md-code"><button type="button" class="md-copy" aria-label="Copy code">Copy</button>';

export function Markdown({ text, className = "", copy = false }: { text: string; className?: string; copy?: boolean }) {
  const html = useMemo(() => {
    const raw = marked.parse(text ?? "", { async: false }) as string;
    const forbidTags = ["style", "form", "input", "iframe", ...(copy ? ["button"] : [])];
    const forbidAttr = ["style", ...(copy ? ["class", "hidden"] : [])];
    const clean = highlight(purify.sanitize(raw, { USE_PROFILES: { html: true }, FORBID_TAGS: forbidTags, FORBID_ATTR: forbidAttr }));
    if (!copy) return clean;
    return clean.replace(/<pre(\s[^>]*)?>/g, (open) => COPY_BUTTON + open).replace(/<\/pre>/g, "</pre></div>");
  }, [text, copy]);
  return (
    <div
      className={`markdown ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const target = e.target as HTMLElement;
        const button = copy ? target.closest<HTMLElement>(".md-copy") : null;
        if (button) {
          const code = button.nextElementSibling?.textContent ?? "";
          void navigator.clipboard?.writeText(code)?.catch(() => {});
          button.textContent = "Copied";
          setTimeout(() => {
            button.textContent = "Copy";
          }, 1500);
          return;
        }
        const a = target.closest("a");
        if (!a) return;
        e.preventDefault();
        const href = a.getAttribute("href") ?? "";
        void openExternal(href);
      }}
    />
  );
}
