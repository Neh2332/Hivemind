import { PageHeader } from "@/components/shell/PageHeader";
import { useQuery } from "@tanstack/react-query";
import { AtSign, Copy, FileText, FolderOpen, RefreshCw, Search, Upload, X } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { type ContextMenuItem, useContextMenu } from "@/components/ContextMenu";
import { EmptyState } from "@/components/EmptyState";
import { SplitView } from "@/components/SplitView";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { parentOf } from "@/lib/fileKinds";
import { useFilesNav } from "@/lib/filesNav";
import { setLeaveGuard } from "@/lib/leaveGuard";
import { queryClient } from "@/lib/queries";
import { errorText, toast } from "@/lib/toast";
import { reportContext } from "@/lib/toolkit";
import type { FileEntry } from "@/lib/types";
import { useApp } from "@/store";
import { ChoiceDialog, choose } from "./files/ChoiceDialog";
import { FileTree } from "./files/FileTree";
import { FileViewer, type ViewerHandle } from "./files/FileViewer";
import { captureDrop, expandDrop, isFileDrag, type Picked, uploadFiles } from "./files/upload";
import { PickList } from "@/components/PickList";
import "./files/files.css";
import "./scm/scm.css";

interface Hit {
  path: string;
  line: number;
  col: number;
  text: string;
}

const WRAP_KEY = "hivemind.files.wrap";

const count = (n: number) => `${n} ${n === 1 ? "match" : "matches"}`;

function readWrap(): boolean {
  try {
    return localStorage.getItem(WRAP_KEY) === "1";
  } catch {
    return false;
  }
}

function folderAt(target: EventTarget | null): string {
  const el = target instanceof Element ? target.closest("[data-drop-folder]") : null;
  return el?.getAttribute("data-drop-folder") ?? "";
}

