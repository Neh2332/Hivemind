import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useApp } from "@/store";
import "./OverflowTip.css";

const DELAY = 250;
const MAX_TEXT = 600;
const MAX_DEPTH = 6;

function isClipped(el: HTMLElement): boolean {
  const cs = getComputedStyle(el);
  const hidden = cs.overflowX === "hidden" || cs.overflowX === "clip";
  if (!hidden) return false;
  if (cs.textOverflow === "ellipsis") return el.scrollWidth > el.clientWidth + 1;
  const clamp = cs.getPropertyValue("-webkit-line-clamp");
  if (clamp && clamp !== "none") return el.scrollHeight > el.clientHeight + 1;
  return false;
}

export function findClipped(target: EventTarget | null): HTMLElement | null {
  let el: HTMLElement | null = target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null;
  for (let depth = 0; el && depth < MAX_DEPTH && el !== document.body; depth++, el = el.parentElement) {
    if (isClipped(el)) return el;
  }
  return null;
}

export function fullText(el: HTMLElement): string {
  const titled = el.closest("[title], [data-tip-title]");
  const title = titled?.getAttribute("title") ?? titled?.getAttribute("data-tip-title") ?? "";
  const text = (title || el.textContent || "").replace(/\s+/g, " ").trim();
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

export function OverflowTip() {
  const enabled = useApp((s) => s.overflowTips);
  const [text, setText] = useState("");
  const node = useRef<HTMLDivElement>(null);
  const pos = useRef({ x: 0, y: 0 });

  const place = () => {
    const n = node.current;
    if (!n) return;
    const { x, y } = pos.current;
    const w = n.offsetWidth;
    const h = n.offsetHeight;
    let left = x + 14;
    let top = y + 18;
    if (left + w > window.innerWidth - 8) left = Math.max(8, x - w - 10);
    if (top + h > window.innerHeight - 8) top = Math.max(8, y - h - 12);
    n.style.left = `${left}px`;
    n.style.top = `${top}px`;
  };

  useLayoutEffect(place, [text]);

  useEffect(() => {
    if (!enabled) return;
    let current: HTMLElement | null = null;
    let timer = 0;
    let held: { el: Element; title: string } | null = null;

    const release = () => {
      if (held) {
        held.el.setAttribute("title", held.title);
        held = null;
      }
    };
    const hide = () => {
      window.clearTimeout(timer);
      release();
      current = null;
      setText("");
    };
    const show = (el: HTMLElement) => {
      const value = fullText(el);
      if (!value) return;
      const titled = el.closest("[title]");
      if (titled) {
        held = { el: titled, title: titled.getAttribute("title") ?? "" };
        titled.removeAttribute("title");
      }
      setText(value);
    };
    const over = (e: PointerEvent) => {
      pos.current = { x: e.clientX, y: e.clientY };
      const el = findClipped(e.target);
      if (el === current) return;
      hide();
      if (!el) return;
      current = el;
      timer = window.setTimeout(() => show(el), DELAY);
    };
    const move = (e: PointerEvent) => {
      pos.current = { x: e.clientX, y: e.clientY };
      if (current) place();
    };
    const out = (e: MouseEvent) => {
      if (!e.relatedTarget) hide();
    };
    const keyHide = (e: KeyboardEvent) => e.key && hide();

    document.addEventListener("pointerover", over, true);
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("wheel", hide, true);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", keyHide, true);
    document.addEventListener("mouseout", out, true);
    window.addEventListener("blur", hide);
    return () => {
      hide();
      document.removeEventListener("pointerover", over, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("wheel", hide, true);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", keyHide, true);
      document.removeEventListener("mouseout", out, true);
      window.removeEventListener("blur", hide);
    };
  }, [enabled]);

  if (!enabled || !text) return null;
  return (
    <div ref={node} className="overflow-tip hv-glass-strong" role="tooltip">
      {text}
    </div>
  );
}
