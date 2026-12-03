import { useEffect, useId, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { Button, SegmentedControl } from "@/ui";
import { useChanges } from "./changes";
import { fileChanges, relPath } from "./derive";
import { useChatEnv } from "./env";
import { useChat } from "./store";
import type { ChatItem } from "./types";
import { HunkList } from "./rows/DiffRow";
import { FileLink } from "./rows/FileLink";

type Scope = "turn" | "chat";

const EMPTY_ITEMS: Record<string, ChatItem> = {};
const EMPTY_ORDER: string[] = [];

interface Props {
  slug: string;
  onClose?: () => void;
  bare?: boolean;
}

export function ChangesPanel({ slug, onClose, bare }: Props) {
  const { root } = useChatEnv();
  const items = useChat((s) => s.chats[slug]?.items) ?? EMPTY_ITEMS;
  const order = useChat((s) => s.chats[slug]?.order) ?? EMPTY_ORDER;
  const at = useChanges((s) => (s.at?.slug === slug ? s.at : null));
  const [scope, setScope] = useState<Scope>("turn");
  const body = useRef<HTMLDivElement>(null);
  const heading = useId();
  const handled = useRef(0);

  const turn = useMemo(() => fileChanges(order, items, "turn"), [order, items]);
  const chat = useMemo(() => fileChanges(order, items, "chat"), [order, items]);
  const groups = scope === "turn" ? turn : chat;

  useEffect(() => {
    if (!at || handled.current === at.n) return;
    if (scope === "turn" && !turn.some((g) => g.path === at.path)) {
      setScope("chat");
      return;
    }
    const el = Array.from(body.current?.querySelectorAll<HTMLElement>("[data-change-path]") ?? []).find((n) => n.dataset.changePath === at.path);
    if (!el) return;
    handled.current = at.n;
    el.scrollIntoView?.({ block: "nearest" });
    el.focus({ preventScroll: true });
  }, [at, scope, turn, groups.length]);

  return (
    <aside className={bare ? "chat-changes is-bare" : "chat-changes"} aria-labelledby={bare ? undefined : heading} aria-label={bare ? "Changes" : undefined}>
      <div className="chat-changes-head">
        {!bare && (
          <h2 id={heading} className="chat-changes-title">
            Changes
          </h2>
        )}
        <SegmentedControl
          kind="radio"
          compact
          label="Show changes from"
          value={scope}
          onChange={setScope}
          options={[
            { value: "turn", label: "Last turn" },
            { value: "chat", label: "Whole chat" },
          ]}
        />
        <span className="grow" />
        {onClose && (
          <Button size="sm" onClick={onClose} aria-label="Close changes">
            Close
          </Button>
        )}
      </div>
      <div className="chat-changes-body" ref={body}>
        {groups.length === 0 ? (
          <EmptyState
            title="No changes yet"
            body={chat.length === 0 ? "Claude hasn't changed any files in this chat." : "Claude hasn't changed any files in the last turn."}
          />
        ) : (
          groups.map((g) => (
            <section key={g.path} className="chat-change" data-change-path={g.path} tabIndex={-1} aria-label={`Changes to ${relPath(g.path, root)}`}>
              <div className="chat-change-head">
                <FileLink path={g.path} />
                <span className="chat-diff-stat">
                  <span className="chat-diff-add">+{g.stat.add}</span> <span className="chat-diff-del">-{g.stat.del}</span>
                </span>
                {g.edits.some((e) => e.tool?.created) && <span className="chat-diff-tag">Created</span>}
              </div>
              {g.edits.map((e) => (
                <HunkList key={e.id} item={e} />
              ))}
            </section>
          ))
        )}
      </div>
    </aside>
  );
}