export function FilesView() {
  const slug = useApp((s) => s.slug)!;
  const [open, setOpen] = useState<string | null>(null);
  const [line, setLine] = useState<number | null>(null);
  const [jump, setJump] = useState(0);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [folder, setFolder] = useState("");
  const [dragFolder, setDragFolder] = useState<string | null>(null);
  const [wrap, setWrapState] = useState(readWrap);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const openRef = useRef<string | null>(null);
  const handle = useRef<ViewerHandle | null>(null);
  const depth = useRef(0);
  const picker = useRef<HTMLInputElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const pickFolder = useRef("");
  const menu = useContextMenu();
  openRef.current = open;

  const { data: results, error, isFetching } = useQuery({
    queryKey: ["search", slug, query],
    queryFn: () => api().get<{ hits: Hit[]; engine: string; truncated: boolean }>(`${ws(slug)}/files/search?q=${encodeURIComponent(query)}`),
    enabled: !!query,
  });

  const setWrap = (on: boolean) => {
    setWrapState(on);
    try {
      localStorage.setItem(WRAP_KEY, on ? "1" : "0");
    } catch {
      return;
    }
  };

  const onDirty = useCallback((d: boolean) => {
    dirtyRef.current = d;
    setDirty(d);
  }, []);

  const confirmDiscard = useCallback(async (): Promise<boolean> => {
    if (!dirtyRef.current) return true;
    const answer = await choose<"cancel" | "discard" | "save">({
      title: "Save your changes?",
      body: `${openRef.current ?? "This file"} has changes that are not saved.`,
      tone: "warning",
      choices: [
        { id: "cancel", label: "Cancel" },
        { id: "discard", label: "Discard", tone: "danger" },
        { id: "save", label: "Save", tone: "primary" },
      ],
    });
    if (answer === "save") return (await handle.current?.save()) ?? true;
    return answer === "discard";
  }, []);

  useEffect(() => (dirty ? setLeaveGuard(confirmDiscard) : undefined), [dirty, confirmDiscard]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const openFile = async (path: string, ln: number | null = null) => {
    if (path === openRef.current) {
      setLine(ln);
      setJump((j) => j + 1);
      return;
    }
    if (!(await confirmDiscard())) return;
    dirtyRef.current = false;
    setOpen(path);
    setLine(ln);
    setFolder(parentOf(path));
    reportContext(slug, "file", path);
  };

  const wanted = useFilesNav((n) => n.path);
  useEffect(() => {
    if (!wanted) return;
    const { line: ln, clear } = useFilesNav.getState();
    clear();
    void openFile(wanted, ln);
  }, [wanted]);

  const closeFile = async () => {
    if (!(await confirmDiscard())) return;
    dirtyRef.current = false;
    setOpen(null);
    setLine(null);
  };

  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const expandTo = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let p = path; p; p = parentOf(p)) next.add(p);
      return next;
    });

  const reveal = (path: string) => {
    api()
      .post(`${ws(slug)}/files/reveal`, { path })
      .catch((e) => toast("error", "Could not open the file location", errorText(e)));
  };

  const copyPath = (path: string) => {
    const text = path || ".";
    const done = () => toast("success", "Copied the relative path", text, 2500);
    const fail = (e: unknown) => toast("error", "Could not copy the path", errorText(e));
    try {
      const p = navigator.clipboard?.writeText(text);
      if (p) p.then(done, fail);
      else fail(new Error("The clipboard is not available."));
    } catch (e) {
      fail(e);
    }
  };

  const mention = (path: string) => emit("terminal:send", { text: `@${path} ` });

  const upload = async (target: string, files: Picked[], skipped: string[] = []) => {
    if (!files.length) {
      toast("warning", "Nothing to upload", skipped.length ? skipped.slice(0, 6).join("\n") : "The drop had no files in it.");
      return;
    }
    const outcome = await uploadFiles(slug, target, files, skipped);
    if (outcome.uploaded.length && target) expandTo(target);
  };

  const pickFiles = (target: string) => {
    pickFolder.current = target;
    picker.current?.click();
  };

  const itemsFor = (e: FileEntry): ContextMenuItem[] =>
    e.dir
      ? [
          { label: "Open folder location", icon: <FolderOpen size={14} />, onSelect: () => reveal(e.path) },
          { label: "Upload files here", icon: <Upload size={14} />, onSelect: () => pickFiles(e.path) },
          { divider: true, label: "" },
          { label: "Copy relative path", icon: <Copy size={14} />, onSelect: () => copyPath(e.path) },
        ]
      : [
          { label: "Open", icon: <FileText size={14} />, onSelect: () => void openFile(e.path) },
          { label: "Open file location", icon: <FolderOpen size={14} />, onSelect: () => reveal(e.path) },
          { divider: true, label: "" },
          { label: "Copy relative path", icon: <Copy size={14} />, onSelect: () => copyPath(e.path) },
          { label: "Mention in Claude", icon: <AtSign size={14} />, onSelect: () => mention(e.path) },
        ];

  const onMenu = (ev: MouseEvent | KeyboardEvent, e: FileEntry) => menu.openFor(ev, itemsFor(e), e.path);

  const drag = {
    onDragEnter: (e: React.DragEvent) => {
      if (!isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      depth.current += 1;
      setDragFolder(folderAt(e.target));
    },
    onDragOver: (e: React.DragEvent) => {
      if (!isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      const f = folderAt(e.target);
      setDragFolder((cur) => (cur === f ? cur : f));
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!isFileDrag(e.dataTransfer)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragFolder(null);
    },
    onDrop: (e: React.DragEvent) => {
      if (!isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      depth.current = 0;
      setDragFolder(null);
      const target = folderAt(e.target);
      const sources = captureDrop(e.dataTransfer);
      void expandDrop(sources).then(({ files, skipped }) => upload(target, files, skipped));
    },
  };

  return (
    <div className="view files-view" {...drag}>
      <PageHeader
        title="Files"
        actions={
          <>
            <form
              className="row files-search"
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                setQuery(q.trim());
              }}
            >
              <Search size={13} aria-hidden />
              <input ref={searchBox} className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the workspace (Enter)" aria-label="Search the workspace" />
              {query && (
                <button type="button" className="btn ghost icon sm" onClick={() => (setQ(""), setQuery(""))} aria-label="Clear search" title="Clear search">
                  <X size={13} />
                </button>
              )}
            </form>
            <div className="grow" />
            <button type="button" className="btn" onClick={() => pickFiles(folder)} title={`Upload files to ${folder || "the workspace folder"}. You can also drag files onto a folder.`}>
              <Upload size={14} /> Upload files…
            </button>
            <button
              type="button"
              className="btn ghost icon"
              onClick={() => void queryClient.invalidateQueries({ queryKey: ["tree", slug] })}
              aria-label="Refresh the file list"
              title="Refresh the file list"
            >
              <RefreshCw size={14} />
            </button>
            <button type="button" className="btn ghost icon" onClick={() => reveal("")} aria-label="Open the workspace folder" title="Open the workspace folder in the file manager">
              <FolderOpen size={14} />
            </button>
            {open && (
              <button type="button" className="btn" onClick={() => mention(open)} title="Type an @mention of this file into Claude's prompt">
                <AtSign size={14} /> Mention in Claude
              </button>
            )}
          </>
        }
      />
      <SplitView id="files" className="files-split" defaultWidth={300}>
        <div className="files-side" data-drop-folder="" data-scroll-2d>
          {query ? (
            <>
              <p className="hint files-hits-note" role="status">
                {isFetching ? "Searching…" : error ? errorText(error) : `${count(results?.hits.length ?? 0)}${results?.truncated ? " (first ones)" : ""} · ${results?.engine ?? ""}`}
              </p>
              {!!results?.hits.length && (
                <PickList label="Search results" className="files-hits">
                  {results.hits.map((h, i) => (
                    <li key={i}>
                      <button type="button" className="pick list-item files-hit" onClick={() => void openFile(h.path.replace(/\\/g, "/"), h.line)}>
                        <span className="mono truncate">
                          {h.path}:{h.line}
                        </span>
                        <span className="muted mono truncate">{h.text.trim()}</span>
                      </button>
                    </li>
                  ))}
                </PickList>
              )}
            </>
          ) : (
            <FileTree
              slug={slug}
              open={open}
              expanded={expanded}
              dropTarget={dragFolder}
              onToggle={toggle}
              onOpen={(p) => void openFile(p)}
              onSelectFolder={setFolder}
              onMenu={onMenu}
            />
          )}
        </div>
        <div className="files-main">
          {!open ? (
            <EmptyState
              icon={<FileText size={22} />}
              title="No file open"
              body="Pick a file in the list, search the workspace, or use Upload files to add some."
              action={{ label: "Search the workspace", onClick: () => searchBox.current?.focus() }}
            />
          ) : (
            <FileViewer
              key={open}
              slug={slug}
              path={open}
              line={line}
              jump={jump}
              wrap={wrap}
              onWrap={setWrap}
              onDirty={onDirty}
              handle={handle}
              onReveal={reveal}
              onClose={() => void closeFile()}
            />
          )}
        </div>
      </SplitView>
      {dragFolder !== null && (
        <div className="files-drop" aria-live="polite">
          <div className="files-drop-card">
            <Upload size={20} aria-hidden />
            <span>Drop files to add them to {dragFolder || "the workspace folder"}</span>
          </div>
        </div>
      )}
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        aria-hidden
        tabIndex={-1}
        data-testid="file-picker"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []).map((file) => ({ file, rel: file.name }));
          e.currentTarget.value = "";
          void upload(pickFolder.current, files);
        }}
      />
      {menu.element}
      <ChoiceDialog />
    </div>
  );
}
