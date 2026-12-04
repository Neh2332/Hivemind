import { useEffect, useRef, useState } from "react";
import { useAppearance } from "@/lib/appearance";
import { emit } from "@/lib/bus";
import { useDialogs } from "@/lib/dialogs";
import { claimMainFocus, focusHeading, useMainFocus } from "@/lib/focus";
import { useOverview } from "@/lib/queries";
import { applyDesign } from "@/lib/themes/catalog";
import { installCloseGuard } from "@/lib/leaveGuard";
import { useGlobalShortcuts } from "@/lib/shortcuts";
import { stream } from "@/lib/stream";
import { type ViewId, useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { ToolsDrawer } from "@/views/ToolsDrawer";
import { viewMeta } from "@/views/registry";
import { ViewHost } from "@/views/ViewHost";
import { ApprovalWatcher } from "./ApprovalWatcher";
import { FinishWatcher } from "./FinishWatcher";
import { LimitWatcher } from "./LimitWatcher";
import { CommandBar } from "@/ui/CommandBar";
import { Dialogs } from "./Dialogs";
import { OverflowTip } from "./OverflowTip";
import { Toasts } from "./Toasts";
import { CaptionStrip } from "./shell/CaptionStrip";
import { NavDrawer } from "./shell/NavDrawer";
import { MiniComposer, useMiniVisible } from "./shell/MiniComposer";
import { Sidebar } from "./shell/Sidebar";
import "./Shell.css";
import "./shell/shell.css";

export function useTheme() {
  useAppearance();
  const contrast = useApp((s) => s.contrast);
  useEffect(() => applyDesign(contrast), [contrast]);

  const uiFont = useApp((s) => s.uiFont);
  const codeFont = useApp((s) => s.codeFont);
  useEffect(() => {
    const style = document.documentElement.style;
    for (const [name, value] of [["--font-sans", uiFont], ["--font-mono", codeFont]] as const) {
      if (value.trim()) style.setProperty(name, value.trim());
      else style.removeProperty(name);
    }
  }, [uiFont, codeFont]);
}

function useWorkspaceSubscription() {
  const slug = useApp((s) => s.slug);
  useEffect(() => {
    if (!slug) return;
    const s = stream();
    s.subscribe(slug);
    return () => s.unsubscribe(slug);
  }, [slug]);
}

const PANEL_MIN = 0.2;
const PANEL_MAX = 0.8;
const PANEL_RESET = 0.42;
const KEY_STEP_PX = 16;

function Splitter({ vertical, container }: { vertical: boolean; container: React.RefObject<HTMLDivElement | null> }) {
  const { panelSize, setPanelSize } = useApp(useShallow((s) => ({ panelSize: s.panelSize, setPanelSize: s.setPanelSize })));
  const [dragging, setDragging] = useState(false);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const r = container.current?.getBoundingClientRect();
    const span = r ? (vertical ? r.width : r.height) : 0;
    const step = span ? KEY_STEP_PX / span : 0;
    const grow = vertical ? "ArrowLeft" : "ArrowUp";
    const shrink = vertical ? "ArrowRight" : "ArrowDown";
    let next: number | null = null;
    if (e.key === grow && step) next = panelSize + step;
    else if (e.key === shrink && step) next = panelSize - step;
    else if (e.key === "Home") next = PANEL_MIN;
    else if (e.key === "End") next = PANEL_MAX;
    else if (e.key === "Enter") next = PANEL_RESET;
    if (next === null) return;
    e.preventDefault();
    setPanelSize(next);
  };

  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onMove = (e: React.PointerEvent) => {
    if (!dragging || !container.current) return;
    const r = container.current.getBoundingClientRect();
    const frac = vertical ? (r.right - e.clientX) / r.width : (r.bottom - e.clientY) / r.height;
    setPanelSize(frac);
  };
  const onUp = (e: React.PointerEvent) => {
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    setDragging(false);
  };

  return (
    <div
      className={`splitter ${vertical ? "v" : "h"} ${dragging ? "dragging" : ""}`}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onDoubleClick={() => setPanelSize(PANEL_RESET)}
      onKeyDown={onKeyDown}
      tabIndex={0}
      role="separator"
      aria-label="Resize the Claude panel"
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(panelSize * 100)}
      aria-valuemin={PANEL_MIN * 100}
      aria-valuemax={PANEL_MAX * 100}
      title="Drag or use the arrow keys to resize. Enter or double-click resets."
    />
  );
}

