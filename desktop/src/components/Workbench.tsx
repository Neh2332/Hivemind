import { useEffect, useRef, useState } from "react";
import { useAppearance } from "@/lib/appearance";
import { useDialogs } from "@/lib/dialogs";
import { applyTheme, dataThemeFor } from "@/lib/themes/catalog";
import { installCloseGuard } from "@/lib/leaveGuard";
import { useGlobalShortcuts } from "@/lib/shortcuts";
import { stream } from "@/lib/stream";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { ToolsDrawer } from "@/views/ToolsDrawer";
import { sectionOf } from "@/views/registry";
import { ViewHost } from "@/views/ViewHost";
import { ApprovalWatcher } from "./ApprovalWatcher";
import { FinishWatcher } from "./FinishWatcher";
import { LimitWatcher } from "./LimitWatcher";
import { CommandPalette } from "./CommandPalette";
import { Dialogs } from "./Dialogs";
import { OverflowTip } from "./OverflowTip";
import { Toasts } from "./Toasts";
import { Backdrop } from "./shell/Backdrop";
import { CaptionStrip } from "./shell/CaptionStrip";
import { MiniComposer, useMiniVisible } from "./shell/MiniComposer";
import { Rail } from "./shell/Rail";
import { Sidebar } from "./shell/Sidebar";
import "./Shell.css";
import "./shell/shell.css";

export function useTheme() {
  useAppearance();
  const theme = useApp((s) => s.theme);
  const themeId = useApp((s) => s.themeId);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved = theme === "system" ? (media.matches ? "dark" : "light") : theme;
      document.documentElement.dataset.theme = dataThemeFor(themeId, resolved);
      applyTheme(themeId, resolved === "dark");
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme, themeId]);

  const uiFont = useApp((s) => s.uiFont);
  const codeFont = useApp((s) => s.codeFont);
  useEffect(() => {
    const style = document.documentElement.style;
    for (const [name, value] of [["--font-ui", uiFont], ["--font-mono", codeFont]] as const) {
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

function Splitter({ vertical, container }: { vertical: boolean; container: React.RefObject<HTMLDivElement | null> }) {
  const setPanelSize = useApp((s) => s.setPanelSize);
  const [dragging, setDragging] = useState(false);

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
      onDoubleClick={() => setPanelSize(0.42)}
      role="separator"
      aria-orientation={vertical ? "vertical" : "horizontal"}
      title="Drag to resize, double-click to reset"
    />
  );
}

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
  const { view, panelMode, panelSize, slug, toolsOpen, setToolsOpen } = useApp(useShallow((s) => ({ view: s.view, panelMode: s.panelMode, panelSize: s.panelSize, slug: s.slug, toolsOpen: s.toolsOpen, setToolsOpen: s.setToolsOpen })));
  const named = useDialogs((s) => s.named);
  const mainRef = useRef<HTMLDivElement>(null);
  const chat = !!slug && view === "chat";
  const mini = useMiniVisible();
  const beside = !!slug && !chat && (panelMode === "right" || panelMode === "bottom");
  const vertical = panelMode !== "bottom";
  const panelStyle = beside ? (vertical ? { width: `${panelSize * 100}%` } : { height: `${panelSize * 100}%` }) : undefined;
  const panelClass = chat ? "panel is-chat" : beside ? "panel" : "panel is-parked";

  return (
    <div className="shell" data-dialog={named ?? undefined}>
      <Backdrop />
      <CaptionStrip />
      <div className="shell-body">
        <Rail />
        <Sidebar section={sectionOf(view)} />
        <div className={`main ${chat ? "is-chat" : ""} ${vertical ? "" : "bottom"} ${mini ? "has-mini" : ""}`} ref={mainRef}>
          <div className="main-view">
            <ViewHost />
            {toolsOpen && slug && <ToolsDrawer slug={slug} onClose={() => setToolsOpen(false)} />}
          </div>
          {beside && <Splitter vertical={vertical} container={mainRef} />}
          {slug && (
            <div className={panelClass} style={panelStyle}>
              <TerminalPanel key={slug} slug={slug} visible={chat || beside} />
            </div>
          )}
          <MiniComposer />
        </div>
      </div>
      <CommandPalette />
      <Dialogs />
      <ApprovalWatcher />
      <FinishWatcher />
      <LimitWatcher />
      <Toasts />
      <OverflowTip />
    </div>
  );
}
