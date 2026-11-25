import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, File, FileCode, FileImage, FileText, Folder, FolderOpen } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, type MouseEvent, useRef } from "react";
import { contextKey } from "@/components/ContextMenu";
import { api, ws } from "@/lib/api";
import { useRoving } from "@/lib/roving";
import { kindOf, parentOf } from "@/lib/fileKinds";
import { errorText } from "@/lib/toast";
import type { FileEntry } from "@/lib/types";

export interface TreeProps {
  slug: string;
  open: string | null;
  expanded: Set<string>;
  dropTarget: string | null;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
  onSelectFolder: (path: string) => void;
  onMenu: (e: MouseEvent | KeyboardEvent, entry: FileEntry) => void;
}

export const useTree = (slug: string, path: string) =>
  useQuery({
    queryKey: ["tree", slug, path],
    queryFn: () => api().get<{ path: string; entries: FileEntry[] }>(`${ws(slug)}/files/tree?path=${encodeURIComponent(path)}`),
  });

function FileIcon({ name }: { name: string }) {
  const kind = kindOf(name);
  if (kind === "image") return <FileImage size={13} className="muted" aria-hidden />;
  if (kind === "markdown") return <FileText size={13} className="muted" aria-hidden />;
  if (/\.(tsx?|jsx?|py|rs|go|java|c|cpp|cs|rb|php|sh|ps1|css|html|json|ya?ml|toml)$/i.test(name)) return <FileCode size={13} className="muted" aria-hidden />;
  return <File size={13} className="muted" aria-hidden />;
}

const indent = (depth: number) => ({ "--depth": depth }) as CSSProperties;

function Branch({ path, depth, ...p }: TreeProps & { path: string; depth: number }) {
  const { data, error, isLoading } = useTree(p.slug, path);
  if (isLoading)
    return (
      <div className="tree-note" style={indent(depth)} aria-busy="true">
        Loading…
      </div>
    );
  if (error)
    return (
      <div className="tree-note" style={indent(depth)} role="alert">
        {errorText(error)}
      </div>
    );
  if (!data?.entries.length)
    return depth ? (
      <div className="tree-note" style={indent(depth)}>
        Empty folder
      </div>
    ) : null;
  return (
    <>
      {data.entries.map((e) => {
        const isOpen = e.dir && p.expanded.has(e.path);
        const dropFolder = e.dir ? e.path : parentOf(e.path);
        const activate = () => {
          if (e.dir) {
            p.onToggle(e.path);
            p.onSelectFolder(e.path);
          } else p.onOpen(e.path);
        };
        const onKey = (k: KeyboardEvent<HTMLDivElement>) => {
          if (k.target !== k.currentTarget) return;
          if (contextKey(k)) p.onMenu(k, e);
          else if (k.key === "Enter" || k.key === " ") activate();
          else if (k.key === "ArrowRight" && e.dir && !isOpen) p.onToggle(e.path);
          else if (k.key === "ArrowRight" && e.dir) k.currentTarget.parentElement?.querySelector<HTMLElement>(':scope > [role="group"] [role="treeitem"]')?.focus();
          else if (k.key === "ArrowLeft" && e.dir && isOpen) p.onToggle(e.path);
          else if (k.key === "ArrowLeft" && depth > 0) (k.currentTarget.parentElement?.closest('[role="group"]')?.previousElementSibling as HTMLElement | null)?.focus();
          else return;
          k.preventDefault();
          k.stopPropagation();
        };
        return (
          <div key={e.path} role="none">
            <div
              role="treeitem"
              aria-level={depth + 1}
              aria-expanded={e.dir ? isOpen : undefined}
              aria-selected={p.open === e.path}
              tabIndex={depth === 0 && e === data.entries[0] ? 0 : -1}
              className={`tree-row ${p.open === e.path ? "active" : ""} ${p.dropTarget === e.path && e.dir ? "drop-target" : ""}`}
              style={indent(depth)}
              data-drop-folder={dropFolder}
              data-path={e.path}
              title={e.path}
              onClick={activate}
              onKeyDown={onKey}
              onContextMenu={(m) => p.onMenu(m, e)}
            >
              {e.dir ? isOpen ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden /> : <span className="tree-spacer" />}
              {e.dir ? isOpen ? <FolderOpen size={13} className="tree-folder" aria-hidden /> : <Folder size={13} className="tree-folder" aria-hidden /> : <FileIcon name={e.name} />}
              <span className="truncate">{e.name}</span>
            </div>
            {isOpen && (
              <div role="group">
                <Branch {...p} path={e.path} depth={depth + 1} />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

export function FileTree(props: TreeProps) {
  const { data, isLoading } = useTree(props.slug, "");
  const ref = useRef<HTMLDivElement>(null);
  const { onKeyDown } = useRoving(ref, { orientation: "vertical", selector: '[role="treeitem"]', loop: false });
  return (
    <>
      <div ref={ref} className={`file-tree ${props.dropTarget === "" ? "drop-target" : ""}`} role="tree" aria-label="Workspace files" data-drop-folder="" onKeyDown={onKeyDown}>
        <Branch {...props} path="" depth={0} />
      </div>
      {!isLoading && data && !data.entries.length && <p className="tree-empty muted">This workspace has no files yet. Use Upload files, or drop files here, to add them.</p>}
    </>
  );
}