function ChatHeading() {
  const ref = useRef<HTMLHeadingElement>(null);
  useMainFocus(ref);
  return (
    <h1 ref={ref} tabIndex={-1} className="sr-only">
      Claude
    </h1>
  );
}

function useDocumentTitle(view: ViewId, slug: string | null) {
  const { data: ov } = useOverview(slug);
  const meta = viewMeta(view);
  const name = ov?.workspace.name ?? slug;
  useEffect(() => {
    document.title = slug && meta.needsWorkspace ? `${meta.title} · ${name} · Hivemind` : `${meta.title} · Hivemind`;
  }, [meta, slug, name]);
}

const focusMain = (e: React.MouseEvent) => {
  e.preventDefault();
  document.getElementById("main")?.focus();
};

export function Workbench() {
  useTheme();
  useGlobalShortcuts();
  useWorkspaceSubscription();
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void installCloseGuard().then((u) => {
      if (gone) u();
      else off = u;
    });
    return () => {
      gone = true;
      off?.();
    };
  }, []);
  const { view, panelMode, panelSize, slug, toolsOpen, setToolsOpen, sessionPanel } = useApp(useShallow((s) => ({ view: s.view, panelMode: s.panelMode, panelSize: s.panelSize, slug: s.slug, toolsOpen: s.toolsOpen, setToolsOpen: s.setToolsOpen, sessionPanel: s.sessionPanel })));
  const named = useDialogs((s) => s.named);
  const mainRef = useRef<HTMLDivElement>(null);
  const chat = !!slug && view === "chat";
  const closed = chat && !sessionPanel;
  useEffect(() => {
    if (closed && document.getElementById("main")?.contains(document.activeElement)) document.querySelector<HTMLElement>(".chat-panel-toggle")?.focus();
  }, [closed]);
  const mini = useMiniVisible();
  const beside = !!slug && !chat && (panelMode === "right" || panelMode === "bottom");
  const vertical = panelMode !== "bottom";
  const panelStyle = beside ? (vertical ? { width: `${panelSize * 100}%` } : { height: `${panelSize * 100}%` }) : undefined;
  const panelClass = chat ? "panel is-chat" : beside ? "panel" : "panel is-parked";
  useDocumentTitle(view, slug);
  useEffect(() => {
    if (claimMainFocus()) focusHeading();
  }, [view]);
  const skipToClaude = (e: React.MouseEvent) => {
    e.preventDefault();
    if (chat || beside) document.getElementById("claude-terminal")?.focus();
    else emit("terminal:focus");
  };

  return (
    <div className="shell" data-dialog={named ?? undefined}>
      {!closed && (
        <a className="skip-link" href="#main" onClick={focusMain}>
          Skip to main content
        </a>
      )}
      {slug && (
        <a className="skip-link" href="#claude-terminal" onClick={skipToClaude}>
          Skip to Claude
        </a>
      )}
      <CaptionStrip />
      <div className="shell-body">
        <Sidebar />
        <div className={`main ${chat ? "is-chat" : ""} ${closed ? "is-panel-closed" : ""} ${vertical ? "" : "bottom"} ${mini ? "has-mini" : ""}`} ref={mainRef}>
          <main id="main" className="main-view" tabIndex={-1} inert={closed}>
            <ViewHost />
          </main>
          {beside && <Splitter vertical={vertical} container={mainRef} />}
          {slug && (
            <section id="claude-terminal" aria-label="Claude chat" tabIndex={-1} className={panelClass} style={panelStyle}>
              {chat && <ChatHeading />}
              <TerminalPanel key={slug} slug={slug} visible={chat || beside} />
            </section>
          )}
          <MiniComposer />
        </div>
        <NavDrawer />
        {toolsOpen && slug && <ToolsDrawer slug={slug} onClose={() => setToolsOpen(false)} />}
      </div>
      <CommandBar />
      <Dialogs />
      <ApprovalWatcher />
      <FinishWatcher />
      <LimitWatcher />
      <Toasts />
      <OverflowTip />
    </div>
  );
}
