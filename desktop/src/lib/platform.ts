export interface PlatformInfo {
  platform: string;
  windowsBuild: number | null;
}

let info: PlatformInfo = { platform: navigator.userAgent.includes("Windows") ? "win32" : "other", windowsBuild: null };

export function setPlatform(next: Partial<PlatformInfo>): void {
  info = { ...info, ...next };
}

export function platform(): PlatformInfo {
  return info;
}

export const TERM_FONT = '"Cascadia Code", "Cascadia Mono", "JetBrains Mono", Consolas, monospace';
export const TERM_LINE_HEIGHT = 1.15;

export function estimateTermSize(el: HTMLElement | null, fontSize: number): { rows: number; cols: number } {
  const fallback = { rows: 40, cols: 120 };
  if (!el || !el.clientWidth || !el.clientHeight) return fallback;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return fallback;
  ctx.font = `${fontSize}px ${TERM_FONT}`;
  const cellW = ctx.measureText("W".repeat(50)).width / 50 || fontSize * 0.6;
  const cellH = Math.ceil(fontSize * TERM_LINE_HEIGHT) || fontSize + 2;
  const style = getComputedStyle(el);
  const w = el.clientWidth - parseFloat(style.paddingLeft || "0") - parseFloat(style.paddingRight || "0") - 14;
  const h = el.clientHeight - parseFloat(style.paddingTop || "0") - parseFloat(style.paddingBottom || "0");
  return { cols: Math.max(20, Math.floor(w / cellW)), rows: Math.max(5, Math.floor(h / cellH)) };
}
