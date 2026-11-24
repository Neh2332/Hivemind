import { useEffect } from "react";
import { emit } from "@/lib/bus";
import { useDialogs } from "@/lib/dialogs";
import { goToView } from "@/lib/focus";
import { cyclePane } from "@/lib/panes";
import { useApp } from "@/store";
import { VIEWS } from "@/views/registry";

export interface Shortcut {
  keys: string;
  label: string;
  match: (e: KeyboardEvent) => boolean;
  run: () => void;
  notInTerminal?: true;
}

const ctrl = (e: KeyboardEvent) => e.ctrlKey || e.metaKey;

export function shortcuts(): Shortcut[] {
  const app = useApp.getState();
  const dialogs = useDialogs.getState();
  const list: Shortcut[] = [
    { keys: "Ctrl+K", label: "Command palette", match: (e) => ctrl(e) && !e.shiftKey && e.key.toLowerCase() === "k", run: () => app.setPalette("commands") },
    { keys: "Ctrl+Shift+P", label: "Command palette", match: (e) => ctrl(e) && e.shiftKey && e.key.toLowerCase() === "p", run: () => app.setPalette("commands") },
    { keys: "Ctrl+O", label: "Switch workspace", match: (e) => ctrl(e) && !e.shiftKey && e.key.toLowerCase() === "o", run: () => app.setPalette("workspaces") },
    { keys: "Ctrl+P", label: "Go to task", match: (e) => ctrl(e) && !e.shiftKey && e.key.toLowerCase() === "p", run: () => app.slug && app.setPalette("tasks") },
    { keys: "Ctrl+Shift+N", label: "New task", match: (e) => ctrl(e) && e.shiftKey && e.key.toLowerCase() === "n", run: () => app.slug && dialogs.openNamed("new-task") },
    { keys: "Ctrl+J", label: "Show or hide the Claude panel", match: (e) => ctrl(e) && !e.shiftKey && e.key.toLowerCase() === "j", run: () => app.setPanelMode(app.panelMode === "hidden" ? "right" : "hidden") },
    { keys: "Ctrl+Shift+M", label: "Open the Claude section", match: (e) => ctrl(e) && e.shiftKey && e.key.toLowerCase() === "m", run: () => app.slug && app.setPanelMode("max") },
    { keys: "Ctrl+`", label: "Focus Claude", match: (e) => ctrl(e) && !e.shiftKey && (e.key === "`" || e.code === "Backquote"), run: () => emit("terminal:focus") },
    { keys: "Ctrl+Shift+`", label: "New shell terminal", match: (e) => ctrl(e) && e.shiftKey && (e.key === "~" || e.code === "Backquote"), run: () => emit("terminal:new-shell") },
    { keys: "Ctrl+Shift+H", label: "Past Claude chats", match: (e) => ctrl(e) && e.shiftKey && e.key.toLowerCase() === "h", run: () => app.slug && emit("terminal:chats") },
    { keys: "Ctrl+Alt+N", label: "Quick note to Inbox", match: (e) => ctrl(e) && e.altKey && e.key.toLowerCase() === "n", run: () => app.slug && dialogs.openNamed("quick-note") },
    { keys: "Ctrl+/", label: "Keyboard shortcuts", match: (e) => ctrl(e) && (e.key === "/" || e.code === "Slash"), run: () => dialogs.openNamed("shortcuts") },
    {
      keys: "Ctrl+=",
      label: "Zoom in",
      match: (e) => ctrl(e) && !e.altKey && (e.key === "=" || e.key === "+" || e.code === "NumpadAdd"),
      run: () => app.setZoom(useApp.getState().zoom + 0.1),
      notInTerminal: true,
    },
    {
      keys: "Ctrl+-",
      label: "Zoom out",
      match: (e) => ctrl(e) && !e.altKey && !e.shiftKey && (e.key === "-" || e.code === "NumpadSubtract"),
      run: () => app.setZoom(useApp.getState().zoom - 0.1),
      notInTerminal: true,
    },
    { keys: "F6", label: "Move to the next pane", match: (e) => e.key === "F6" && !e.shiftKey && !ctrl(e) && !e.altKey, run: () => cyclePane(1) },
    { keys: "Shift+F6", label: "Move to the previous pane", match: (e) => e.key === "F6" && e.shiftKey && !ctrl(e) && !e.altKey, run: () => cyclePane(-1) },
  ];
  for (const v of VIEWS) {
    if (!v.shortcut) continue;
    const key = v.shortcut;
    list.push({
      keys: `Ctrl+${key}`,
      label: `Go to ${v.title}`,
      match: (e) => ctrl(e) && !e.shiftKey && !e.altKey && (e.key === key || e.code === `Digit${key}`),
      run: () => (!v.needsWorkspace || app.slug) && goToView(v.id),
    });
  }
  return list;
}

export function findShortcut(e: KeyboardEvent): Shortcut | undefined {
  const inTerminal = !!(e.target as Element | null)?.closest?.(".xterm");
  return shortcuts().find((s) => !(inTerminal && s.notInTerminal) && s.match(e));
}

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const s = findShortcut(e);
      if (!s) return;
      e.preventDefault();
      e.stopPropagation();
      s.run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
