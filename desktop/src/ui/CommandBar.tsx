import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { IconSearch } from "@/components/icons";
import { trapTab } from "@/components/Modal";
import { api, ws } from "@/lib/api";
import { buildCommands, score } from "@/lib/commands";
import { useFilesNav } from "@/lib/filesNav";
import { useGelatoOn } from "@/lib/gelato";
import { backdropClicked, restoreFocus, useOpener, useOverlay } from "@/lib/overlays";
import { useOverview, useTasks, useWorkspaces } from "@/lib/queries";
import { type Pull, usePulls, useScmNav } from "@/lib/scm";
import { sendPrompt } from "@/lib/workflows";
import { type PaletteMode, useApp } from "@/store";
import "./CommandBar.css";

type Scope = "all" | "agents" | "files" | "prs" | "orders" | "actions";

interface Item {
  key: string;
  type: string;
  title: string;
  hint?: string;
  run: () => void | Promise<void>;
}

interface Hit {
  path: string;
  line: number;
  text: string;
}

const LIMIT = 6;
const MIN_FILE_QUERY = 2;
const PREFIX: Record<string, Scope> = { "@": "agents", "#": "prs", ">": "actions" };
const CHIPS: { id: Scope; label: string }[] = [
  { id: "all", label: "All" },
  { id: "agents", label: "@ Agents" },
  { id: "files", label: "Files" },
  { id: "prs", label: "# PRs" },
  { id: "orders", label: "Gelato orders" },
  { id: "actions", label: "> Actions" },
];

const PLACEHOLDER: Record<PaletteMode, string> = {
  commands: "Search anything: agents, files, PRs, orders, commands",
  workspaces: "Open a workspace by name",
  tasks: "Find a task by number or title",
};

const NOUN: Record<Scope, [string, string]> = {
  all: ["result", "results"],
  agents: ["agent", "agents"],
  files: ["file match", "file matches"],
  prs: ["pull request", "pull requests"],
  orders: ["order", "orders"],
  actions: ["command", "commands"],
};

const MODE_NOUN: Record<PaletteMode, [string, string]> = {
  commands: ["command", "commands"],
  workspaces: ["workspace", "workspaces"],
  tasks: ["task", "tasks"],
};

const EMPTY: Partial<Record<Scope, string>> = {
  orders: "Gelato orders are not available yet.",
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

const apple = () => typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform ?? "");

