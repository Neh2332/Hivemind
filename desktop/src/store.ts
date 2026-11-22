import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";
import { guarded } from "@/lib/leaveGuard";

export type ViewId =
  | "chat"
  | "home"
  | "team"
  | "board"
  | "build"
  | "review"
  | "plans"
  | "activity"
  | "channels"
  | "notes"
  | "git"
  | "github"
  | "files"
  | "memory"
  | "security"
  | "settings";

export type ThemePref = "dark" | "light" | "system";
export type PanelMode = "right" | "bottom" | "hidden" | "max";
export type ClaudeView = "chat" | "terminal";
export type DiffStyle = "unified" | "split";
export type PaletteMode = "commands" | "workspaces" | "tasks";

export const HISTORY_MAX = 50;
export const HISTORY_ENTRY_MAX = 20_000;
export const DRAFT_MAX = 200_000;

const safeStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, value);
    } catch {
      return;
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name);
    } catch {
      return;
    }
  },
};

interface AppState {
  slug: string | null;
  view: ViewId;
  theme: ThemePref;
  themeId: string;
  uiFont: string;
  codeFont: string;
  diffStyle: DiffStyle;
  setDiffStyle: (style: DiffStyle) => void;
  panelMode: PanelMode;
  panelSize: number;
  openTask: number | null;
  toolsOpen: boolean;
  setToolsOpen: (open: boolean) => void;
  palette: PaletteMode | null;
  recent: string[];
  remoteControl: boolean;
  terminalFontSize: number;
  claudeView: ClaudeView;
  widths: Record<string, number>;
  overflowTips: boolean;
  approvalChime: boolean;
  setApprovalChime: (on: boolean) => void;
  finishChime: boolean;
  setFinishChime: (on: boolean) => void;
  setWidth: (id: string, width: number) => void;
  resetWidths: () => void;
  setOverflowTips: (on: boolean) => void;
  openWorkspace: (slug: string | null) => void;
  setView: (view: ViewId) => void;
  setTheme: (theme: ThemePref) => void;
  setThemeId: (id: string) => void;
  setUiFont: (font: string) => void;
  setCodeFont: (font: string) => void;
  setPanelMode: (mode: PanelMode) => void;
  setPanelSize: (size: number) => void;
  showTask: (id: number | null) => void;
  setPalette: (mode: PaletteMode | null) => void;
  setRemoteControl: (on: boolean) => void;
  setTerminalFontSize: (size: number) => void;
  setClaudeView: (view: ClaudeView) => void;
  promptHistory: Record<string, string[]>;
  drafts: Record<string, string>;
  pushPrompt: (slug: string, text: string) => void;
  setDraft: (slug: string, text: string) => void;
}

export const useApp = create<AppState>()(
  persist(
    (set, get) => ({
      slug: null,
      view: "home",
      theme: "dark",
      themeId: "hivemind",
      uiFont: "",
      codeFont: "",
      diffStyle: "unified",
      setDiffStyle: (diffStyle) => set({ diffStyle }),
      panelMode: "hidden",
      panelSize: 0.42,
      openTask: null,
      toolsOpen: false,
      setToolsOpen: (toolsOpen) => set({ toolsOpen }),
      palette: null,
      recent: [],
      remoteControl: false,
      terminalFontSize: 13,
      claudeView: "chat",
      widths: {},
      overflowTips: true,
      approvalChime: true,
      setApprovalChime: (approvalChime) => set({ approvalChime }),
      finishChime: true,
      setFinishChime: (finishChime) => set({ finishChime }),
      setWidth: (id, width) => set({ widths: { ...get().widths, [id]: Math.round(width) } }),
      resetWidths: () => set({ widths: {} }),
      setOverflowTips: (overflowTips) => set({ overflowTips }),
      openWorkspace: (slug) => {
        const go = () => {
          const recent = slug ? [slug, ...get().recent.filter((s) => s !== slug)].slice(0, 8) : get().recent;
          set({ slug, recent, openTask: null, view: slug ? (get().view === "home" ? "chat" : get().view) : "home" });
        };
        if (slug === get().slug) go();
        else guarded(go);
      },
      setView: (view) => (view === get().view ? undefined : guarded(() => set({ view }))),
      setTheme: (theme) => set({ theme }),
      setThemeId: (themeId) => set({ themeId }),
      setUiFont: (font) => set({ uiFont: font.slice(0, 200) }),
      setCodeFont: (font) => set({ codeFont: font.slice(0, 200) }),
      setPanelMode: (panelMode) => (panelMode === "max" ? guarded(() => set({ view: "chat" })) : set({ panelMode })),
      setPanelSize: (size) => set({ panelSize: Math.min(0.8, Math.max(0.2, size)) }),
      showTask: (openTask) => set({ openTask }),
      setPalette: (palette) => set({ palette }),
      setRemoteControl: (remoteControl) => set({ remoteControl }),
      setTerminalFontSize: (terminalFontSize) => set({ terminalFontSize: Math.min(24, Math.max(9, terminalFontSize)) }),
      setClaudeView: (claudeView) => set({ claudeView }),
      promptHistory: {},
      drafts: {},
      pushPrompt: (slug, text) => {
        const entry = text.slice(0, HISTORY_ENTRY_MAX);
        const list = get().promptHistory[slug] ?? [];
        if (!entry.trim() || list[list.length - 1] === entry) return;
        set({ promptHistory: { ...get().promptHistory, [slug]: [...list, entry].slice(-HISTORY_MAX) } });
      },
      setDraft: (slug, text) => {
        const drafts = get().drafts;
        const keep = text.trim() !== "" && text.length <= DRAFT_MAX;
        if (keep ? drafts[slug] === text : !(slug in drafts)) return;
        const rest = { ...drafts };
        delete rest[slug];
        set({ drafts: keep ? { ...rest, [slug]: text } : rest });
      },
    }),
    {
      name: "hivemind.app",
      version: 1,
      migrate: (persisted, from) => {
        const state = persisted as Partial<AppState>;
        if (from < 1 && state?.panelMode === "max") return { ...state, view: "chat", panelMode: "hidden" } as AppState;
        return state as AppState;
      },
      storage: createJSONStorage(() => safeStorage),
      partialize: (s) => ({
        slug: s.slug,
        view: s.view,
        theme: s.theme,
        themeId: s.themeId,
        uiFont: s.uiFont,
        codeFont: s.codeFont,
        diffStyle: s.diffStyle,
        panelMode: s.panelMode,
        panelSize: s.panelSize,
        recent: s.recent,
        remoteControl: s.remoteControl,
        terminalFontSize: s.terminalFontSize,
        claudeView: s.claudeView,
        widths: s.widths,
        overflowTips: s.overflowTips,
        approvalChime: s.approvalChime,
        finishChime: s.finishChime,
        promptHistory: s.promptHistory,
        drafts: s.drafts,
      }),
    },
  ),
);
