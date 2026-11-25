import { CornerDownLeft, Hexagon, KanbanSquare, Search, Terminal } from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { buildCommands, score } from "@/lib/commands";
import { backdropClicked, restoreFocus, useOpener, useOverlay } from "@/lib/overlays";
import { useTasks, useWorkspaces } from "@/lib/queries";
import { type PaletteMode, useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { trapTab } from "./Modal";
import "./CommandPalette.css";

interface Item {
  key: string;
  title: string;
  hint?: string;
  group: string;
  keys?: string;
  icon: "cmd" | "ws" | "task";
  run: () => void | Promise<void>;
}

const PLACEHOLDER: Record<PaletteMode, string> = {
  commands: "Type a command, or # for tasks, @ for workspaces",
  workspaces: "Open a workspace by name",
  tasks: "Find a task by number or title",
};

const NOUN: Record<PaletteMode, [string, string]> = {
  commands: ["command", "commands"],
  workspaces: ["workspace", "workspaces"],
  tasks: ["task", "tasks"],
};

const STATUS_LABEL: Record<string, string> = {
  backlog: "Backlog",
  planning: "Planning",
  plan_review: "Plan review",
  in_progress: "In progress",
  in_review: "In review",
  needs_approval: "Needs approval",
  changes_requested: "Changes requested",
  done: "Done",
};

export function CommandPalette() {
  const { palette, setPalette, slug, openWorkspace, showTask, setView } = useApp(useShallow((s) => ({ palette: s.palette, setPalette: s.setPalette, slug: s.slug, openWorkspace: s.openWorkspace, showTask: s.showTask, setView: s.setView })));
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const { data: workspaces } = useWorkspaces();
  const { data: tasks } = useTasks(slug);

  let mode: PaletteMode = palette ?? "commands";
  let q = query;
  if (mode === "commands" && q.startsWith("#")) {
    mode = "tasks";
    q = q.slice(1);
  } else if (mode === "commands" && q.startsWith("@")) {
    mode = "workspaces";
    q = q.slice(1);
  }

  const open = !!palette;
  const close = () => setPalette(null);
  useOverlay(open, close);
  const opener = useOpener(open);

  useEffect(() => {
    if (!open) return;
    const before = opener.current;
    return () => restoreFocus(before);
  }, [open, opener]);

  useEffect(() => {
    if (palette) {
      setQuery("");
      setIndex(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [palette]);

  const items = useMemo<Item[]>(() => {
    if (!palette) return [];
    let all: Item[] = [];
    if (mode === "commands") {
      all = buildCommands().map((c) => ({ key: c.id, title: c.title, group: c.group, keys: c.keys, icon: "cmd", run: c.run }));
    } else if (mode === "workspaces") {
      all = (workspaces ?? []).map((w) => ({
        key: w.slug,
        title: w.name,
        hint: w.path,
        group: w.slug === slug ? "Current" : "Workspaces",
        icon: "ws",
        run: () => openWorkspace(w.slug),
      }));
    } else {
      all = (tasks?.tasks ?? [])
        .slice()
        .reverse()
        .map((t) => ({
          key: String(t.id),
          title: `#${t.id} ${t.title}`,
          hint: STATUS_LABEL[t.status] ?? t.status,
          group: t.status === "done" ? "Done" : "Open",
          icon: "task",
          run: () => {
            setView("board");
            showTask(t.id);
          },
        }));
    }
    return all
      .map((it) => ({ it, s: score(q, `${it.title} ${it.hint ?? ""} ${it.group}`) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 60)
      .map((x) => x.it);
  }, [palette, mode, q, workspaces, tasks, slug, openWorkspace, showTask, setView]);

  useEffect(() => setIndex(0), [q, mode]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  if (!palette) return null;

  const choose = async (it: Item | undefined) => {
    if (!it) return;
    close();
    await it.run();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      void choose(items[index]);
    } else if (e.key === "Tab" && dialogRef.current) {
      trapTab(e, dialogRef.current);
    }
  };

  const noun = NOUN[mode];
  const count = items.length === 0 ? `No ${noun[1]}` : `${items.length} ${noun[items.length === 1 ? 0 : 1]}`;
  const optionId = (i: number) => `${listId}-${i}`;
  let lastGroup = "";
  return (
    <div className="palette-backdrop" onClick={(e) => backdropClicked(e) && close()}>
      <div ref={dialogRef} className="palette hv-glass-strong" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-input">
          <Search size={15} aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
            placeholder={PLACEHOLDER[mode]}
            spellCheck={false}
            aria-label="Search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={items.length > 0}
            aria-controls={listId}
            aria-activedescendant={items[index] ? optionId(index) : undefined}
          />
        </div>
        <div className="sr-only" role="status">
          {count}
        </div>
        <div className="palette-list" ref={listRef} role="listbox" id={listId} aria-label="Results">
          {items.map((it, i) => {
            const header = it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            const Icon = it.icon === "ws" ? Hexagon : it.icon === "task" ? KanbanSquare : Terminal;
            return (
              <Fragment key={`${it.icon}-${it.key}`}>
                {header && (
                  <div className="palette-group" role="presentation">
                    {header}
                  </div>
                )}
                <div
                  id={optionId(i)}
                  data-i={i}
                  role="option"
                  aria-selected={i === index}
                  className={`palette-item ${i === index ? "active" : ""}`}
                  onMouseMove={() => setIndex(i)}
                  onClick={() => void choose(it)}
                >
                  <Icon size={14} className="palette-icon" aria-hidden="true" />
                  <span className="grow truncate">{it.title}</span>
                  {it.hint && <span className="muted truncate palette-hint">{it.hint}</span>}
                  {it.keys && <kbd>{it.keys}</kbd>}
                  {i === index && <CornerDownLeft size={13} className="muted" aria-hidden="true" />}
                </div>
              </Fragment>
            );
          })}
        </div>
        {items.length === 0 && <div className="palette-empty">No matches</div>}
      </div>
    </div>
  );
}