function rank<T extends { title: string; hint?: string }>(q: string, list: T[]): T[] {
  return list
    .map((it) => ({ it, s: score(q, `${it.title} ${it.hint ?? ""}`) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.it);
}

function mix(lists: Item[][]): Item[] {
  const out: Item[] = [];
  for (let i = 0; out.length < LIMIT && lists.some((l) => i < l.length); i++) {
    for (const l of lists) if (i < l.length && out.length < LIMIT) out.push(l[i]);
  }
  return out;
}

function useDebounced(value: string, ms: number): string {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function CommandBar() {
  const { palette, setPalette, slug, openWorkspace, showTask, setView } = useApp(
    useShallow((s) => ({ palette: s.palette, setPalette: s.setPalette, slug: s.slug, openWorkspace: s.openWorkspace, showTask: s.showTask, setView: s.setView })),
  );
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const open = !!palette;
  const mode: PaletteMode = palette ?? "commands";
  const bar = mode === "commands";
  const gelatoOn = useGelatoOn(slug);
  const chips = useMemo(() => CHIPS.filter((c) => c.id !== "orders" || gelatoOn), [gelatoOn]);
  const active: Scope = chips.some((c) => c.id === scope) ? scope : "all";
  const q = query.trim();

  const { data: workspaces } = useWorkspaces();
  const { data: tasks } = useTasks(slug);
  const { data: ov } = useOverview(open && bar ? slug : null);
  const { data: pulls } = usePulls(slug ?? "", "open", open && bar && !!slug && (active === "all" || active === "prs"));
  const fileQuery = useDebounced(q, 250);
  const wantFiles = open && bar && !!slug && (active === "all" || active === "files") && fileQuery.length >= MIN_FILE_QUERY;
  const { data: found, isFetching: searching } = useQuery({
    queryKey: ["search", slug, fileQuery],
    queryFn: () => api().get<{ hits: Hit[]; engine: string; truncated: boolean }>(`${ws(slug!)}/files/search?q=${encodeURIComponent(fileQuery)}`),
    enabled: wantFiles,
  });

  const filesPending = open && bar && !!slug && (active === "all" || active === "files") && q.length >= MIN_FILE_QUERY && (fileQuery !== q || searching);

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
      setScope("all");
      setIndex(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [palette]);

  const items = useMemo<Item[]>(() => {
    if (!palette) return [];
    if (mode === "workspaces") {
      return rank(
        q,
        (workspaces ?? []).map((w) => ({ key: w.slug, type: w.slug === slug ? "Current" : "Workspace", title: w.name, hint: w.path, run: () => openWorkspace(w.slug) })),
      ).slice(0, LIMIT);
    }
    if (mode === "tasks") {
      return rank(
        q,
        (tasks?.tasks ?? [])
          .slice()
          .reverse()
          .map((t) => ({
            key: String(t.id),
            type: t.status === "done" ? "Done" : "Task",
            title: `#${t.id} ${t.title}`,
            hint: STATUS_LABEL[t.status] ?? t.status,
            run: () => {
              setView("board");
              showTask(t.id);
            },
          })),
      ).slice(0, LIMIT);
    }
    const lists: Record<Scope, Item[]> = {
      agents: rank(
        q,
        (ov?.agents ?? []).map((a) => ({ key: `agent-${a.id}`, type: "Agent", title: a.name, hint: a.status, run: () => setView("team") })),
      ),
      files: wantFiles && fileQuery === q ? (found?.hits ?? []).map((h) => ({ key: `file-${h.path}:${h.line}`, type: "File", title: `${h.path.replace(/\\/g, "/")}:${h.line}`, hint: h.text.trim(), run: () => useFilesNav.getState().open(h.path.replace(/\\/g, "/"), h.line) })) : [],
      prs: rank(
        q,
        (pulls?.pulls ?? []).map((p: Pull) => ({ key: `pr-${p.number}`, type: "PR", title: `#${p.number} ${p.title}`, hint: p.author, run: () => useScmNav.getState().openPr(p.number) })),
      ),
      orders: [],
      actions: rank(
        q,
        buildCommands().map((c) => ({ key: c.id, type: "Action", title: c.title, hint: c.keys ?? c.group, run: c.run })),
      ),
      all: [],
    };
    if (active === "all") return mix([lists.agents, lists.files, lists.prs, lists.actions]);
    return lists[active].slice(0, LIMIT);
  }, [palette, mode, q, active, workspaces, tasks, ov, pulls, found, wantFiles, fileQuery, slug, openWorkspace, showTask, setView]);

  useEffect(() => setIndex(0), [q, active, mode]);

  if (!palette) return null;

  const choose = async (it: Item | undefined) => {
    if (!it) return;
    close();
    await it.run();
  };

  const send = () => {
    if (!q) return;
    close();
    sendPrompt(q);
  };

  const pick = (s: Scope) => {
    setScope(s);
    inputRef.current?.focus();
  };

  const cycle = (dir: 1 | -1) => {
    const at = chips.findIndex((c) => c.id === active);
    pick(chips[(at + dir + chips.length) % chips.length].id);
  };

  const onChange = (value: string) => {
    const prefixed = PREFIX[value.charAt(0)];
    if (bar && prefixed && query === "") {
      setScope(prefixed);
      setQuery(value.slice(1));
      return;
    }
    setQuery(value);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const meta = e.ctrlKey || e.metaKey;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter" && meta) {
      e.preventDefault();
      if (bar) send();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (items[index]) void choose(items[index]);
      else if (bar && !filesPending) send();
    } else if (e.key === "Tab" && bar) {
      e.preventDefault();
      cycle(e.shiftKey ? -1 : 1);
    } else if (e.key === "Tab" && dialogRef.current) {
      trapTab(e, dialogRef.current);
    } else if (e.key === "Backspace" && bar && !query && active !== "all") {
      setScope("all");
    } else if (/^[1-6]$/.test(e.key) && (e.altKey || (!query && !meta && bar && active === "all")) && !e.shiftKey) {
      const it = items[Number(e.key) - 1];
      if (it) {
        e.preventDefault();
        void choose(it);
      }
    }
  };

  const noun = bar ? NOUN[active] : MODE_NOUN[mode];
  const count = items.length === 0 ? `No ${noun[1]}` : `${items.length} ${noun[items.length === 1 ? 0 : 1]}`;
  const optionId = (i: number) => `${listId}-${i}`;
  const key = apple() ? "⌘" : "Ctrl";
  const emptyLine = bar ? (q ? "No matches. Press Enter to ask Manager instead." : (EMPTY[active] ?? (active === "prs" && (!slug || pulls?.error) ? "Pull requests are not available: this workspace has no GitHub repository." : active === "files" ? `Type at least ${MIN_FILE_QUERY} characters to search files.` : "Nothing to show."))) : "No matches";

  return (
    <div className="cb-backdrop" onClick={(e) => backdropClicked(e) && close()}>
      <div
        ref={dialogRef}
        className="cb"
        role="dialog"
        aria-modal="true"
        aria-label="Search anything"
        onKeyDown={(e) => {
          if (e.key === "Tab" && e.target !== inputRef.current && dialogRef.current) trapTab(e, dialogRef.current);
        }}
      >
        <div className="cb-results">
          <div className="sr-only" role="status">
            {count}
          </div>
          <div className="cb-list" ref={listRef} role="listbox" id={listId} aria-label="Results">
            {items.map((it, i) => (
              <div
                key={it.key}
                id={optionId(i)}
                role="option"
                aria-selected={i === index}
                className={`cb-item${i === index ? " on" : ""}`}
                data-type={it.type}
                onMouseMove={() => setIndex(i)}
                onClick={() => void choose(it)}
              >
                <span className="cb-key" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="cb-type">{it.type}</span>
                <span className="cb-title">{it.title}</span>
                {it.hint && <span className="cb-hint">{it.hint}</span>}
              </div>
            ))}
          </div>
          {items.length === 0 && <div className="cb-empty">{emptyLine}</div>}
        </div>
        {bar && (
          <div className="cb-chips" role="group" aria-label="Scope">
            {chips.map((c) => (
              <button key={c.id} type="button" className="cb-chip" aria-pressed={c.id === active} onClick={() => pick(c.id)}>
                {c.label}
              </button>
            ))}
          </div>
        )}
        <div className="cb-input">
          <span className="cb-hex" aria-hidden="true">
            <IconSearch size={17} />
          </span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => onChange(e.target.value)}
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
          <button type="button" className="cb-esc" aria-label="Close search" onClick={close}>
            esc
          </button>
        </div>
        <div className="cb-foot">
          <span className="cb-tips">
            {bar ? `1-6 open a result (Alt+1-6 while typing) · tab switch scope · ${key}+Enter ask Manager` : "1-6 open a result · arrows and Enter choose"}
          </span>
          {bar && (
            <button type="button" className="cb-send" disabled={!q} onClick={send}>
              Send to manager
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
