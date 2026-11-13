import { api, ApiError, ws } from "@/lib/api";
import { formatSize, joinPath, MAX_UPLOAD, parentOf, safeRelative } from "@/lib/fileKinds";
import { queryClient } from "@/lib/queries";
import { errorText, toast, useToasts } from "@/lib/toast";
import { choose } from "./ChoiceDialog";

export interface Picked {
  file: File;
  rel: string;
}

type Source = { entry: FileSystemEntry } | { file: File };

export function isFileDrag(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  return Array.from(dt.types ?? []).includes("Files");
}

export function captureDrop(dt: DataTransfer): Source[] {
  const out: Source[] = [];
  const items = Array.from(dt.items ?? []).filter((i) => i.kind === "file");
  for (const item of items) {
    const entry = typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null;
    if (entry) out.push({ entry });
    else {
      const file = item.getAsFile();
      if (file) out.push({ file });
    }
  }
  if (!out.length) for (const file of Array.from(dt.files ?? [])) out.push({ file });
  return out;
}

function fileOf(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

function readBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

async function walk(entry: FileSystemEntry, prefix: string, out: Picked[], skipped: string[]): Promise<void> {
  const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isFile) {
    try {
      out.push({ file: await fileOf(entry as FileSystemFileEntry), rel });
    } catch {
      skipped.push(`${rel}: could not be read`);
    }
    return;
  }
  if (!entry.isDirectory) return;
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  for (;;) {
    let batch: FileSystemEntry[];
    try {
      batch = await readBatch(reader);
    } catch {
      skipped.push(`${rel}: the folder could not be read`);
      return;
    }
    if (!batch.length) return;
    for (const child of batch) await walk(child, rel, out, skipped);
  }
}

export async function expandDrop(sources: Source[]): Promise<{ files: Picked[]; skipped: string[] }> {
  const files: Picked[] = [];
  const skipped: string[] = [];
  for (const s of sources) {
    if ("entry" in s) await walk(s.entry, "", files, skipped);
    else files.push({ file: s.file, rel: s.file.name });
  }
  return { files, skipped };
}

type Conflict = "replace" | "replace-all" | "skip" | "skip-all";

let busy = false;

function startProgress(total: number): { update: (n: number, name: string) => void; done: () => void } {
  const store = useToasts.getState();
  store.push({ kind: "info", title: `Uploading 1 of ${total}`, body: "" }, 0);
  const id = useToasts.getState().toasts[useToasts.getState().toasts.length - 1]?.id;
  return {
    update: (n, name) =>
      useToasts.setState((s) => ({ toasts: s.toasts.map((t) => (t.id === id ? { ...t, title: `Uploading ${n} of ${total}`, body: name } : t)) })),
    done: () => id !== undefined && useToasts.getState().dismiss(id),
  };
}

export interface UploadOutcome {
  uploaded: string[];
  skipped: string[];
  failed: string[];
}

export async function uploadFiles(slug: string, folder: string, picked: Picked[], preSkipped: string[] = []): Promise<UploadOutcome> {
  const outcome: UploadOutcome = { uploaded: [], skipped: [...preSkipped], failed: [] };
  if (busy) {
    toast("warning", "An upload is already running", "Wait for it to finish, then drop the files again.");
    return outcome;
  }
  const where = folder || "the workspace folder";
  const queue: { file: File; path: string }[] = [];
  const tooBig: string[] = [];
  for (const p of picked) {
    const rel = safeRelative(p.rel);
    if (!rel) {
      outcome.skipped.push(`${p.rel}: the name is not allowed`);
      continue;
    }
    if (p.file.size > MAX_UPLOAD) {
      tooBig.push(`${rel} (${formatSize(p.file.size)})`);
      continue;
    }
    queue.push({ file: p.file, path: joinPath(folder, rel) });
  }
  if (tooBig.length) {
    toast("error", tooBig.length === 1 ? "That file is larger than 50 MB" : `${tooBig.length} files are larger than 50 MB`, `${tooBig.slice(0, 6).join("\n")}${tooBig.length > 6 ? "\n…" : ""}\nFiles over 50 MB are not uploaded.`);
    outcome.skipped.push(...tooBig.map((t) => `${t}: larger than 50 MB`));
  }
  if (!queue.length) {
    if (outcome.skipped.length && !tooBig.length) toast("warning", "Nothing was uploaded", outcome.skipped.slice(0, 6).join("\n"));
    return outcome;
  }
  busy = true;
  const progress = startProgress(queue.length);
  let always: "replace" | "skip" | null = null;
  const base = `${ws(slug)}/files/upload`;
  const folders = new Set<string>([folder]);
  try {
    for (let i = 0; i < queue.length; i++) {
      const { file, path } = queue[i];
      progress.update(i + 1, path);
      const send = (overwrite: boolean) => api().upload(`${base}?path=${encodeURIComponent(path)}&overwrite=${overwrite}`, file);
      try {
        await send(always === "replace");
        outcome.uploaded.push(path);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409 && /already exists/i.test(e.detail) && !/folder/i.test(e.detail))) {
          outcome.failed.push(`${path}: ${errorText(e)}`);
          continue;
        }
        let answer: Conflict | null = always === "skip" ? "skip" : null;
        if (!answer) {
          answer =
            (await choose<Conflict>({
              title: "Replace the existing file?",
              body: `${path} already exists in ${where}.\nReplace it with the file you dropped, or skip it?`,
              tone: "warning",
              choices: [
                { id: "skip-all", label: "Skip all" },
                { id: "replace-all", label: "Replace all", tone: "danger" },
                { id: "replace", label: "Replace", tone: "danger" },
                { id: "skip", label: "Skip", tone: "primary" },
              ],
            })) ?? "skip";
        }
        if (answer === "replace-all") always = "replace";
        if (answer === "skip-all") always = "skip";
        if (answer === "skip" || answer === "skip-all") {
          outcome.skipped.push(`${path}: already exists`);
          continue;
        }
        try {
          await send(true);
          outcome.uploaded.push(path);
        } catch (e2) {
          outcome.failed.push(`${path}: ${errorText(e2)}`);
        }
      }
    }
  } finally {
    busy = false;
    progress.done();
  }
  for (const p of outcome.uploaded) {
    let dir = parentOf(p);
    for (;;) {
      folders.add(dir);
      if (!dir || dir === folder) break;
      dir = parentOf(dir);
    }
    void queryClient.invalidateQueries({ queryKey: ["file", slug, p] });
  }
  for (const f of folders) void queryClient.invalidateQueries({ queryKey: ["tree", slug, f] });
  void queryClient.invalidateQueries({ queryKey: ["git", slug] });
  report(outcome, where);
  return outcome;
}

function report(o: UploadOutcome, where: string): void {
  const n = o.uploaded.length;
  const lines = [...o.failed, ...o.skipped];
  const more = lines.length > 6 ? "\n…" : "";
  if (o.failed.length) {
    toast("error", `${n} uploaded, ${o.failed.length} failed`, `${lines.slice(0, 6).join("\n")}${more}`);
  } else if (o.skipped.length) {
    toast("warning", `${n} uploaded to ${where}, ${o.skipped.length} skipped`, `${o.skipped.slice(0, 6).join("\n")}${more}`);
  } else {
    toast("success", n === 1 ? `Uploaded ${o.uploaded[0]}` : `Uploaded ${n} files to ${where}`);
  }
}
