import { MoreHorizontal, Plus, X } from "lucide-react";
import { type KeyboardEvent, type PointerEvent, useCallback, useEffect, useRef, useState } from "react";
import { chatApi } from "@/chat/api";
import { ChatHeader } from "@/chat/ChatHeader";
import { ChatView } from "@/chat/ChatView";
import { useDrafts } from "@/chat/drafts";
import { useChat } from "@/chat/store";
import { api, ws } from "@/lib/api";
import { on } from "@/lib/bus";
import { Menu } from "@/components/Menu";
import { nextIndex } from "@/lib/roving";
import { confirm } from "@/lib/dialogs";
import { useWorkspaceRoot } from "@/lib/queries";
import { errorText, toast } from "@/lib/toast";
import type { TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { Button, SessionPill } from "@/ui";
import { useShallow } from "zustand/react/shallow";
import { estimateTermSize } from "@/lib/platform";
import { ChatsDialog } from "./ChatsDialog";
import { XTermView, type XTermHandle } from "./XTermView";
import "./TerminalPanel.css";

interface Tab {
  info: TerminalInfo;
  exited: boolean;
  code: number | null;
}

const DRAWER_ID = "shell-drawer";
const DRAWER_DEFAULT = 240;
const DRAWER_MIN = 120;
const CHAT_MIN = 240;
const SPLITTER_PX = 12;
const FALLBACK_TOTAL = 800;

const openChatIfHidden = () => {
  const app = useApp.getState();
  if (app.panelMode !== "hidden") return true;
  app.setView("chat");
  return useApp.getState().view === "chat";
};

const working = (state: string | undefined) => state === "starting" || state === "running" || state === "waiting";

export function TerminalPanel({ slug, visible }: { slug: string; visible: boolean }) {
  const { terminalFontSize } = useApp(useShallow((s) => ({ terminalFontSize: s.terminalFontSize })));
  const { data: root } = useWorkspaceRoot(slug);
  const stored = useApp((s) => s.widths[DRAWER_ID]);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [chatsOpen, setChatsOpen] = useState(false);
  const handles = useRef(new Map<string, XTermHandle>());
  const panelRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const drawerBodyRef = useRef<HTMLDivElement>(null);
  const size = () => estimateTermSize(drawerBodyRef.current, useApp.getState().terminalFontSize);
  const current = tabs.some((t) => t.info.id === active) ? active : (tabs[tabs.length - 1]?.info.id ?? null);
  const drawerShown = open && tabs.length > 0;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const shownRef = useRef(drawerShown);
  shownRef.current = drawerShown;

  const upsert = useCallback((info: TerminalInfo, activate = false) => {
    if (info.kind === "manager") return;
    setTabs((prev) => [...prev.filter((t) => t.info.id !== info.id), { info, exited: !info.alive, code: info.exit_code }]);
    if (activate) {
      setActive(info.id);
      setOpen(true);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const existing = await api().get<TerminalInfo[]>(`${ws(slug)}/terminals`);
        if (cancelled) return;
        for (const t of existing.filter((x) => x.alive)) upsert(t);
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [slug, upsert]);

  const newShell = useCallback(async () => {
    try {
      const info = await api().post<TerminalInfo>(`${ws(slug)}/terminals`, { kind: "shell", ...size() });
      upsert(info, true);
      openChatIfHidden();
    } catch (e) {
      toast("error", "Couldn't open a shell", errorText(e));
    }
  }, [slug, upsert]);

  const newChat = useCallback(async () => {
    if (working(useChat.getState().chats[slug]?.state.state)) {
      const ok = await confirm({
        title: "Start a new Claude chat?",
        body: "The running turn stops and a fresh conversation starts. The old one stays on disk.",
        confirmLabel: "New chat",
      });
      if (!ok) return;
    }
    try {
      await chatApi.newChat(slug);
    } catch (e) {
      toast("error", "Couldn't start a new chat", errorText(e));
    }
  }, [slug]);

  const focusComposer = useCallback(() => {
    openChatIfHidden();
    requestAnimationFrame(() => panelRef.current?.querySelector<HTMLTextAreaElement>(".composer-input")?.focus());
  }, []);

  const restartChat = useCallback(async () => {
    if (working(useChat.getState().chats[slug]?.state.state)) {
      const ok = await confirm({
        title: "Restart Claude?",
        body: "The running turn stops and Claude starts again on the same chat, so it loads your latest changes.",
        confirmLabel: "Restart",
      });
      if (!ok) return;
    }
    try {
      await chatApi.restart(slug);
      toast("success", "Claude restarted", "Claude continues on the same chat.");
    } catch (e) {
      toast("error", "Couldn't restart Claude", errorText(e));
    }
  }, [slug]);

  const resumeChat = useCallback(
    async (sessionId: string) => {
      if (working(useChat.getState().chats[slug]?.state.state)) {
        const ok = await confirm({
          title: "Resume this chat?",
          body: "The running turn stops and Claude switches to the chat you picked. The current one stays on disk.",
          confirmLabel: "Resume",
        });
        if (!ok) return;
      }
      try {
        await chatApi.resume(slug, sessionId);
        openChatIfHidden();
      } catch (e) {
        toast("error", "Couldn't resume that chat", errorText(e));
      }
    },
    [slug],
  );

  const closeTab = async (tab: Tab) => {
    try {
      await api().del(`/api/terminals/${tab.info.id}`);
    } catch {}
    setTabs((prev) => prev.filter((t) => t.info.id !== tab.info.id));
  };

  useEffect(() => {
    const offs = [
      on("terminal:focus", focusComposer),
      on("terminal:new-shell", () => void newShell()),
      on("terminal:drawer", () => {
        if (!tabsRef.current.length) void newShell();
        else setOpen(!shownRef.current);
      }),
      on("terminal:chats", () => {
        if (openChatIfHidden()) setChatsOpen(true);
      }),
      on("terminal:attach", (info) => {
        if (info.kind === "manager") return;
        upsert(info, true);
        openChatIfHidden();
      }),
      on("terminal:restart", ({ fresh }) => {
        if (fresh) void newChat();
        else void restartChat();
      }),
      on("terminal:resume", ({ sessionId }) => void resumeChat(sessionId)),
      on("terminal:send", async ({ text, submit }) => {
        if (!submit) {
          useDrafts.getState().update(slug, (d) => ({ text: d.text && !/\s$/.test(d.text) ? `${d.text} ${text}` : d.text + text }));
          focusComposer();
          return;
        }
        const app = useApp.getState();
        const closed = app.panelMode === "hidden" && app.view !== "chat";
        try {
          await chatApi.send(slug, { text, mode: "queue" });
          toast(
            "info",
            "Sent to Claude",
            text.length > 120 ? `${text.slice(0, 120)}…` : text,
            closed ? 6000 : 2500,
            closed ? { label: "Open Claude", run: () => useApp.getState().setView("chat") } : undefined,
          );
        } catch (e) {
          toast("error", "Couldn't send to Claude", errorText(e));
        }
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [slug, newShell, newChat, restartChat, resumeChat, focusComposer, upsert]);

  const markExit = (id: string, code: number | null) =>
    setTabs((prev) => prev.map((t) => (t.info.id === id ? { ...t, exited: true, code } : t)));
  const markAlive = (id: string) => setTabs((prev) => prev.map((t) => (t.info.id === id ? { ...t, exited: false } : t)));

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
    const from = all.indexOf(e.target as HTMLElement);
    if (from < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    const to = nextIndex(e.currentTarget, all, from, e.key, "horizontal", true);
    if (to === null) return;
    e.preventDefault();
    all[to].focus();
  };

  const total = () => panelRef.current?.clientHeight || FALLBACK_TOTAL;
  const drawerMax = () => Math.max(DRAWER_MIN, total() - (barRef.current?.offsetHeight ?? 0) - SPLITTER_PX - CHAT_MIN);
  const clampDrawer = (h: number) => Math.min(drawerMax(), Math.max(DRAWER_MIN, h));
  const drawerHeight = clampDrawer(stored ?? DRAWER_DEFAULT);
  const setDrawerHeight = (h: number) => useApp.getState().setWidth(DRAWER_ID, clampDrawer(h));
  const resetDrawer = () => useApp.setState((s) => ({ widths: Object.fromEntries(Object.entries(s.widths).filter(([k]) => k !== DRAWER_ID)) }));
  const percent = (px: number) => Math.round((px / total()) * 100);

  const onSplitKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === "ArrowUp") setDrawerHeight(drawerHeight + step);
    else if (e.key === "ArrowDown") setDrawerHeight(drawerHeight - step);
    else if (e.key === "Home") setDrawerHeight(DRAWER_MIN);
    else if (e.key === "End") setDrawerHeight(drawerMax());
    else if (e.key === "Enter") resetDrawer();
    else return;
    e.preventDefault();
  };
  const onSplitDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragging(true);
  };
  const onSplitMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging || !panelRef.current) return;
    setDrawerHeight(panelRef.current.getBoundingClientRect().bottom - e.clientY);
  };
  const onSplitUp = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    setDragging(false);
  };

  return (
    <div className="term-panel" ref={panelRef}>
      <div ref={barRef}>
        <ChatHeader slug={slug} shells={tabs.length} shellsShown={drawerShown} />
      </div>
      <div className="term-body chat-host">
        <ChatView slug={slug} visible={visible} root={root} />
      </div>
      {chatsOpen && (
        <ChatsDialog
          slug={slug}
          onClose={() => setChatsOpen(false)}
          onNew={() => {
            setChatsOpen(false);
            void newChat();
          }}
          onResume={(id) => {
            setChatsOpen(false);
            void resumeChat(id);
          }}
        />
      )}
      {tabs.length > 0 && (
        <>
          <div
            className={`splitter h ${dragging ? "dragging" : ""}`}
            hidden={!drawerShown}
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize shells"
            aria-valuenow={percent(drawerHeight)}
            aria-valuemin={percent(DRAWER_MIN)}
            aria-valuemax={percent(drawerMax())}
            tabIndex={0}
            title="Drag or use the arrow keys to resize. Enter or double-click resets."
            onPointerDown={onSplitDown}
            onPointerMove={onSplitMove}
            onPointerUp={onSplitUp}
            onPointerCancel={onSplitUp}
            onDoubleClick={resetDrawer}
            onKeyDown={onSplitKey}
          />
          <div className="term-drawer" hidden={!drawerShown} style={{ height: drawerHeight }}>
            <div className="term-drawer-bar">
              <div className="term-tablist" role="tablist" aria-label="Shells" onKeyDown={onTabKey}>
                {tabs.map((t, i) => {
                  const selected = t.info.id === current;
                  return (
                    <SessionPill
                      key={t.info.id}
                      role="tab"
                      id={`term-tab-${t.info.id}`}
                      aria-selected={selected}
                      aria-controls={`term-pane-${t.info.id}`}
                      tabIndex={selected ? 0 : -1}
                      style={{ order: i * 2 }}
                      label={t.info.title}
                      active={selected}
                      busy={!t.exited}
                      status={t.exited ? "exited" : "running"}
                      onSelect={() => setActive(t.info.id)}
                      onAuxClick={(e) => e.button === 1 && void closeTab(t)}
                      title={t.info.argv.join(" ")}
                    >
                      {t.exited && (
                        <span className="badge danger">
                          <span aria-hidden="true">✕</span> Exited
                        </span>
                      )}
                    </SessionPill>
                  );
                })}
              </div>
              <div className="term-closes">
                {tabs.map((t, i) => (
                  <button
                    key={t.info.id}
                    type="button"
                    className={`term-tab-close ${t.info.id === current ? "active" : ""}`}
                    style={{ order: i * 2 + 1 }}
                    onClick={() => void closeTab(t)}
                    aria-label={`Close ${t.info.title}`}
                    title={`Close ${t.info.title} (or middle-click the tab)`}
                  >
                    <X size={12} aria-hidden />
                  </button>
                ))}
              </div>
              <Button size="sm" onClick={() => void newShell()} title="New shell (Ctrl+Shift+`)" aria-label="New shell">
                <Plus size={14} aria-hidden />
              </Button>
              <div className="grow" />
              <Menu
                trigger={<MoreHorizontal size={15} aria-hidden />}
                title="Shell options"
                items={[
                  { label: "Clear screen", onClick: () => current && handles.current.get(current)?.clear() },
                  { label: "", divider: true },
                  { label: "Bigger text", onClick: () => useApp.getState().setTerminalFontSize(terminalFontSize + 1) },
                  { label: "Smaller text", onClick: () => useApp.getState().setTerminalFontSize(terminalFontSize - 1) },
                ]}
              />
              <Button size="sm" onClick={() => setOpen(false)} aria-label="Hide shells" title="Hide shells (they keep running)">
                Hide
              </Button>
            </div>
            <div className="term-drawer-body" ref={drawerBodyRef}>
              {tabs.map((t) => (
                <div key={t.info.id} className="term-pane" role="tabpanel" id={`term-pane-${t.info.id}`} aria-labelledby={`term-tab-${t.info.id}`} hidden={t.info.id !== current}>
                  <XTermView
                    ref={(h) => {
                      if (h) handles.current.set(t.info.id, h);
                      else handles.current.delete(t.info.id);
                    }}
                    sessionId={t.info.id}
                    visible={visible && drawerShown && t.info.id === current}
                    fontSize={terminalFontSize}
                    onExit={(code) => markExit(t.info.id, code)}
                    onAlive={() => markAlive(t.info.id)}
                  />
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
