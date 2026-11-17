import DOMPurify from "dompurify";
import { marked } from "marked";
import { useMemo } from "react";
import { openExternal } from "@/lib/open";

marked.setOptions({ gfm: true, breaks: true });

const COPY_BUTTON = '<div class="md-code"><button type="button" class="md-copy" aria-label="Copy code">Copy</button>';

export function Markdown({ text, className = "", copy = false }: { text: string; className?: string; copy?: boolean }) {
  const html = useMemo(() => {
    const raw = marked.parse(text ?? "", { async: false }) as string;
    const forbidTags = ["style", "form", "input", "iframe", ...(copy ? ["button"] : [])];
    const forbidAttr = ["style", ...(copy ? ["class", "hidden"] : [])];
    const clean = DOMPurify.sanitize(raw, { USE_PROFILES: { html: true }, FORBID_TAGS: forbidTags, FORBID_ATTR: forbidAttr });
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
