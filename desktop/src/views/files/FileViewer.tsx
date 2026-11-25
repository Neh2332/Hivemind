import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, FileQuestion, FolderOpen, Lock, Maximize, Minus, Plus, RefreshCw, WrapText, X } from "lucide-react";
import { type MutableRefObject, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Markdown } from "@/components/Markdown";
import { api, ApiError, ws } from "@/lib/api";
import { formatSize, isSvg, KIND_LABEL, languageOf } from "@/lib/fileKinds";
import { queryClient } from "@/lib/queries";
import { errorText, toast } from "@/lib/toast";
import type { FileInfo, FileWriteResult } from "@/lib/types";
import { choose } from "./ChoiceDialog";
import { CodeEditor } from "./CodeEditor";

export interface ViewerHandle {
  save: () => Promise<boolean>;
}

interface Props {
  slug: string;
  path: string;
  line: number | null;
  jump: number;
  wrap: boolean;
  onWrap: (wrap: boolean) => void;
  onDirty: (dirty: boolean) => void;
  handle: MutableRefObject<ViewerHandle | null>;
  onReveal: (path: string) => void;
  onClose: () => void;
}

type Mode = "read" | "edit" | "preview" | "source";

const ZOOMS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];

export function useFileInfo(slug: string, path: string) {
  return useQuery({
    queryKey: ["file", slug, path],
    queryFn: () => api().get<FileInfo>(`${ws(slug)}/files/read?path=${encodeURIComponent(path)}`),
    staleTime: 0,
    retry: false,
  });
}

