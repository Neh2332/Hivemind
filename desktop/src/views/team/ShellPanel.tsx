import { ArrowDownToLine, CircleStop, Copy, Trash2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, ws } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import type { Shell, ShellOutput } from "@/lib/types";
import { useApp } from "@/store";
import { copyCommand, removeShell, SHELL_STATUS, stopShell, stoppedText } from "./shells";

const POLL_MS = 1500;
const KEEP_CHARS = 400_000;

interface OutputState {
  text: string;
  offset: number | null;
  clipped: boolean;
  missing: boolean;
  error: string;
}

const EMPTY: OutputState = { text: "", offset: null, clipped: false, missing: false, error: "" };

export function useShellOutput(slug: string, id: string, running: boolean) {
  const [out, setOut] = useState<OutputState>(EMPTY);
  const ref = useRef<OutputState>(EMPTY);
  const busy = useRef(false);

  const fetchMore = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      for (let i = 0; i < 4; i++) {
        const cur = ref.current;
        const q = cur.offset === null ? "" : `?offset=${cur.offset}`;
        const res = await api().get<ShellOutput>(`${ws(slug)}/shells/${encodeURIComponent(id)}/output${q}`);
        let text = cur.offset === null ? res.text : cur.text + res.text;
        let clipped = cur.offset === null ? res.start > 0 : cur.clipped;
        if (cur.offset !== null && res.start !== cur.offset) {
          text = res.text;
          clipped = res.start > 0;
        }
        if (text.length > KEEP_CHARS) {
          text = text.slice(text.length - KEEP_CHARS);
          clipped = true;
        }
        const next = { text, offset: res.missing ? null : res.offset, clipped, missing: res.missing, error: "" };
        ref.current = next;
        setOut(next);
        if (!res.more) break;
      }
    } catch (e) {
      const next = { ...ref.current, error: e instanceof Error ? e.message : String(e) };
      ref.current = next;
      setOut(next);
    } finally {
      busy.current = false;
    }
  }, [slug, id]);

  useEffect(() => {
    ref.current = EMPTY;
    setOut(EMPTY);
  }, [slug, id]);

  useEffect(() => {
    void fetchMore();
    if (!running) return;
    const t = setInterval(() => void fetchMore(), POLL_MS);
    return () => clearInterval(t);
  }, [fetchMore, running]);

  return out;
}

function when(ts: number | null): string {
  if (!ts) return "";
  return new Date(ts * 1000).toLocaleString();
}

export function ShellPanel({ slug, shell, onRemoved }: { slug: string; shell: Shell; onRemoved: () => void }) {
  const running = shell.status === "running";
  const out = useShellOutput(slug, shell.id, running);
  const pre = useRef<HTMLPreElement>(null);
  const [follow, setFollow] = useState(true);
  const showTask = useApp((s) => s.showTask);
  const setView = useApp((s) => s.setView);
  const st = SHELL_STATUS[shell.status];

  useLayoutEffect(() => {
    const el = pre.current;
    if (el && follow) el.scrollTop = el.scrollHeight;
  }, [out.text, follow]);

  const onScroll = () => {
    const el = pre.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    if (atEnd !== follow) setFollow(atEnd);
  };

  const remove = async () => {
    if (await removeShell(slug, shell)) onRemoved();
  };

  return (
    <div className="shell-panel">
      <div className="shell-head">
        <div className="shell-title-row">
          <h2 className="truncate" title={shell.title}>
            {shell.title}
          </h2>
          <span className={`badge ${st.tone}`} data-testid="shell-status">
            {st.symbol} {st.word}
          </span>
          {shell.label && <span className="badge">{shell.label}</span>}
          <div className="grow" />
          <button className="btn sm" onClick={() => copyCommand(shell)} title="Copy the command">
            <Copy size={13} /> Copy command
          </button>
          {running ? (
            <button className="btn sm danger" onClick={() => void stopShell(slug, shell)} title="End this shell and every process it started">
              <CircleStop size={13} /> Stop
            </button>
          ) : (
            <button className="btn sm" onClick={() => void remove()} title="Remove this shell from the list">
              <Trash2 size={13} /> Remove
            </button>
          )}
        </div>
        <pre className="shell-command mono selectable" title="The command Claude ran">
          {shell.command}
        </pre>
        <dl className="shell-meta">
          <dt>Started</dt>
          <dd title={when(shell.started)}>
            {timeAgo(shell.started)} · {shell.agent === "manager" ? "by the manager" : `by ${shell.agent}`}
            {shell.task ? (
              <>
                {" · "}
                <button
                  className="btn ghost sm"
                  onClick={() => {
                    setView("board");
                    showTask(shell.task);
                  }}
                >
                  Task #{shell.task}
                </button>
              </>
            ) : null}
          </dd>
          {shell.ended && (
            <>
              <dt>Ended</dt>
              <dd title={when(shell.ended)}>
                {timeAgo(shell.ended)}
                {stoppedText(shell) ? ` · ${stoppedText(shell)}` : ""}
              </dd>
            </>
          )}
          {shell.cwd && (
            <>
              <dt>Folder</dt>
              <dd className="mono truncate" title={shell.cwd}>
                {shell.cwd}
              </dd>
            </>
          )}
          {shell.processes.length > 0 && (
            <>
              <dt>Processes</dt>
              <dd className="mono truncate">{shell.processes.map((p) => `${p.name || "process"} ${p.pid}`).join(", ")}</dd>
            </>
          )}
        </dl>
      </div>
      <div className="shell-out-bar">
        <span className="muted grow">
          Output{out.clipped ? " (latest part)" : ""}
          {running ? " · live" : ""}
        </span>
        {!follow && (
          <button className="btn ghost sm" onClick={() => setFollow(true)} title="Jump to the newest output and keep following it">
            <ArrowDownToLine size={13} /> Follow
          </button>
        )}
      </div>
      <pre ref={pre} className="shell-out mono selectable" onScroll={onScroll} data-testid="shell-output" role="region" aria-label={`Output of ${shell.title}`} tabIndex={0}>
        {out.error
          ? `Couldn't read the output: ${out.error}`
          : out.missing
            ? "Hivemind can't find this shell's output. Claude Code may have cleaned it up, or the shell ran in another session."
            : out.text || (running ? "Waiting for output…" : "This shell printed nothing.")}
      </pre>
    </div>
  );
}
