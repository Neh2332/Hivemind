import { History, Maximize2, MoreHorizontal, PanelBottom, PanelRight, Plus, Radio, RotateCw, Sparkles, SquareTerminal, X } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, ws } from "@/lib/api";
import { on } from "@/lib/bus";
import { Menu } from "@/components/Menu";
import { Meter } from "@/components/Meter";
import { Segmented } from "@/components/Segmented";
import { nextIndex } from "@/lib/roving";
import { confirm } from "@/lib/dialogs";
import { useManagerMeta } from "@/lib/queries";
import { errorText, toast } from "@/lib/toast";
import type { TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { ChatsDialog } from "./ChatsDialog";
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
  const { view, panelMode, setPanelMode, terminalFontSize, remoteControl, setRemoteControl } = useApp(
    useShallow((s) => ({ view: s.view, panelMode: s.panelMode, setPanelMode: s.setPanelMode, terminalFontSize: s.terminalFontSize, remoteControl: s.remoteControl, setRemoteControl: s.setRemoteControl })),
  );
  const { data: meta } = useManagerMeta(slug);
  const nearLimit = typeof meta?.context === "number" && meta.context / CONTEXT_LIMIT >= CONTEXT_WARN;
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [chats, setChats] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handles = useRef(new Map<string, XTermHandle>());
  const bodyRef = useRef<HTMLDivElement>(null);
  const size = () => estimateTermSize(bodyRef.current, useApp.getState().terminalFontSize);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const manager = tabs.find((t) => t.info.kind === "manager");

  const focusClaude = useCallback((id: string) => handles.current.get(id)?.focus(), []);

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
            closed ? { label: "Open Claude", run: () => useApp.getState().setView("chat") } : undefined,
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

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
    const from = all.indexOf(e.target as HTMLElement);
    if (from < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    const to = nextIndex(e.currentTarget, all, from, e.key, "horizontal", true);
    if (to === null) return;
    e.preventDefault();
    all[to].focus();
  };

  return (
    <div className="term-panel">
      <div className="term-tabs" onDoubleClick={(e) => e.target === e.currentTarget && setPanelMode("max")}>
        <div className="term-tablist" role="tablist" aria-label="Terminals" onKeyDown={onTabKey}>
          {tabs.map((t, i) => {
            const isMgr = t.info.kind === "manager";
            const selected = t.info.id === active;
            return (
              <button
                key={t.info.id}
                type="button"
                role="tab"
                id={`term-tab-${t.info.id}`}
                aria-selected={selected}
                aria-controls={`term-pane-${t.info.id}`}
                tabIndex={selected ? 0 : -1}
                className={`term-tab ${selected ? "active" : ""} ${t.exited ? "exited" : ""}`}
                style={{ order: i * 2 }}
                onClick={() => setActive(t.info.id)}
                onAuxClick={(e) => e.button === 1 && !isMgr && void closeTab(t)}
                title={t.info.argv.join(" ")}
              >
                {isMgr ? <Sparkles size={13} className="term-tab-icon claude" aria-hidden /> : <SquareTerminal size={13} className="term-tab-icon" aria-hidden />}
                <span className="truncate">{t.info.title}</span>
                {isMgr && t.info.remote_control && <Radio size={11} className="term-remote" aria-label="Remote Control on" role="img" />}
                {t.exited && (
                  <span className="badge danger">
                    <span aria-hidden="true">✕</span> Exited
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="term-closes">
          {tabs.map((t, i) =>
            t.info.kind === "manager" ? null : (
              <button
                key={t.info.id}
                type="button"
                className={`term-tab-close ${t.info.id === active ? "active" : ""}`}
                style={{ order: i * 2 + 1 }}
                onClick={() => void closeTab(t)}
                aria-label={`Close ${t.info.title}`}
                title={`Close ${t.info.title} (or middle-click the tab)`}
              >
                <X size={12} aria-hidden />
              </button>
            ),
          )}
        </div>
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
        <button className="btn ghost icon sm" onClick={() => setChats(true)} title="Past chats in this workspace (Ctrl+Shift+H)" aria-label="Past chats">
          <History size={14} />
        </button>
        <button className="btn ghost icon sm" onClick={() => void restart(false)} title="Restart Claude and resume the last chat" aria-label="Restart Claude">
          <RotateCw size={14} />
        </button>
        <Menu
          trigger={<MoreHorizontal size={15} aria-hidden />}
          title="More"
          items={[
            { label: "Past chats…", onClick: () => setChats(true) },
            { label: "New Claude chat", onClick: () => void restart(true) },
            { label: "Restart and resume", onClick: () => void restart(false) },
            { label: "Clear screen", onClick: () => handles.current.get(active ?? "")?.clear() },
            { label: "", divider: true },
            { label: "Bigger text", onClick: () => useApp.getState().setTerminalFontSize(terminalFontSize + 1) },
            { label: "Smaller text", onClick: () => useApp.getState().setTerminalFontSize(terminalFontSize - 1) },
          ]}
        />
        {view !== "chat" && (
          <>
            <Segmented
              label="Panel position"
              className="term-place"
              value={panelMode === "bottom" ? "bottom" : "right"}
              onChange={setPanelMode}
              options={[
                {
                  value: "right",
                  label: (
                    <>
                      <PanelRight size={13} aria-hidden /> Right
                    </>
                  ),
                },
                {
                  value: "bottom",
                  label: (
                    <>
                      <PanelBottom size={13} aria-hidden /> Bottom
                    </>
                  ),
                },
              ]}
            />
            <button className="btn ghost icon sm" onClick={() => setPanelMode("max")} title="Open in the Claude section (Ctrl+Shift+M)" aria-label="Maximize panel">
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
          <div key={t.info.id} className="term-pane" role="tabpanel" id={`term-pane-${t.info.id}`} aria-labelledby={`term-tab-${t.info.id}`} hidden={t.info.id !== active}>
            <XTermView
              ref={(h) => {
                if (h) handles.current.set(t.info.id, h);
                else handles.current.delete(t.info.id);
              }}
              sessionId={t.info.id}
              visible={visible && t.info.id === active}
              fontSize={terminalFontSize}
              onExit={(code) => markExit(t.info.id, code)}
              onAlive={() => markAlive(t.info.id)}
            />
          </div>
        ))}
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
