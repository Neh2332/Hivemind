import { useQuery } from "@tanstack/react-query";
import { FileCode2 } from "lucide-react";
import { useEffect, useState } from "react";
import { DiffView } from "@/components/DiffView";
import { SplitView } from "@/components/SplitView";
import { useApp } from "@/store";
import { Loading } from "@/components/LoadState";
import { PickList } from "@/components/PickList";

export interface FileStat {
  path: string;
  added: number;
  removed: number;
  binary?: boolean;
}

interface Props {
  files: FileStat[];
  queryKey: unknown[];
  load: (path: string) => Promise<string>;
  header?: React.ReactNode;
  empty?: string;
}

const DIFF_HEADER = /^diff --git (?:"a\/.*?"|a\/.+?) (?:"b\/(.*)"|b\/(.+))$/;
const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

export function unquoteGitPath(quoted: string): string {
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let i = 0; i < quoted.length; ) {
    const octal = /^[0-7]{3}/.exec(quoted.slice(i + 1, i + 4));
    if (quoted[i] === "\\" && octal) {
      bytes.push(Number.parseInt(octal[0], 8) & 255);
      i += 4;
    } else if (quoted[i] === "\\" && quoted[i + 1] in C_ESCAPES) {
      bytes.push(C_ESCAPES[quoted[i + 1]]);
      i += 2;
    } else {
      const point = String.fromCodePoint(quoted.codePointAt(i) as number);
      bytes.push(...encoder.encode(point));
      i += point.length;
    }
  }
  return new TextDecoder().decode(Uint8Array.from(bytes));
}

export function splitUnifiedDiff(diff: string): Map<string, string> {
  const out = new Map<string, string>();
  let current = "";
  let buf: string[] = [];
  const flush = () => {
    if (current) out.set(current, buf.join("\n"));
  };
  for (const line of diff.split("\n")) {
    const m = DIFF_HEADER.exec(line);
    if (m) {
      flush();
      current = m[1] !== undefined ? unquoteGitPath(m[1]) : m[2];
      buf = [line];
    } else buf.push(line);
  }
  flush();
  return out;
}

function Stat({ added, removed }: { added: number; removed: number }) {
  return (
    <>
      <span className="add" aria-hidden="true">
        +{added}
      </span>{" "}
      <span className="del" aria-hidden="true">
        -{removed}
      </span>
      <span className="sr-only">
        {added} added, {removed} removed
      </span>
    </>
  );
}

export function FileDiffBrowser({ files, queryKey, load, header, empty = "No file changes." }: Props) {
  const diffStyle = useApp((s) => s.diffStyle);
  const setDiffStyle = useApp((s) => s.setDiffStyle);
  const [file, setFile] = useState<string | null>(files[0]?.path ?? null);
  useEffect(() => {
    if (!file || !files.some((f) => f.path === file)) setFile(files[0]?.path ?? null);
  }, [files, file]);
  const { data, isFetching } = useQuery({
    queryKey: [...queryKey, file],
    queryFn: () => load(file!),
    enabled: !!file,
  });
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);

  return (
    <SplitView id="scm.files" className="fdb" defaultWidth={280} min={160}>
      <div className="fdb-files">
        {header}
        <p className="hint fdb-total">
          {files.length} file{files.length === 1 ? "" : "s"} · <Stat added={added} removed={removed} />
        </p>
        <div className="fdb-style" role="group" aria-label="Diff layout">
          <button type="button" className="btn ghost sm" aria-pressed={diffStyle === "split"} onClick={() => setDiffStyle("split")}>
            Side by side
          </button>
          <button type="button" className="btn ghost sm" aria-pressed={diffStyle === "unified"} onClick={() => setDiffStyle("unified")}>
            Unified
          </button>
        </div>
        {files.length > 0 && (
          <PickList label="Changed files">
            {files.map((f) => (
              <li key={f.path}>
                <button type="button" className={`pick list-item fdb-file ${file === f.path ? "active" : ""}`} aria-current={file === f.path || undefined} onClick={() => setFile(f.path)} title={f.path}>
                  <FileCode2 size={13} className="muted" />
                  <span className="truncate grow mono fdb-path">{f.path}</span>
                  <span className="diffstat">{f.binary ? <span className="muted">Binary</span> : <Stat added={f.added} removed={f.removed} />}</span>
                </button>
              </li>
            ))}
          </PickList>
        )}
        {files.length === 0 && <p className="muted pad">{empty}</p>}
      </div>
      <div className="fdb-diff">
        {!file ? <p className="scm-hint">{empty}</p> : isFetching && data === undefined ? <Loading what="the diff" /> : <DiffView diff={data ?? ""} />}
      </div>
    </SplitView>
  );
}
