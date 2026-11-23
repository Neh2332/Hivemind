import { History, Maximize2, MoreHorizontal, PanelBottom, PanelRight, Plus, Radio, RotateCw, Sparkles, SquareTerminal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ws } from "@/lib/api";
import { on } from "@/lib/bus";
import { Meter } from "@/components/Meter";
import { confirm } from "@/lib/dialogs";
import { useManagerMeta } from "@/lib/queries";
import { errorText, toast } from "@/lib/toast";
import type { TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { ChatView } from "./ChatView";
import { ChatsDialog } from "./ChatsDialog";
import { PreviewTab } from "./PreviewTab";
import { UsageBar } from "./UsageBar";
import { estimateTermSize } from "@/lib/platform";
import { XTermView, type XTermHandle } from "./XTermView";
import "./TerminalPanel.css";

interface Tab {
  info: TerminalInfo;
  exited: boolean;
  code: number | null;
}


const CONTEXT_LIMIT = 300_000;
const CONTEXT_WARN = 0.83;

const openChatIfHidden = () => {
  const app = useApp.getState();
  if (app.panelMode === "hidden") app.setView("chat");
};

export function TerminalPanel({ slug, visible }: { slug: string; visible: boolean }) {
  const { view, panelMode, setPanelMode, terminalFontSize, remoteControl, setRemoteControl, claudeView, setClaudeView } = useApp(
    useShallow((s) => ({ view: s.view, panelMode: s.panelMode, setPanelMode: s.setPanelMode, terminalFontSize: s.terminalFontSize, remoteControl: s.remoteControl, setRemoteControl: s.setRemoteControl, claudeView: s.claudeView, setClaudeView: s.setClaudeView })),
  );
  const { data: meta } = useManagerMeta(slug);
  const nearLimit = typeof meta?.context === "number" && meta.context / CONTEXT_LIMIT >= CONTEXT_WARN;
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [chats, setChats] = useState(false);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handles = useRef(new Map<string, XTermHandle>());
  const bodyRef = useRef<HTMLDivElement>(null);
  const size = () => estimateTermSize(bodyRef.current, useApp.getState().terminalFontSize);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const manager = tabs.find((t) => t.info.kind === "manager");

  const focusClaude = useCallback((id: string) => {
    if (useApp.getState().claudeView === "chat") bodyRef.current?.querySelector<HTMLTextAreaElement>(".composer-input")?.focus();
    else handles.current.get(id)?.focus();
  }, []);

  const upsert = useCallback((info: TerminalInfo, activate = false) => {
    setTabs((prev) => {
      const rest = prev.filter((t) => t.info.id !== info.id && !(info.kind === "manager" && t.info.kind === "manager"));
      const tab = { info, exited: !info.alive, code: info.exit_code };
      return info.kind === "manager" ? [tab, ...rest] : [...rest, tab];
    });
    if (activate) setActive(info.id);
  }, []);

  const createManager = useCallback(
    async (opts: { fresh?: boolean; replace?: boolean; sessionId?: string } = {}) => {
      try {
        const info = await api().post<TerminalInfo>(`${ws(slug)}/terminals`, {
          kind: "manager",
          ...size(),
          fresh: !!opts.fresh,
          session_id: opts.sessionId ?? null,
          replace: !!opts.replace,
          remote_control: useApp.getState().remoteControl,
        });
        setError(null);
        upsert(info, true);
        return info;
      } catch (e) {
        setError(errorText(e));
        return null;
      }
    },
    [slug, upsert],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const existing = await api().get<TerminalInfo[]>(`${ws(slug)}/terminals`);
        if (cancelled) return;
        const alive = existing.filter((t) => t.alive || t.kind === "manager");
        for (const t of alive) upsert(t);
        const mgr = alive.find((t) => t.kind === "manager" && t.alive);
        if (mgr) setActive(mgr.id);
        else await createManager();
      } catch (e) {
        if (!cancelled) setError(errorText(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slug, upsert, createManager]);

  const newShell = useCallback(async () => {
    try {
      const info = await api().post<TerminalInfo>(`${ws(slug)}/terminals`, { kind: "shell", ...size() });
      upsert(info, true);
      openChatIfHidden();
    } catch (e) {
      toast("error", "Couldn't open a shell", errorText(e));
    }
  }, [slug, upsert]);

  const restart = useCallback(
    async (fresh: boolean) => {
      const mgr = tabsRef.current.find((t) => t.info.kind === "manager");
      if (mgr && !mgr.exited) {
        const ok = await confirm({
          title: fresh ? "Start a new Claude chat?" : "Restart Claude?",
          body: fresh
            ? "The running Claude process is closed and a fresh conversation starts. The old one stays on disk."
            : "The running Claude process is closed, then Claude resumes the last conversation.",
          confirmLabel: fresh ? "New chat" : "Restart",
        });
        if (!ok) return;
      }
      await createManager({ fresh, replace: true });
    },
    [createManager],
  );

  const resumeChat = useCallback(async (sessionId: string) => {
    const mgr = tabsRef.current.find((t) => t.info.kind === "manager");
    if (mgr && !mgr.exited) {
      const ok = await confirm({
        title: "Switch to that chat?",
        body: "The running Claude process closes and the chosen conversation resumes. The current one stays saved and listed here.",
        confirmLabel: "Resume chat",
      });
      if (!ok) return;
    }
    setChats(false);
    await createManager({ replace: true, sessionId });
  }, [createManager]);

  const closeTab = async (tab: Tab) => {
    if (tab.info.kind === "manager") return;
    try {
      await api().del(`/api/terminals/${tab.info.id}`);
    } catch {}
    setTabs((prev) => prev.filter((t) => t.info.id !== tab.info.id));
    if (active === tab.info.id) setActive(tabsRef.current.find((t) => t.info.kind === "manager")?.info.id ?? null);
  };

  useEffect(() => {
    const offs = [
      on("terminal:focus", () => {
        setPreview(false);
        openChatIfHidden();
        const mgr = tabsRef.current.find((t) => t.info.kind === "manager");
        if (mgr) {
          setActive(mgr.info.id);
          setTimeout(() => focusClaude(mgr.info.id), 30);
        }
      }),
      on("terminal:view", ({ view }) => {
        setPreview(false);
        useApp.getState().setClaudeView(view);
        openChatIfHidden();
        const mgr = tabsRef.current.find((t) => t.info.kind === "manager");
        if (mgr) {
          setActive(mgr.info.id);
          setTimeout(() => focusClaude(mgr.info.id), 30);
        }
      }),
      on("terminal:new-shell", () => void newShell()),
      on("terminal:chats", () => {
        openChatIfHidden();
        const app = useApp.getState();
        if (app.view === "chat" || app.panelMode !== "hidden") setChats(true);
      }),
      on("terminal:attach", (info) => {
        upsert(info, true);
        openChatIfHidden();
      }),
      on("terminal:restart", ({ fresh }) => void restart(fresh)),
      on("terminal:resume", ({ sessionId }) => void resumeChat(sessionId)),
      on("terminal:send", async ({ text, submit }) => {
        let mgr = tabsRef.current.find((t) => t.info.kind === "manager" && !t.exited)?.info;
        if (!mgr) mgr = (await createManager()) ?? undefined;
        if (!mgr) {
          toast("error", "Couldn't send to Claude", "Claude isn't running in this workspace.");
          return;
        }
        const app = useApp.getState();
        const closed = app.panelMode === "hidden" && app.view !== "chat";
        setActive(mgr.id);
        try {
          await api().post(`/api/terminals/${mgr.id}/input`, { data: text, submit: !!submit });
          toast(
            "info",
            submit ? "Sent to Claude" : "Typed into Claude's prompt",
            text.length > 120 ? `${text.slice(0, 120)}…` : text,
            closed ? 6000 : 2500,
            closed ? { label: "Open chat", run: () => useApp.getState().setView("chat") } : undefined,
          );
        } catch (e) {
          toast("error", "Couldn't send to Claude", errorText(e));
        }
        setTimeout(() => focusClaude(mgr!.id), 30);
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [newShell, restart, resumeChat, createManager, upsert, focusClaude]);

  const markExit = (id: string, code: number | null) =>
    setTabs((prev) => prev.map((t) => (t.info.id === id ? { ...t, exited: true, code } : t)));
  const markAlive = (id: string) => setTabs((prev) => prev.map((t) => (t.info.id === id ? { ...t, exited: false } : t)));

  const activeTab = tabs.find((t) => t.info.id === active);

  return (
    <div className="term-panel">
      <div className="term-tabs" onDoubleClick={(e) => e.target === e.currentTarget && setPanelMode("max")}>
        {tabs.map((t) => {
          const isMgr = t.info.kind === "manager";
          return (
            <div
              key={t.info.id}
              className={`term-tab ${t.info.id === active ? "active" : ""} ${t.exited ? "exited" : ""}`}
              onClick={() => setActive(t.info.id)}
              onAuxClick={(e) => e.button === 1 && !isMgr && void closeTab(t)}
              title={t.info.argv.join(" ")}
            >
              {isMgr ? <Sparkles size={13} className="term-tab-icon claude" /> : <SquareTerminal size={13} className="term-tab-icon" />}
              <span className="truncate">{t.info.title}</span>
              {isMgr && t.info.remote_control && <Radio size={11} className="term-remote" aria-label="Remote Control on" />}
              {t.exited && <span className="badge danger">exited</span>}
              {!isMgr && (
                <button
                  className="term-tab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    void closeTab(t);
                  }}
                  aria-label={`Close ${t.info.title}`}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          );
        })}
        <button className="btn ghost icon sm" onClick={() => void newShell()} title="New shell (Ctrl+Shift+`)" aria-label="New shell">
          <Plus size={14} />
        </button>
        <div className="grow" />
        {(meta?.model || typeof meta?.context === "number") && (
          <div className="term-meta">
            {meta.model && (
              <span className="muted" title="Manager model">
                {meta.model}
              </span>
            )}
            {typeof meta.context === "number" && (
              <Meter
                label="Context"
                value={meta.context}
                max={CONTEXT_LIMIT}
                tone={nearLimit ? "fail" : undefined}
                text={`${Math.round(meta.context / 1000)}k / ${CONTEXT_LIMIT / 1000}k${nearLimit ? ", near the limit" : ""}`}
              />
            )}
          </div>
        )}
        {activeTab?.info.kind === "manager" && (
          <div className="term-switch" role="group" aria-label="Claude view">
            <button type="button" aria-pressed={!preview && claudeView === "chat"} onClick={() => (setPreview(false), setClaudeView("chat"))}>
              Chat
            </button>
            <button type="button" aria-pressed={!preview && claudeView === "terminal"} onClick={() => (setPreview(false), setClaudeView("terminal"))}>
              Terminal
            </button>
            <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>
              Preview
            </button>
          </div>
        )}
        <button
          className={`btn ghost sm ${remoteControl ? "remote-on" : ""}`}
          onClick={() => {
            setRemoteControl(!remoteControl);
            toast("info", remoteControl ? "Remote Control off for new chats" : "Remote Control on for new chats", "Restart Claude or start a new chat to apply it.", 4000);
          }}
          title="Remote Control lets you continue this Claude chat from the Claude app on your phone or claude.ai/code"
        >
          <Radio size={13} /> {remoteControl ? "Remote on" : "Remote"}
        </button>
        <button className="btn ghost icon sm" onClick={() => setChats(true)} title="Past chats in this workspace" aria-label="Past chats">
          <History size={14} />
        </button>
        <button className="btn ghost icon sm" onClick={() => void restart(false)} title="Restart Claude and resume the last chat" aria-label="Restart Claude">
          <RotateCw size={14} />
        </button>
        <div style={{ position: "relative" }}>
          <button className="btn ghost icon sm" onClick={() => setMenu(!menu)} aria-label="More" title="More">
            <MoreHorizontal size={15} />
          </button>
          {menu && (
            <div className="term-menu" onMouseLeave={() => setMenu(false)}>
              <button onClick={() => (setMenu(false), setChats(true))}>Past chats…</button>
              <button onClick={() => (setMenu(false), void restart(true))}>New Claude chat</button>
              <button onClick={() => (setMenu(false), void restart(false))}>Restart and resume</button>
              <button onClick={() => (setMenu(false), handles.current.get(active ?? "")?.clear())}>Clear screen</button>
              <hr />
              <button onClick={() => (setMenu(false), useApp.getState().setTerminalFontSize(terminalFontSize + 1))}>Bigger text</button>
              <button onClick={() => (setMenu(false), useApp.getState().setTerminalFontSize(terminalFontSize - 1))}>Smaller text</button>
            </div>
          )}
        </div>
        {view !== "chat" && (
          <>
            <button
              className="btn ghost icon sm"
              onClick={() => setPanelMode(panelMode === "bottom" ? "right" : "bottom")}
              title={panelMode === "bottom" ? "Move to the right" : "Move to the bottom"}
              aria-label="Move panel"
            >
              {panelMode === "bottom" ? <PanelRight size={14} /> : <PanelBottom size={14} />}
            </button>
            <button className="btn ghost icon sm" onClick={() => setPanelMode("max")} title="Open in Hive chat (Ctrl+Shift+M)" aria-label="Maximize panel">
              <Maximize2 size={14} />
            </button>
            <button className="btn ghost icon sm" onClick={() => setPanelMode("hidden")} title="Hide (Ctrl+J)" aria-label="Hide panel">
              <X size={14} />
            </button>
          </>
        )}
      </div>
      <div className="term-body" ref={bodyRef}>
        {error && !tabs.length && (
          <div className="empty">
            <h2>Claude didn't start</h2>
            <p className="selectable">{error}</p>
            <button className="btn primary" onClick={() => void createManager({ replace: true })}>
              Try again
            </button>
          </div>
        )}
        {tabs.map((t) => (
          <XTermView
            key={t.info.id}
            ref={(h) => {
              if (h) handles.current.set(t.info.id, h);
              else handles.current.delete(t.info.id);
            }}
            sessionId={t.info.id}
            visible={visible && t.info.id === active && !(t.info.kind === "manager" && (claudeView === "chat" || preview))}
            fontSize={terminalFontSize}
            onExit={(code) => markExit(t.info.id, code)}
            onAlive={() => markAlive(t.info.id)}
          />
        ))}
        {manager && claudeView === "chat" && (
          <div key={manager.info.id} className="chat-host" style={{ display: visible && activeTab?.info.kind === "manager" && !preview ? "flex" : "none" }}>
            <ChatView sid={manager.info.id} slug={slug} visible={visible && activeTab?.info.kind === "manager" && !activeTab.exited} onShowTerminal={() => setClaudeView("terminal")} />
          </div>
        )}
        {preview && activeTab?.info.kind === "manager" && (
          <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", background: "var(--bg)" }}>
            <PreviewTab slug={slug} />
          </div>
        )}
        {activeTab?.exited && activeTab.info.kind === "manager" && (
          <div className="term-exit">
            <div className="term-exit-card">
              <b>Claude exited{activeTab.code !== null ? ` (code ${activeTab.code})` : ""}</b>
              {activeTab.info.error && <span className="muted selectable">{activeTab.info.error}</span>}
              <div className="row">
                <button className="btn primary" onClick={() => void createManager({ replace: true })}>
                  <RotateCw size={14} /> Resume chat
                </button>
                <button className="btn" onClick={() => void createManager({ replace: true, fresh: true })}>
                  New chat
                </button>
              </div>
            </div>
          </div>
        )}
        {manager === undefined && !error && (
          <div className="empty">
            <div className="spinner" />
            <span>Starting Claude…</span>
          </div>
        )}
      </div>
      {activeTab?.info.kind === "manager" && <UsageBar slug={slug} term={activeTab.info.id} />}
      {chats && (
        <ChatsDialog
          slug={slug}
          onClose={() => setChats(false)}
          onResume={(id) => void resumeChat(id)}
          onNew={() => {
            setChats(false);
            void restart(true);
          }}
        />
      )}
    </div>
  );
}
