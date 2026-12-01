import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { formatSize, kindOf, languageOf, safeRelative } from "@/lib/fileKinds";
import { useFilesNav } from "@/lib/filesNav";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import type { FileInfo } from "@/lib/types";
import { useApp } from "@/store";
import { closeChoice } from "@/views/files/ChoiceDialog";
import { FilesView } from "@/views/FilesView";
import { axeViolations } from "./a11y";

const MTIME = "1731234567890123456";

function info(path: string, extra: Partial<FileInfo> = {}): FileInfo {
  const name = path.split("/").pop()!;
  return {
    path,
    name,
    kind: kindOf(name),
    size: 24,
    mtime_ns: MTIME,
    mime: "text/plain",
    text: "",
    note: "",
    editable: false,
    writable: false,
    eol: "lf",
    bom: false,
    truncated: false,
    ...extra,
  };
}

const FILES: Record<string, FileInfo> = {
  "a.ts": info("a.ts", { text: "const a = 1;\nconst b = 2;\n", editable: true, writable: true }),
  "b.txt": info("b.txt", { text: "plain words here", editable: true, writable: true, eol: "crlf" }),
  "README.md": info("README.md", { text: "# Hello docs\n\nSome body text.", editable: true, writable: true, mime: "text/markdown" }),
  "logo.png": info("logo.png", { mime: "image/png", size: 2048 }),
  "icon.svg": info("icon.svg", { kind: "image", mime: "image/svg+xml", text: "<svg xmlns='http://www.w3.org/2000/svg'/>", editable: true, writable: true }),
  "doc.pdf": info("doc.pdf", { mime: "application/pdf" }),
  "song.mp3": info("song.mp3", { mime: "audio/mpeg" }),
  "clip.mp4": info("clip.mp4", { mime: "video/mp4" }),
  "tool.exe": info("tool.exe", { kind: "binary", mime: "application/x-msdownload", size: 123456, note: "Binary file (123,456 bytes)." }),
  "latin.txt": info("latin.txt", { text: "caf\uFFFD", note: "This file is not UTF-8 text, so it is read-only here." }),
  "src/main.py": info("src/main.py", { text: "print('hi')\n", editable: true, writable: true }),
};

const TREE: Record<string, { name: string; path: string; dir: boolean }[]> = {
  "": [
    { name: "src", path: "src", dir: true },
    ...Object.keys(FILES)
      .filter((p) => !p.includes("/"))
      .map((p) => ({ name: p, path: p, dir: false })),
    { name: "gone.txt", path: "gone.txt", dir: false },
  ],
  src: [{ name: "main.py", path: "src/main.py", dir: false }],
};

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

class FakeApi extends ApiClient {
  calls: Call[] = [];
  uploads: { path: string; overwrite: boolean; body: Blob | ArrayBuffer }[] = [];
  blobs: string[] = [];
  writeErrors: ApiError[] = [];
  existing = new Set<string>();
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.calls.push({ method, path, body });
    const url = new URL(`http://x${path}`);
    const p = url.searchParams.get("path") ?? "";
    if (url.pathname.endsWith("/files/tree")) return structuredClone({ path: p, entries: TREE[p] ?? [] }) as T;
    if (url.pathname.endsWith("/files/read")) {
      if (!FILES[p]) throw new ApiError(404, "Not a file.");
      return structuredClone(FILES[p]) as T;
    }
    if (url.pathname.endsWith("/files/write")) {
      const err = this.writeErrors.shift();
      if (err) throw err;
      const b = body as { path: string; text: string };
      return { ok: true, path: b.path, size: b.text.length, mtime_ns: "1731234567890999999" } as T;
    }
    if (url.pathname.endsWith("/files/reveal")) return { ok: true, path: "C:/demo/x" } as T;
    if (url.pathname.endsWith("/files/open-editor")) return { ok: true, message: "Opened in Zed." } as T;
    if (url.pathname.endsWith("/files/search")) return { hits: [{ path: "src/main.py", line: 1, col: 1, text: "print('hi')" }], engine: "builtin", truncated: false } as T;
    if (method !== "GET") return { ok: true } as T;
    throw new Error(`no fixture for ${path}`);
  }
  override async blob(path: string): Promise<Blob> {
    this.blobs.push(path);
    return new Blob(["data"], { type: "application/octet-stream" });
  }
  override async upload<T>(path: string, body: Blob | ArrayBuffer): Promise<T> {
    const url = new URL(`http://x${path}`);
    const target = url.searchParams.get("path") ?? "";
    const overwrite = url.searchParams.get("overwrite") === "true";
    if (this.existing.has(target) && !overwrite) throw new ApiError(409, "A file with that name already exists.");
    this.uploads.push({ path: target, overwrite, body });
    return { ok: true, path: target, size: 1 } as T;
  }
}

