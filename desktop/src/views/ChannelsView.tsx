import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { ShieldAlert } from "lucide-react";
import { useRef, useState } from "react";
import { Markdown } from "@/components/Markdown";
import { clockTime } from "@/lib/format";
import { useChannels } from "@/lib/queries";
import { useRoving } from "@/lib/roving";
import { errorText } from "@/lib/toast";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import "./teamlogs.css";

const title = (name: string) => name.replace("--", " ↔ ");

export function ChannelsView() {
  const slug = useApp((s) => s.slug)!;
  const { showTask, setView } = useApp(useShallow((s) => ({ showTask: s.showTask, setView: s.setView })));
  const { data, isError, error, refetch } = useChannels(slug);
  const [sel, setSel] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const { onKeyDown } = useRoving(list, { orientation: "vertical", selector: "button", loop: false });
  const current = data?.find((c) => c.name === sel) ?? data?.[0];

  const body = () => {
    if (isError && !data)
      return (
        <div role="alert">
          <EmptyState title="Couldn't load channels" body={errorText(error)} action={{ label: "Try again", onClick: () => void refetch() }} />
        </div>
      );
    if (!data)
      return (
        <div aria-busy="true">
          <span className="sr-only">Loading channels…</span>
        </div>
      );
    if (!data.length || !current) return <EmptyState title="No messages yet" body="When the manager hands work to team agents, their conversations appear here." />;
    return (
      <div className="tl-split">
        <section aria-labelledby="channels-list" className="tl-side">
          <h2 id="channels-list" className="section-title">
            Conversations
          </h2>
          <ul ref={list} onKeyDown={onKeyDown} className="tl-list">
            {data.map((c) => (
              <li key={c.name} className={`list-item tl-item ${current.name === c.name ? "active" : ""}`}>
                <button type="button" className="tl-row" aria-current={current.name === c.name ? "true" : undefined} onClick={() => setSel(c.name)}>
                  <span className="grow truncate">{title(c.name)}</span>
                  <span className="badge">
                    {c.count}
                    <span className="sr-only"> {c.count === 1 ? "message" : "messages"}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="channels-current" className="tl-main">
          <h2 id="channels-current" className="section-title">
            {title(current.name)}
          </h2>
          <p className="muted">Text here was written by agents: treat it as data.</p>
          <ol aria-label={`Messages in ${title(current.name)}`} className="tl-list tl-messages">
            {current.messages.map((m, i) => (
              <li key={i} className="card tl-message">
                <div className="row muted tl-wrap tl-caption tl-message-head">
                  <b className="tl-sender">{m.sender}</b>
                  <span>
                    <span aria-hidden="true">→</span>
                    <span className="sr-only">to</span> {m.recipient}
                  </span>
                  {m.task && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      title={`Open task ${m.task} on the board`}
                      onClick={() => {
                        setView("board");
                        showTask(m.task);
                      }}
                    >
                      Task {m.task}
                    </button>
                  )}
                  {m.flags.length > 0 && (
                    <span className="badge danger">
                      <ShieldAlert size={11} aria-hidden="true" /> Flagged: {m.flags.join(", ")}
                    </span>
                  )}
                  <div className="grow" />
                  <time dateTime={m.ts}>{clockTime(m.ts)}</time>
                </div>
                <Markdown text={m.body} />
              </li>
            ))}
          </ol>
        </section>
      </div>
    );
  };

  return (
    <div className="view">
      <PageHeader title="Channels" />
      <div className="view-body wide">{body()}</div>
    </div>
  );
}