export function useBlobUrl(slug: string, path: string, version: string, enabled: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ url: string | null; error: unknown; loading: boolean }>({ url: null, error: null, loading: enabled });
  useEffect(() => {
    if (!enabled) return;
    let url: string | null = null;
    let cancelled = false;
    setState({ url: null, error: null, loading: true });
    api()
      .blob(`${ws(slug)}/files/raw?path=${encodeURIComponent(path)}`)
      .then((blob) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setState({ url, error: null, loading: false });
      })
      .catch((error) => {
        if (!cancelled) setState({ url: null, error, loading: false });
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [slug, path, version, enabled, attempt]);
  return { ...state, retry: () => setAttempt((a) => a + 1) };
}

function problem(e: unknown): { title: string; detail: string } {
  const detail = errorText(e);
  if (!(e instanceof ApiError)) return { title: "Could not open this file", detail };
  if (e.status === 0) return { title: "Hivemind's local server is not reachable", detail };
  if (e.status === 404) return { title: "This file no longer exists", detail: "It may have been moved, renamed or deleted." };
  if (e.status === 409) return { title: "The file could not be read", detail };
  if (e.status === 413) return { title: "This file is too large to preview", detail };
  if (e.status === 415) return { title: "This file can't be previewed", detail };
  if (e.status === 422) return { title: "Hivemind won't open this path", detail };
  return { title: "Could not open this file", detail };
}

export function ErrorCard({ error, onRetry, children }: { error: unknown; onRetry: () => void; children?: ReactNode }) {
  const p = problem(error);
  return (
    <div className="fv-center">
      <div className="fv-card" role="alert">
        <AlertTriangle size={22} color="var(--danger)" aria-hidden />
        <h2>{p.title}</h2>
        <p className="selectable">{p.detail}</p>
        <div className="row fv-card-actions">
          <button type="button" className="btn" onClick={onRetry}>
            <RefreshCw size={13} /> Retry
          </button>
          {children}
        </div>
      </div>
    </div>
  );
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([id, text]) => (
        <button key={id} type="button" className={value === id ? "active" : ""} aria-pressed={value === id} onClick={() => onChange(id)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function CodeView({ text, line, jump, wrap }: { text: string; line: number | null; jump: number; wrap: boolean }) {
  const rows = useMemo(() => text.split("\n"), [text]);
  const target = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    target.current?.scrollIntoView?.({ block: "center" });
  }, [line, jump]);
  return (
    <div className="fv-code-scroll" role="region" aria-label="File contents" tabIndex={0} data-scroll-2d>
      <pre className={`fv-code selectable ${wrap ? "wrap" : ""}`}>
        {rows.map((l, i) => (
          <div key={i} ref={line === i + 1 ? target : undefined} className={`fv-line ${line === i + 1 ? "hit" : ""}`}>
            <span className="fv-ln" aria-hidden>
              {i + 1}
            </span>
            <span className="fv-lt">{l || " "}</span>
          </div>
        ))}
      </pre>
    </div>
  );
}

function ImageView({ slug, info, onReveal }: { slug: string; info: FileInfo; onReveal: () => void }) {
  const blob = useBlobUrl(slug, info.path, info.mtime_ns, true);
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [broken, setBroken] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  const current = () => (zoom === "fit" ? (img.current && dims?.w ? img.current.clientWidth / dims.w : 1) : zoom);
  const step = (dir: 1 | -1) => {
    const z = current();
    const next = dir > 0 ? ZOOMS.find((v) => v > z + 0.001) : [...ZOOMS].reverse().find((v) => v < z - 0.001);
    setZoom(next ?? (dir > 0 ? ZOOMS[ZOOMS.length - 1] : ZOOMS[0]));
  };
  if (blob.error) return <ErrorCard error={blob.error} onRetry={blob.retry} />;
  return (
    <div className="fv-media">
      <div className="fv-subbar">
        <button type="button" className={`btn sm ${zoom === "fit" ? "primary" : ""}`} onClick={() => setZoom("fit")} aria-pressed={zoom === "fit"} title="Fit the image in the window">
          <Maximize size={13} /> Fit
        </button>
        <button type="button" className={`btn sm ${zoom === 1 ? "primary" : ""}`} onClick={() => setZoom(1)} aria-pressed={zoom === 1} title="Actual size">
          100%
        </button>
        <button type="button" className="btn ghost icon sm" onClick={() => step(-1)} aria-label="Zoom out" title="Zoom out">
          <Minus size={13} />
        </button>
        <span className="hint fv-zoom">{zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`}</span>
        <button type="button" className="btn ghost icon sm" onClick={() => step(1)} aria-label="Zoom in" title="Zoom in">
          <Plus size={13} />
        </button>
        <div className="grow" />
        {dims && (
          <span className="hint">
            {dims.w} x {dims.h} px
          </span>
        )}
      </div>
      <div className={`fv-stage checker ${zoom === "fit" ? "fit" : ""}`}>
        {broken ? (
          <div className="fv-card">
            <FileQuestion size={22} className="muted" aria-hidden />
            <h2>This image can't be shown here</h2>
            <p>The system web view doesn't support this image format ({info.mime}).</p>
            <button type="button" className="btn" onClick={onReveal}>
              <FolderOpen size={13} /> Open file location
            </button>
          </div>
        ) : blob.url ? (
          <img
            ref={img}
            src={blob.url}
            alt={info.name}
            draggable={false}
            onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setBroken(true)}
            style={zoom === "fit" ? undefined : { width: dims ? dims.w * zoom : undefined, maxWidth: "none", maxHeight: "none" }}
          />
        ) : (
          <span className="hint">Loading…</span>
        )}
      </div>
    </div>
  );
}

function MediaView({ slug, info }: { slug: string; info: FileInfo }) {
  const blob = useBlobUrl(slug, info.path, info.mtime_ns, true);
  if (blob.error) return <ErrorCard error={blob.error} onRetry={blob.retry} />;
  if (!blob.url) return <div className="fv-center hint">Loading…</div>;
  if (info.kind === "pdf") return <iframe className="fv-frame" src={blob.url} title={`PDF preview of ${info.name}`} />;
  if (info.kind === "audio")
    return (
      <div className="fv-center">
        <audio controls src={blob.url} aria-label={`Audio player for ${info.name}`} />
      </div>
    );
  return (
    <div className="fv-center fv-video">
      <video controls src={blob.url} aria-label={`Video player for ${info.name}`} />
    </div>
  );
}

function BinaryCard({ info, onReveal }: { info: FileInfo; onReveal: () => void }) {
  return (
    <div className="fv-center">
      <div className="fv-card">
        <FileQuestion size={22} className="muted" aria-hidden />
        <h2 className="selectable">{info.name}</h2>
        <dl className="fv-facts">
          <dt>Size</dt>
          <dd>{formatSize(info.size)}</dd>
          <dt>Type</dt>
          <dd>{info.mime || "Unknown"}</dd>
        </dl>
        <p>{info.note || "Hivemind can't show this kind of file."} Hivemind doesn't run files. Open the folder to use it with another app.</p>
        <button type="button" className="btn" onClick={onReveal}>
          <FolderOpen size={13} /> Open file location
        </button>
      </div>
    </div>
  );
}

export function FileViewer({ slug, path, line, jump, wrap, onWrap, onDirty, handle, onReveal, onClose }: Props) {
  const { data: info, error, refetch, isLoading } = useFileInfo(slug, path);
  const [loaded, setLoaded] = useState<{ text: string; mtime: string } | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<Mode | null>(null);

  const base = loaded ?? (info ? { text: info.text, mtime: info.mtime_ns } : null);
  const dirty = draft !== null && base !== null && draft !== base.text;
  const text = draft ?? base?.text ?? "";
  const canEdit = !!info && info.editable && info.writable;
  const svg = !!info && info.kind === "image" && isSvg(info.name);
  const textual = !!info && (info.kind === "text" || info.kind === "markdown" || svg);

  useEffect(() => {
    if (!info || dirty) return;
    setLoaded({ text: info.text, mtime: info.mtime_ns });
    setDraft(null);
  }, [info]);

  const effective: Mode = mode ?? (info?.kind === "markdown" || svg ? "preview" : canEdit ? "edit" : "read");
  const showMode: Mode = !canEdit && effective === "edit" ? (info?.kind === "text" ? "read" : "source") : effective;

  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  const save = useCallback(
    async (overwrite = false): Promise<boolean> => {
      if (!info || !base || draft === null || draft === base.text) return true;
      const body = draft;
      setSaving(true);
      try {
        const res = await api().post<FileWriteResult>(`${ws(slug)}/files/write`, { path, text: body, mtime_ns: base.mtime, overwrite });
        setLoaded({ text: body, mtime: res.mtime_ns });
        setDraft((d) => (d === body ? null : d));
        queryClient.setQueryData<FileInfo>(["file", slug, path], (old) => (old ? { ...old, text: body, size: res.size, mtime_ns: res.mtime_ns } : old));
        void queryClient.invalidateQueries({ queryKey: ["search", slug] });
        void queryClient.invalidateQueries({ queryKey: ["git", slug] });
        toast("success", `Saved ${info.name}`, undefined, 2500);
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409 && /changed on disk/i.test(e.detail) && !overwrite) {
          setSaving(false);
          const answer = await choose<"cancel" | "reload" | "overwrite">({
            title: "This file changed on disk",
            body: `${path} was changed outside this editor after you opened it.\nOverwrite it with your version, reload the version on disk (your edits are lost), or cancel and keep editing.`,
            tone: "warning",
            choices: [
              { id: "cancel", label: "Cancel" },
              { id: "reload", label: "Reload", tone: "danger" },
              { id: "overwrite", label: "Overwrite", tone: "primary" },
            ],
          });
          if (answer === "overwrite") return save(true);
          if (answer === "reload") {
            const fresh = await refetch();
            if (fresh.data) setLoaded({ text: fresh.data.text, mtime: fresh.data.mtime_ns });
            setDraft(null);
            return true;
          }
          return false;
        }
        toast("error", `Could not save ${info.name}`, errorText(e));
        return false;
      } finally {
        setSaving(false);
      }
    },
    [info, base, draft, slug, path, refetch],
  );

  useEffect(() => {
    handle.current = { save: () => save(false) };
    return () => {
      handle.current = null;
    };
  }, [handle, save]);

  const revert = async () => {
    if (!dirty) return;
    const answer = await choose<"keep" | "revert">({
      title: "Revert your changes?",
      body: `Your unsaved changes to ${path} will be lost.`,
      tone: "warning",
      choices: [
        { id: "keep", label: "Keep editing" },
        { id: "revert", label: "Revert", tone: "danger" },
      ],
    });
    if (answer === "revert") setDraft(null);
  };

  const reveal = () => onReveal(path);

  const openInEditor = async () => {
    try {
      const res = await api().post<{ message: string }>(`${ws(slug)}/files/open-editor?path=${encodeURIComponent(path)}`);
      toast("success", res.message, undefined, 2500);
    } catch (e) {
      toast("error", "Could not open the editor", errorText(e));
    }
  };

  const header = (
    <div className="fv-bar">
      <span className="mono truncate fv-path selectable" title={path}>
        {path}
      </span>
      {info && <span className="badge">{textual && info.kind !== "markdown" && !svg ? languageOf(info.name) : svg ? "SVG" : KIND_LABEL[info.kind]}</span>}
      {info && <span className="hint">{formatSize(info.size)}</span>}
      {info && textual && <span className="hint">{info.eol === "crlf" ? "CRLF" : "LF"}</span>}
      {dirty && <span className="badge warning">● Modified</span>}
      <div className="grow" />
      {info && info.kind === "text" && canEdit && (
        <Seg label="Editing" value={showMode === "edit" ? "edit" : "read"} options={[["read", "Read-only"], ["edit", "Edit"]]} onChange={(m) => setMode(m)} />
      )}
      {info && (info.kind === "markdown" || svg) && (
        <Seg<Mode>
          label="View"
          value={showMode}
          options={canEdit ? [["preview", "Preview"], ["source", "Source"], ["edit", "Edit"]] : [["preview", "Preview"], ["source", "Source"]]}
          onChange={(m) => setMode(m)}
        />
      )}
      {info && textual && showMode !== "preview" && (
        <button type="button" className={`btn ghost sm ${wrap ? "on" : ""}`} aria-pressed={wrap} onClick={() => onWrap(!wrap)} title={wrap ? "Turn off line wrapping" : "Wrap long lines"}>
          <WrapText size={13} /> Wrap
        </button>
      )}
      <button type="button" className="btn ghost sm" onClick={() => void openInEditor()} title="Open this file in your editor">
        Open in editor
      </button>
      <button type="button" className="btn ghost icon sm" onClick={reveal} aria-label="Open file location" title="Open file location">
        <FolderOpen size={14} />
      </button>
      <button type="button" className="btn ghost icon sm" onClick={onClose} aria-label="Close file" title="Close file">
        <X size={14} />
      </button>
    </div>
  );

  let body: ReactNode;
  if (isLoading) body = <div className="fv-center hint">Loading…</div>;
  else if (error || !info) body = <ErrorCard error={error} onRetry={() => void refetch()} />;
  else if (info.kind === "binary") body = <BinaryCard info={info} onReveal={reveal} />;
  else if (info.kind === "pdf" || info.kind === "audio" || info.kind === "video") body = <MediaView slug={slug} info={info} />;
  else if (info.kind === "image" && (!svg || showMode === "preview")) body = <ImageView key={info.mtime_ns} slug={slug} info={info} onReveal={reveal} />;
  else if (info.kind === "markdown" && showMode === "preview") body = <div className="fv-md-scroll"><Markdown text={text} className="fv-markdown" /></div>;
  else if (showMode === "edit" && canEdit)
    body = (
      <CodeEditor
        value={text}
        onChange={(v) => setDraft(v)}
        onSave={() => void save(false)}
        onRevert={() => void revert()}
        dirty={dirty}
        saving={saving}
        eol={info.eol}
        wrap={wrap}
        label={`Edit ${info.name}`}
        line={line}
        jump={jump}
      />
    );
  else body = <CodeView text={text} line={line} jump={jump} wrap={wrap} />;

  const banner =
    info && textual && !canEdit ? (
      <div className="fv-banner" role="note">
        <Lock size={13} aria-hidden />
        <span>
          Read-only. {info.note || (info.editable && !info.writable ? "Hivemind does not edit files inside .git or .hivemind." : "This file can't be edited here.")}
        </span>
      </div>
    ) : info?.note && info.kind !== "binary" ? (
      <div className="fv-banner" role="note">
        <span>{info.note}</span>
      </div>
    ) : null;

  return (
    <div className="fv">
      {header}
      {banner}
      <div className="fv-body">{body}</div>
    </div>
  );
}
