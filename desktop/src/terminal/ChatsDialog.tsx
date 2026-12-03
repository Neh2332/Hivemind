import { useQuery } from "@tanstack/react-query";
import { History, Play, Plus } from "lucide-react";
import { useState } from "react";
import { Modal } from "@/components/Modal";
import { api, ws } from "@/lib/api";
import { timeAgo } from "@/lib/format";

export interface Chat {
  id: string;
  started: string;
  updated: number;
  first_prompt: string;
  title?: string;
  tasks: number[];
  context_tokens: number;
  total_tokens: number;
  source?: "chat" | "transcript";
  chat_id?: string | null;
}

interface ChatList {
  chats: Chat[];
  last: string | null;
  running: { chat_id: string; state: string; session_id: string | null } | null;
}

export const useChats = (slug: string) =>
  useQuery({
    queryKey: ["chats", slug],
    queryFn: () => api().get<ChatList>(`${ws(slug)}/chats`),
  });

export const shortTokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

export const chatMatches = (c: Chat, q: string) => !q || `${c.title ?? ""} ${c.first_prompt} ${c.id} ${c.tasks.join(" ")}`.toLowerCase().includes(q.toLowerCase());

export function ChatsDialog({ slug, onResume, onNew, onClose }: { slug: string; onResume: (id: string) => void; onNew: () => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const { data, isLoading } = useChats(slug);
  const active = data?.last ?? null;
  const rows = (data?.chats ?? []).filter((c) => chatMatches(c, q));

  return (
    <Modal
      title={
        <span className="row">
          <History size={16} color="var(--accent)" /> Past Claude chats in this workspace
        </span>
      }
      onClose={onClose}
      width={720}
      footer={
        <>
          <span className="hint" style={{ marginRight: "auto" }}>
            Claude Code saves every chat. Resume picks one up exactly where it stopped.
          </span>
          <button className="btn" onClick={onNew}>
            <Plus size={14} /> New chat
          </button>
        </>
      }
    >
      <input className="input" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by title, first message or task number" />
      {isLoading && <div className="spinner" />}
      {!isLoading && rows.length === 0 && <div className="muted">{q ? "No chats match." : "No saved chats yet. Your first conversation here will show up in this list."}</div>}
      <div className="col" style={{ gap: 6 }}>
        {rows.map((c) => {
          const isActive = c.id === active;
          return (
            <div key={c.id} className={`card row${isActive ? " selected" : ""}`} style={{ padding: "10px 12px", alignItems: "flex-start" }}>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="truncate" style={{ fontWeight: 550 }}>
                  {c.title || c.first_prompt || <span className="muted">(no message)</span>}
                </div>
                {c.title && c.first_prompt && (
                  <div className="truncate muted" style={{ fontSize: 12, marginTop: 2 }}>
                    {c.first_prompt}
                  </div>
                )}
                <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                  started {c.started ? new Date(c.started).toLocaleString() : "?"} · last active {timeAgo(c.updated)} · {shortTokens(c.total_tokens)} tokens
                  {c.tasks.length > 0 && ` · tasks ${c.tasks.map((t) => `#${t}`).join(", ")}`}
                  {c.source === "chat" && " · Hivemind chat"}
                  <span className="mono"> · {c.id.slice(0, 8)}</span>
                </div>
              </div>
              {isActive ? (
                <span className="badge accent">{data?.running ? "open now" : "last chat"}</span>
              ) : (
                <button className="btn sm primary" onClick={() => onResume(c.id)}>
                  <Play size={12} /> Resume
                </button>
              )}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
