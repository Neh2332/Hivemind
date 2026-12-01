import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { type IBufferLine, type ITheme, Terminal } from "@xterm/xterm";
import { forwardRef, useEffect, useId, useImperativeHandle, useRef } from "react";
import { api } from "@/lib/api";
import { useFilesNav } from "@/lib/filesNav";
import { openExternal } from "@/lib/open";
import { platform, TERM_FONT, TERM_LINE_HEIGHT } from "@/lib/platform";
import { findShortcut } from "@/lib/shortcuts";
import { useApp } from "@/store";
import { findFileLinks } from "./fileLinks";

export interface XTermHandle {
  focus: () => void;
  clear: () => void;
}

interface Props {
  sessionId: string;
  visible: boolean;
  fontSize: number;
  onExit?: (code: number | null, error?: string) => void;
  onAlive?: () => void;
}

export const TERMINAL_HINT = "Press F6 to move to the next pane. Press Ctrl+K for commands.";

function contrastRatio(): number {
  return document.documentElement.dataset.contrast === "more" ? 7 : 4.5;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

const ANSI_KEYS = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

function themeFromCss(): ITheme {
  const bg = cssVar("--term-bg");
  const theme: ITheme = {
    background: bg,
    foreground: cssVar("--term-fg"),
    cursor: cssVar("--term-cursor"),
    cursorAccent: cssVar("--term-cursor-text"),
    selectionBackground: cssVar("--term-selection"),
    selectionForeground: cssVar("--term-selection-fg"),
  };
  ANSI_KEYS.forEach((key, i) => {
    theme[key] = cssVar(`--ansi-${i}`);
  });
  for (const key of Object.keys(theme) as (keyof ITheme)[]) if (!theme[key]) delete theme[key];
  return theme;
}

function cellColumns(line: IBufferLine, length: number): number[] {
  const cols: number[] = [];
  for (let x = 0; x < line.length && cols.length < length; x++) {
    const cell = line.getCell(x);
    if (!cell || cell.getWidth() === 0) continue;
    for (let i = cell.getChars().length || 1; i > 0; i--) cols.push(x);
  }
  return cols;
}

export const XTermView = forwardRef<XTermHandle, Props>(function XTermView({ sessionId, visible, fontSize, onExit, onAlive }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const sock = useRef<WebSocket | null>(null);
  const hintId = useId();
  const screenReader = useApp((s) => s.screenReader);
  const zoom = useApp((s) => s.zoom);
  const callbacks = useRef({ onExit, onAlive });
  callbacks.current = { onExit, onAlive };

  useImperativeHandle(ref, () => ({
    focus: () => term.current?.focus(),
    clear: () => term.current?.clear(),
  }));

  useEffect(() => {
    const plat = platform();
    const t = new Terminal({
      fontFamily: cssVar("--font-mono") || TERM_FONT,
      fontSize,
      lineHeight: TERM_LINE_HEIGHT,
      ...(plat.platform === "win32" ? { windowsPty: { backend: "conpty" as const, buildNumber: plat.windowsBuild ?? 19045 } } : {}),
      cursorBlink: true,
      cursorStyle: "bar",
      scrollback: 10000,
      allowProposedApi: true,
      theme: themeFromCss(),
      screenReaderMode: useApp.getState().screenReader,
      minimumContrastRatio: contrastRatio(),
      macOptionIsMeta: true,
      rightClickSelectsWord: false,
      smoothScrollDuration: 0,
    });
    const f = new FitAddon();
    const u = new Unicode11Addon();
    t.loadAddon(f);
    t.loadAddon(u);
    t.unicode.activeVersion = "11";
    t.loadAddon(new WebLinksAddon((_e, uri) => void openExternal(uri)));
    t.registerLinkProvider({
      provideLinks(y, callback) {
        const line = t.buffer.active.getLine(y - 1);
        const text = line?.translateToString(true) ?? "";
        const cols = line ? cellColumns(line, text.length) : [];
        const links = findFileLinks(text).map((l) => ({
          range: { start: { x: cols[l.start] + 1, y }, end: { x: cols[l.start + l.length - 1] + 1, y } },
          text: text.slice(l.start, l.start + l.length),
          activate: () => useFilesNav.getState().open(l.path, l.line),
        }));
        callback(links.length ? links : undefined);
      },
    });
    t.open(host.current!);
    t.textarea?.setAttribute("aria-describedby", hintId);
    try {
      const gl = new WebglAddon();
      gl.onContextLoss(() => gl.dispose());
      t.loadAddon(gl);
    } catch {}
    term.current = t;
    fit.current = f;

    const sendInput = (d: string) => {
      if (sock.current?.readyState === WebSocket.OPEN) sock.current.send(JSON.stringify({ t: "i", d }));
    };

    t.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      if (e.key === "Enter" && e.shiftKey && !e.isComposing && !e.ctrlKey && !e.altKey && !e.metaKey) {
        sendInput("\n");
        e.preventDefault();
        return false;
      }
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === "c" && (e.shiftKey || t.hasSelection())) {
        const text = t.getSelection();
        if (text) void navigator.clipboard.writeText(text);
        t.clearSelection();
        e.preventDefault();
        return false;
      }
      if (ctrl && e.key.toLowerCase() === "v") return false;
      if (findShortcut(e)) return false;
      return true;
    });

    t.attachCustomWheelEventHandler(() => t.buffer.active.type !== "alternate");

    host.current!.addEventListener("contextmenu", async (e) => {
      e.preventDefault();
      if (t.hasSelection()) {
        await navigator.clipboard.writeText(t.getSelection());
        t.clearSelection();
      } else {
        const text = await navigator.clipboard.readText().catch(() => "");
        if (text) t.paste(text);
      }
    });

    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let sized = false;
    let dropped = false;
    let reconnectNow = false;
    let sent = "";
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;

    const measurable = () => !!host.current && host.current.offsetWidth > 0 && host.current.offsetHeight > 0;
    const sendSize = (rows: number, cols: number, force = false) => {
      const key = `${rows}x${cols}`;
      if (!force && key === sent) return;
      if (sock.current?.readyState !== WebSocket.OPEN) return;
      sent = key;
      sock.current.send(JSON.stringify({ t: "r", rows, cols }));
    };
    const repaint = () => {
      const { rows, cols } = t;
      sendSize(rows, Math.max(20, cols - 1), true);
      setTimeout(() => sendSize(rows, cols, true), 80);
    };
    const fitNow = () => {
      if (!measurable()) return false;
      f.fit();
      if (!sized) {
        sized = true;
        const w = sock.current;
        if (dropped && w && (w.readyState === WebSocket.OPEN || w.readyState === WebSocket.CONNECTING)) {
          dropped = false;
          reconnectNow = true;
          w.close();
        }
      }
      return true;
    };
    const write = (d: string) => {
      if (sized) t.write(d);
      else dropped = true;
    };

    const connect = () => {
      const w = new WebSocket(api().wsUrl(`/api/terminals/${sessionId}/io`));
      sock.current = w;
      w.onopen = () => {
        sent = "";
        if (fitNow()) sendSize(t.rows, t.cols, true);
      };
      w.onmessage = (ev) => {
        if (w !== sock.current) return;
        const msg = JSON.parse(ev.data);
        if (msg.t === "o") write(msg.d);
        else if (msg.t === "replay") {
          t.reset();
          if (msg.d) write(msg.d);
          if (msg.info?.alive) {
            callbacks.current.onAlive?.();
            if (msg.d && sized) repaint();
          }
        } else if (msg.t === "x") callbacks.current.onExit?.(msg.code ?? null, msg.error);
      };
      w.onclose = (ev) => {
        if (closed || ev.code === 4404) return;
        retry = setTimeout(connect, reconnectNow ? 0 : 1000);
        reconnectNow = false;
      };
    };
    connect();

    const data = t.onData(sendInput);
    const resize = t.onResize(({ rows, cols }) => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => sendSize(rows, cols), 90);
    });

    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const first = !sized;
        if (fitNow() && first) {
          sendSize(t.rows, t.cols, true);
          repaint();
        }
      });
    });
    ro.observe(host.current!);
    void document.fonts?.ready.then(() => {
      if (!closed && sized) {
        const family = cssVar("--font-mono") || TERM_FONT;
        t.options.fontFamily = "monospace";
        t.options.fontFamily = family;
        f.fit();
        sendSize(t.rows, t.cols);
      }
    });

    const mo = new MutationObserver(() => {
      t.options.theme = themeFromCss();
      t.options.minimumContrastRatio = contrastRatio();
      const family = cssVar("--font-mono") || TERM_FONT;
      if (family !== t.options.fontFamily) {
        t.options.fontFamily = family;
        if (fitNow()) sendSize(t.rows, t.cols);
      }
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-contrast", "style"] });

    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      if (resizeTimer) clearTimeout(resizeTimer);
      ro.disconnect();
      mo.disconnect();
      data.dispose();
      resize.dispose();
      sock.current?.close();
      t.dispose();
    };
  }, [sessionId]);

  useEffect(() => {
    if (term.current) {
      term.current.options.fontSize = fontSize;
      fit.current?.fit();
    }
  }, [fontSize]);

  useEffect(() => {
    if (term.current) term.current.options.screenReaderMode = screenReader;
  }, [screenReader]);

  const zoomed = useRef(zoom);
  useEffect(() => {
    if (zoomed.current === zoom) return;
    zoomed.current = zoom;
    requestAnimationFrame(() => {
      if (host.current && host.current.offsetWidth > 0) fit.current?.fit();
    });
  }, [zoom]);

  useEffect(() => {
    if (visible) {
      requestAnimationFrame(() => {
        if (host.current && host.current.offsetWidth > 0) fit.current?.fit();
        term.current?.focus();
      });
    }
  }, [visible]);

  return (
    <>
      <div ref={host} className="xterm-host" data-scroll-2d="" aria-describedby={hintId} style={{ display: visible ? "block" : "none" }} />
      <span id={hintId} className="sr-only">
        {TERMINAL_HINT}
      </span>
    </>
  );
});
