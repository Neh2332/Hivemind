import { memo, useLayoutEffect, useRef } from "react";
import { Markdown } from "@/components/Markdown";
import { copyText } from "../copy";

const FENCED = /^ {0,3}(`{3,}|~{3,})/m;

export const MarkdownBlock = memo(function MarkdownBlock({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const fenced = FENCED.test(text);

  useLayoutEffect(() => {
    if (!fenced) return;
    const added: HTMLButtonElement[] = [];
    ref.current?.querySelectorAll("pre").forEach((pre) => {
      const code = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn ghost sm md-copy";
      button.textContent = "Copy";
      button.title = "Copy code";
      button.setAttribute("aria-label", "Copy code");
      button.addEventListener("click", () => void copyText(code));
      pre.insertBefore(button, pre.firstChild);
      added.push(button);
    });
    return () => added.forEach((b) => b.remove());
  }, [text, fenced]);

  return (
    <div ref={ref}>
      <Markdown text={text} />
    </div>
  );
});
