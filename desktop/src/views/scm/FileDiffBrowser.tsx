import { useQuery } from "@tanstack/react-query";
import { FileCode2 } from "lucide-react";
import { useEffect, useState } from "react";
import { DiffView } from "@/components/DiffView";
import { SplitView } from "@/components/SplitView";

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

export function splitUnifiedDiff(diff: string): Map<string, string> {
  const out = new Map<string, string>();
  let current = "";
  let buf: string[] = [];
  const flush = () => {
    if (current) out.set(current, buf.join("\n"));
  };
  for (const line of diff.split("\n")) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (m) {
      flush();
      current = m[2];
      buf = [line];
    } else buf.push(line);
  }
  flush();
  return out;
}

export function FileDiffBrowser({ files, queryKey, load, header, empty = "No file changes." }: Props) {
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
        <div className="hint" style={{ padding: "6px 10px" }}>
          {files.length} file{files.length === 1 ? "" : "s"} · <span style={{ color: "var(--success)" }}>+{added}</span>{" "}
          <span style={{ color: "var(--danger)" }}>-{removed}</span>
        </div>
        {files.map((f) => (
          <div key={f.path} className={`list-item ${file === f.path ? "active" : ""}`} onClick={() => setFile(f.path)} title={f.path} style={{ padding: "4px 10px" }}>
            <FileCode2 size={13} className="muted" />
            <span className="truncate grow mono" style={{ fontSize: 12, direction: "rtl", textAlign: "left" }}>
              {f.path}
            </span>
            <span className="diffstat">
              {f.binary ? (
                <span className="muted">bin</span>
              ) : (
                <>
                  <span className="add">+{f.added}</span> <span className="del">-{f.removed}</span>
                </>
              )}
            </span>
          </div>
        ))}
        {files.length === 0 && <div className="muted pad">{empty}</div>}
      </div>
      <div className="fdb-diff">
        {!file ? <div className="empty">{empty}</div> : isFetching && data === undefined ? <div className="spinner" style={{ margin: 16 }} /> : <DiffView diff={data ?? ""} />}
      </div>
    </SplitView>
  );
}