let fake: FakeApi;
const created: string[] = [];
const revoked: string[] = [];

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  let n = 0;
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:fake/${++n}`;
    created.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
});

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  useApp.setState({ slug: "demo", view: "files" });
  useToasts.setState({ toasts: [] });
  created.length = 0;
  revoked.length = 0;
});

afterEach(() => {
  act(() => closeChoice());
  cleanup();
  queryClient.clear();
});

async function settle(ms = 30) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function renderFiles() {
  const r = render(
    <QueryClientProvider client={queryClient}>
      <FilesView />
    </QueryClientProvider>,
  );
  await screen.findByText("a.ts");
  return r;
}

async function openFile(name: string) {
  fireEvent.click(await screen.findByText(name, { selector: '[role="treeitem"] span' }));
  await waitFor(() => {
    const body = document.querySelector('.fv-body');
    expect(body && !body.textContent?.startsWith('Loading')).toBe(true);
  });
}

const posts = (suffix: string) => fake.calls.filter((c) => c.method === "POST" && c.path.includes(suffix));

describe("file kinds", () => {
  it("names languages and kinds", () => {
    expect(languageOf("src/app.tsx")).toBe("TypeScript JSX");
    expect(languageOf("Dockerfile")).toBe("Dockerfile");
    expect(languageOf("notes")).toBe("Plain text");
    expect(kindOf("a.WEBP")).toBe("image");
    expect(kindOf("a.mdx")).toBe("markdown");
    expect(formatSize(2048)).toBe("2.0 KB");
  });

  it("refuses relative paths that climb out", () => {
    expect(safeRelative("a/b.txt")).toBe("a/b.txt");
    expect(safeRelative("a\\b.txt")).toBe("a/b.txt");
    expect(safeRelative("../x.txt")).toBeNull();
    expect(safeRelative("a/../../x.txt")).toBeNull();
    expect(safeRelative("C:/x.txt")).toBeNull();
  });
});

describe("Files view", () => {
  it("shows the tree as a tree with folders and files", async () => {
    await renderFiles();
    const tree = screen.getByRole("tree", { name: "Workspace files" });
    expect(within(tree).getAllByRole("treeitem").length).toBe(TREE[""].length);
    fireEvent.click(screen.getByText("src"));
    expect(await screen.findByText("main.py")).toBeTruthy();
    expect(screen.getByText("src").closest('[role="treeitem"]')?.getAttribute("aria-expanded")).toBe("true");
  });

  it("opens a text file with line numbers, content, language, size and line ending", async () => {
    const { container } = await renderFiles();
    await openFile("a.ts");
    expect(screen.getByDisplayValue(/const a = 1;/)).toBeTruthy();
    expect(container.querySelector(".ce-gutter")?.textContent).toBe("1\n2\n3");
    expect(screen.getByText("TypeScript")).toBeTruthy();
    expect(screen.getAllByText("LF").length).toBeGreaterThan(0);
    expect(screen.getByText("24 B")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Read-only" }));
    const lines = container.querySelectorAll(".fv-line");
    expect(lines.length).toBe(3);
    expect(lines[1].textContent).toBe("2const b = 2;");
    fireEvent.click(screen.getByRole("button", { name: /Wrap/ }));
    expect(container.querySelector(".fv-code.wrap")).toBeTruthy();
  });

  it("opens the file the command bar asked for", async () => {
    await renderFiles();
    act(() => useFilesNav.getState().open("b.txt", 1));
    expect(await screen.findByDisplayValue("plain words here")).toBeTruthy();
    expect(useFilesNav.getState().path).toBeNull();
  });

  it("shows CRLF files as CRLF", async () => {
    await renderFiles();
    await openFile("b.txt");
    expect(screen.getAllByText("CRLF").length).toBeGreaterThan(0);
  });

  it("renders markdown and switches to source", async () => {
    const { container } = await renderFiles();
    await openFile("README.md");
    expect(await screen.findByRole("heading", { name: "Hello docs" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    expect(container.querySelector(".fv-code")?.textContent).toContain("# Hello docs");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("textbox", { name: "Edit README.md" })).toBeTruthy();
  });

  it("fetches images as a blob, shows the size after load and revokes the URL", async () => {
    await renderFiles();
    await openFile("logo.png");
    const img = (await screen.findByRole("img", { name: "logo.png" })) as HTMLImageElement;
    expect(fake.blobs).toEqual(["/api/ws/demo/files/raw?path=logo.png"]);
    expect(img.getAttribute("src")).toBe(created[0]);
    Object.defineProperty(img, "naturalWidth", { value: 640 });
    Object.defineProperty(img, "naturalHeight", { value: 480 });
    fireEvent.load(img);
    expect(await screen.findByText("640 x 480 px")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "100%" }));
    expect(img.style.width).toBe("640px");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(img.style.width).toBe("960px");
    fireEvent.click(screen.getByRole("button", { name: "Close file" }));
    await settle();
    expect(revoked).toContain(created[0]);
  });

  it("shows svg as an image with source and edit modes", async () => {
    await renderFiles();
    await openFile("icon.svg");
    expect(await screen.findByRole("img", { name: "icon.svg" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("textbox", { name: "Edit icon.svg" })).toBeTruthy();
  });

  it("shows pdf in a frame, audio and video with native controls", async () => {
    const { container } = await renderFiles();
    await openFile("doc.pdf");
    expect((await screen.findByTitle("PDF preview of doc.pdf")).tagName).toBe("IFRAME");
    await openFile("song.mp3");
    await waitFor(() => expect(container.querySelector("audio[controls]")).toBeTruthy());
    await openFile("clip.mp4");
    await waitFor(() => expect(container.querySelector("video[controls]")).toBeTruthy());
    expect(fake.blobs.length).toBe(3);
  });

  it("shows binary files as a card that can open the file location", async () => {
    await renderFiles();
    await openFile("tool.exe");
    expect(await screen.findByText("Binary file (123,456 bytes).", { exact: false })).toBeTruthy();
    expect(screen.getByText("application/x-msdownload")).toBeTruthy();
    const card = screen.getByText("tool.exe", { selector: "h2" }).closest(".fv-card") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: /Open file location/ }));
    await settle();
    expect(posts("/files/reveal").map((c) => c.body)).toEqual([{ path: "tool.exe" }]);
  });

  it("opens the file in the editor from the viewer header and shows the reply as a toast", async () => {
    await renderFiles();
    await openFile("a.ts");
    fireEvent.click(screen.getByRole("button", { name: "Open in editor" }));
    await waitFor(() => expect(useToasts.getState().toasts.some((t) => t.title === "Opened in Zed.")).toBe(true));
    expect(posts("/files/open-editor").map((c) => c.path)).toEqual(["/api/ws/demo/files/open-editor?path=a.ts"]);
  });

  it("shows a plain error with Retry for a missing file", async () => {
    await renderFiles();
    await openFile("gone.txt");
    expect(await screen.findByText("This file no longer exists")).toBeTruthy();
    FILES["gone.txt"] = info("gone.txt", { text: "back again", editable: true, writable: true });
    try {
      fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
      expect(await screen.findByDisplayValue("back again")).toBeTruthy();
    } finally {
      delete FILES["gone.txt"];
    }
  });

  it("marks edits as Modified and saves with Ctrl+S, sending mtime_ns and the new text", async () => {
    await renderFiles();
    await openFile("a.ts");
    const box = screen.getByRole("textbox", { name: "Edit a.ts" });
    expect(screen.queryByText(/Modified/)).toBeNull();
    fireEvent.change(box, { target: { value: "const a = 42;\n" } });
    expect(screen.getAllByText(/Modified/).length).toBeGreaterThan(0);
    fireEvent.keyDown(box, { key: "s", ctrlKey: true });
    await waitFor(() => expect(screen.queryByText(/Modified/)).toBeNull());
    expect(posts("/files/write").map((c) => c.body)).toEqual([{ path: "a.ts", text: "const a = 42;\n", mtime_ns: MTIME, overwrite: false }]);
    fireEvent.change(box, { target: { value: "const a = 43;\n" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(posts("/files/write").length).toBe(2));
    expect((posts("/files/write")[1].body as { mtime_ns: string }).mtime_ns).toBe("1731234567890999999");
  });

  it("asks before overwriting a file that changed on disk", async () => {
    await renderFiles();
    await openFile("a.ts");
    fake.writeErrors.push(new ApiError(409, "This file changed on disk since you opened it."));
    const box = screen.getByRole("textbox", { name: "Edit a.ts" });
    fireEvent.change(box, { target: { value: "mine\n" } });
    fireEvent.keyDown(box, { key: "s", ctrlKey: true });
    expect(await screen.findByText("This file changed on disk")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Overwrite" }));
    await waitFor(() => expect(posts("/files/write").length).toBe(2));
    expect(posts("/files/write")[1].body).toEqual({ path: "a.ts", text: "mine\n", mtime_ns: MTIME, overwrite: true });
    await waitFor(() => expect(screen.queryByText(/Modified/)).toBeNull());
  });

  it("indents with Tab, outdents with Shift+Tab and keeps indentation on Enter", async () => {
    await renderFiles();
    await openFile("a.ts");
    const box = screen.getByRole("textbox", { name: "Edit a.ts" }) as HTMLTextAreaElement;
    box.setSelectionRange(0, 0);
    fireEvent.keyDown(box, { key: "Tab" });
    expect(box.value.startsWith("  const a = 1;")).toBe(true);
    box.setSelectionRange(2, 2);
    fireEvent.keyDown(box, { key: "Tab", shiftKey: true });
    expect(box.value.startsWith("const a = 1;")).toBe(true);
    box.setSelectionRange(0, box.value.length - 1);
    fireEvent.keyDown(box, { key: "Tab" });
    expect(box.value).toBe("  const a = 1;\n  const b = 2;\n");
    box.setSelectionRange(14, 14);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value.startsWith("  const a = 1;\n  \n")).toBe(true);
  });

  it("goes to a line from the Go to line control", async () => {
    await renderFiles();
    await openFile("a.ts");
    fireEvent.click(screen.getByRole("button", { name: /Go to line/ }));
    const input = screen.getByRole("textbox", { name: /Line number/ });
    fireEvent.change(input, { target: { value: "2" } });
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByText("Ln 2, Col 1")).toBeTruthy();
    const box = screen.getByRole("textbox", { name: "Edit a.ts" });
    fireEvent.keyDown(box, { key: "g", ctrlKey: true });
    expect(screen.getByRole("textbox", { name: /Line number/ })).toBeTruthy();
  });

  it("has no editor for read-only files and shows the server note", async () => {
    await renderFiles();
    await openFile("latin.txt");
    expect(screen.queryByRole("textbox", { name: /^Edit/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.getByText(/Read-only\. This file is not UTF-8 text/)).toBeTruthy();
  });

  it("asks to save before switching files while dirty", async () => {
    await renderFiles();
    await openFile("a.ts");
    fireEvent.change(screen.getByRole("textbox", { name: "Edit a.ts" }), { target: { value: "changed" } });
    fireEvent.click(screen.getByText("b.txt"));
    expect(await screen.findByText("Save your changes?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await settle();
    expect(screen.getByDisplayValue("changed")).toBeTruthy();
    fireEvent.click(screen.getByText("b.txt"));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect(await screen.findByDisplayValue("plain words here")).toBeTruthy();
    expect(posts("/files/write")).toEqual([]);
  });

  it("saves first when the user picks Save in the dirty guard", async () => {
    await renderFiles();
    await openFile("a.ts");
    fireEvent.change(screen.getByRole("textbox", { name: "Edit a.ts" }), { target: { value: "saved first" } });
    fireEvent.click(screen.getByText("b.txt"));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Save" }));
    expect(await screen.findByDisplayValue("plain words here")).toBeTruthy();
    expect(posts("/files/write").map((c) => (c.body as { text: string }).text)).toEqual(["saved first"]);
  });

  it("asks before leaving the Files view with unsaved edits", async () => {
    await renderFiles();
    await openFile("a.ts");
    fireEvent.change(screen.getByRole("textbox", { name: "Edit a.ts" }), { target: { value: "unsaved" } });
    act(() => useApp.getState().setView("git"));
    expect(await screen.findByText("Save your changes?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await settle();
    expect(useApp.getState().view).toBe("files");
    act(() => useApp.getState().setView("git"));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await settle();
    expect(useApp.getState().view).toBe("git");
  });

  it("opens a context menu on right click and reveals the file", async () => {
    await renderFiles();
    fireEvent.contextMenu(screen.getByText("a.ts"), { clientX: 40, clientY: 50 });
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["Open", "Open file location", "Copy relative path", "Mention in Claude"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Open file location" }));
    expect(screen.queryByRole("menu")).toBeNull();
    await settle();
    expect(posts("/files/reveal").map((c) => c.body)).toEqual([{ path: "a.ts" }]);
  });

  it("closes the context menu with Escape and shows folder actions for folders", async () => {
    await renderFiles();
    fireEvent.contextMenu(screen.getByText("src"), { clientX: 10, clientY: 10 });
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["Open folder location", "Upload files here", "Copy relative path"]);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("copies the relative path", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await renderFiles();
    fireEvent.contextMenu(screen.getByText("src"), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy relative path" }));
    expect(writeText).toHaveBeenCalledWith("src");
  });

  it("opens a file from a search hit", async () => {
    await renderFiles();
    const input = screen.getByRole("textbox", { name: "Search the workspace" });
    fireEvent.change(input, { target: { value: "print" } });
    fireEvent.submit(input.closest("form")!);
    fireEvent.click(await screen.findByText("src/main.py:1"));
    expect(await screen.findByDisplayValue(/print\('hi'\)/)).toBeTruthy();
  });
});

function fileEntry(file: File): FileSystemFileEntry {
  return { isFile: true, isDirectory: false, name: file.name, file: (ok: (f: File) => void) => ok(file) } as unknown as FileSystemFileEntry;
}

function dirEntry(name: string, batches: FileSystemEntry[][]): FileSystemDirectoryEntry {
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => {
      const queue = [...batches];
      return { readEntries: (ok: (e: FileSystemEntry[]) => void) => ok(queue.shift() ?? []) };
    },
  } as unknown as FileSystemDirectoryEntry;
}

function transfer(entries: FileSystemEntry[], files: File[] = []) {
  return {
    types: ["Files"],
    dropEffect: "none",
    items: entries.map((entry) => ({ kind: "file", type: "", webkitGetAsEntry: () => entry, getAsFile: () => null })),
    files,
  };
}

describe("drag and drop upload", () => {
  it("uploads a dropped file onto a folder with the raw body and shows the overlay", async () => {
    await renderFiles();
    const file = new File(["hello"], "x.txt", { type: "text/plain" });
    const row = screen.getByText("src");
    const dt = transfer([fileEntry(file)], [file]);
    fireEvent.dragEnter(row, { dataTransfer: dt });
    fireEvent.dragOver(row, { dataTransfer: dt });
    expect(screen.getByText("Drop files to add them to src")).toBeTruthy();
    expect(row.closest('[role="treeitem"]')?.className).toContain("drop-target");
    fireEvent.drop(row, { dataTransfer: dt });
    await waitFor(() => expect(fake.uploads.length).toBe(1));
    expect(fake.uploads[0].path).toBe("src/x.txt");
    expect(fake.uploads[0].body).toBe(file);
    expect(screen.queryByText(/Drop files to add them/)).toBeNull();
    await waitFor(() => expect(useToasts.getState().toasts.some((t) => t.title === "Uploaded src/x.txt")).toBe(true));
  });

  it("walks dropped folders, looping readEntries, and keeps relative paths", async () => {
    await renderFiles();
    const one = new File(["1"], "one.txt");
    const two = new File(["2"], "two.txt");
    const three = new File(["3"], "three.txt");
    const folder = dirEntry("assets", [[fileEntry(one), dirEntry("sub", [[fileEntry(two)]])], [fileEntry(three)]]);
    const dt = transfer([folder]);
    const tree = screen.getByRole("tree");
    fireEvent.dragEnter(tree, { dataTransfer: dt });
    expect(screen.getByText("Drop files to add them to the workspace folder")).toBeTruthy();
    fireEvent.drop(tree, { dataTransfer: dt });
    await waitFor(() => expect(fake.uploads.length).toBe(3));
    expect(fake.uploads.map((u) => u.path)).toEqual(["assets/one.txt", "assets/sub/two.txt", "assets/three.txt"]);
  });

  it("asks once per conflict with Replace, Replace all, Skip and Skip all", async () => {
    await renderFiles();
    fake.existing.add("README.md");
    fake.existing.add("b.txt");
    fake.existing.add("a.ts");
    const files = [new File(["r"], "README.md"), new File(["n"], "new.txt"), new File(["b"], "b.txt"), new File(["a"], "a.ts")];
    const dt = transfer(files.map(fileEntry));
    fireEvent.drop(screen.getByRole("tree"), { dataTransfer: dt });
    expect(await screen.findByText("Replace the existing file?")).toBeTruthy();
    expect(["Replace", "Replace all", "Skip", "Skip all"].every((name) => screen.getByRole("button", { name }))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(await screen.findByText(/b\.txt already exists/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip all" }));
    await waitFor(() => expect(useToasts.getState().toasts.some((t) => /2 skipped/.test(t.title))).toBe(true));
    expect(fake.uploads.map((u) => [u.path, u.overwrite])).toEqual([
      ["README.md", true],
      ["new.txt", false],
    ]);
  });

  it("ignores drags that are not files", async () => {
    await renderFiles();
    const dt = { types: ["text/plain"], items: [], files: [], dropEffect: "none" };
    fireEvent.dragEnter(screen.getByRole("tree"), { dataTransfer: dt });
    expect(screen.queryByText(/Drop files to add them/)).toBeNull();
    fireEvent.drop(screen.getByRole("tree"), { dataTransfer: dt });
    await settle();
    expect(fake.uploads).toEqual([]);
  });

  it("falls back to dataTransfer.files and rejects files over 50 MB", async () => {
    await renderFiles();
    const small = new File(["ok"], "small.txt");
    const big = new File(["x"], "big.iso");
    Object.defineProperty(big, "size", { value: 60_000_000 });
    const dt = { types: ["Files"], items: [], files: [small, big], dropEffect: "none" };
    fireEvent.drop(screen.getByRole("tree"), { dataTransfer: dt });
    await waitFor(() => expect(fake.uploads.length).toBe(1));
    expect(fake.uploads[0].path).toBe("small.txt");
    expect(useToasts.getState().toasts.some((t) => t.title === "That file is larger than 50 MB")).toBe(true);
  });

  it("never uploads entries whose names climb out of the workspace", async () => {
    await renderFiles();
    const sneaky = { isFile: true, isDirectory: false, name: "..", file: (ok: (f: File) => void) => ok(new File(["x"], "..")) } as unknown as FileSystemEntry;
    fireEvent.drop(screen.getByRole("tree"), { dataTransfer: transfer([sneaky]) });
    await settle(60);
    expect(fake.uploads).toEqual([]);
  });

  it("uploads picked files from the Upload button to the selected folder", async () => {
    await renderFiles();
    fireEvent.click(screen.getByText("src"));
    const input = screen.getByTestId("file-picker") as HTMLInputElement;
    const click = vi.spyOn(input, "click").mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole("button", { name: /^Upload/ }));
    expect(click).toHaveBeenCalled();
    const file = new File(["p"], "picked.txt");
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);
    await waitFor(() => expect(fake.uploads.map((u) => u.path)).toEqual(["src/picked.txt"]));
  });
});

describe("accessibility", () => {
  const key = async (el: Element, k: string, extra: Record<string, unknown> = {}) => {
    await act(async () => {
      fireEvent.keyDown(el, { key: k, ...extra });
      await new Promise((r) => setTimeout(r, 20));
    });
  };

  it("files has no axe violations", async () => {
    const { container } = await renderFiles();
    expect(await axeViolations(container)).toEqual([]);
    await openFile("a.ts");
    expect(await axeViolations(container)).toEqual([]);
    await openFile("README.md");
    expect(await axeViolations(container)).toEqual([]);
  }, 30_000);

  it("file tree is keyboard reachable and named", async () => {
    await renderFiles();
    const tree = screen.getByRole("tree", { name: "Workspace files" });
    const items = () => within(tree).getAllByRole("treeitem");
    expect(items().filter((i) => i.tabIndex === 0)).toHaveLength(1);
    const src = within(tree).getByRole("treeitem", { name: "src" });
    expect(src.tabIndex).toBe(0);
    src.focus();
    await key(src, "ArrowDown");
    expect(document.activeElement).toBe(within(tree).getByRole("treeitem", { name: "a.ts" }));
    expect(items().filter((i) => i.tabIndex === 0)).toEqual([document.activeElement]);
    await key(document.activeElement!, "End");
    expect(document.activeElement).toBe(within(tree).getByRole("treeitem", { name: "gone.txt" }));
    await key(document.activeElement!, "Home");
    expect(document.activeElement).toBe(src);
    await key(src, "ArrowRight");
    await screen.findByText("main.py");
    expect(src.getAttribute("aria-expanded")).toBe("true");
    await key(src, "ArrowRight");
    expect(document.activeElement).toBe(within(tree).getByRole("treeitem", { name: "main.py" }));
    await key(document.activeElement!, "ArrowLeft");
    expect(document.activeElement).toBe(src);
    await key(src, "ArrowLeft");
    expect(src.getAttribute("aria-expanded")).toBe("false");
    const a = within(tree).getByRole("treeitem", { name: "a.ts" });
    a.focus();
    await key(a, "Enter");
    expect(await screen.findByDisplayValue(/const a = 1;/)).toBeTruthy();
  });

  it("Shift+F10 on a tree item opens its context menu", async () => {
    await renderFiles();
    const a = screen.getByRole("treeitem", { name: "a.ts" });
    a.focus();
    await key(a, "F10", { shiftKey: true });
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem")[0].textContent).toBe("Open");
  });

  it("there is an upload button", async () => {
    await renderFiles();
    const input = screen.getByTestId("file-picker") as HTMLInputElement;
    const click = vi.spyOn(input, "click").mockImplementation(() => undefined);
    const upload = screen.getByRole("button", { name: "Upload files…" });
    expect(upload.getAttribute("title")).toMatch(/drag files onto a folder/);
    fireEvent.click(upload);
    expect(click).toHaveBeenCalled();
  });

  it("no open file shows the empty state", async () => {
    await renderFiles();
    expect(screen.getByRole("heading", { level: 2, name: "No file open" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Search the workspace" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Search the workspace" }));
  });

  it("the tree, the code view and the editor scroll in two dimensions", async () => {
    await renderFiles();
    expect(screen.getByRole("tree").closest("[data-scroll-2d]")).toBeTruthy();
    await openFile("a.ts");
    expect(screen.getByRole("textbox", { name: /a\.ts/ }).closest("[data-scroll-2d]")).toBeTruthy();
    await openFile("README.md");
    fireEvent.click(await screen.findByRole("button", { name: "Source" }));
    const view = await screen.findByRole("region", { name: "File contents" });
    expect(view.hasAttribute("data-scroll-2d")).toBe(true);
    expect(view.tabIndex).toBe(0);
  });

  it("search hits are buttons named by file and line", async () => {
    await renderFiles();
    const input = screen.getByRole("textbox", { name: "Search the workspace" });
    fireEvent.change(input, { target: { value: "print" } });
    fireEvent.submit(input.closest("form")!);
    const hit = await screen.findByRole("button", { name: /^src\/main\.py:1/ });
    expect(hit.tagName).toBe("BUTTON");
    expect(screen.getAllByRole("status").map((s) => s.textContent).find((t) => /match/.test(t ?? ""))).toMatch(/^1 match ·/);
  });
});
