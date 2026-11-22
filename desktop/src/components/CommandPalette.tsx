import { CornerDownLeft, Hexagon, KanbanSquare, Search, Terminal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { buildCommands, score } from "@/lib/commands";
import { useTasks, useWorkspaces } from "@/lib/queries";
import { type PaletteMode, useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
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

  const close = () => setPalette(null);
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
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };

  let lastGroup = "";
  return (
    <div className="palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette hv-glass-strong" role="dialog" aria-label="Command palette">
        <div className="palette-input">
          <Search size={15} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
            placeholder={PLACEHOLDER[mode]}
            spellCheck={false}
            aria-label="Search"
          />
        </div>
        <div className="palette-list" ref={listRef}>
          {items.length === 0 && <div className="palette-empty">No matches</div>}
          {items.map((it, i) => {
            const header = it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            const Icon = it.icon === "ws" ? Hexagon : it.icon === "task" ? KanbanSquare : Terminal;
            return (
              <div key={`${it.icon}-${it.key}`}>
                {header && <div className="palette-group">{header}</div>}
                <div
                  data-i={i}
                  className={`palette-item ${i === index ? "active" : ""}`}
                  onMouseMove={() => setIndex(i)}
                  onClick={() => void choose(it)}
                >
                  <Icon size={14} className="palette-icon" />
                  <span className="grow truncate">{it.title}</span>
                  {it.hint && <span className="muted truncate palette-hint">{it.hint}</span>}
                  {it.keys && <kbd>{it.keys}</kbd>}
                  {i === index && <CornerDownLeft size={13} className="muted" />}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
