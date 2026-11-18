import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "@/components/Markdown";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { emit, on } from "@/lib/bus";
import type { ChatItem } from "@/lib/chat";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { ChatView, pathInWorkspace } from "@/terminal/ChatView";
import { FilesView } from "@/views/FilesView";

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send() {}
  close() {
    this.readyState = 3;
  }
  deliver(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const ROOT = "C:\\Work\\demo";

class FakeApi extends ApiClient {
  reads: string[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(_method: string, path: string): Promise<T> {
    const url = new URL(`http://x${path}`);
    if (url.pathname === "/api/workspaces") return [{ slug: "demo", name: "demo", path: ROOT }] as T;
    if (url.pathname.endsWith("/files/tree")) return { path: "", entries: [{ name: "app.py", path: "src/app.py", dir: false }] } as T;
    if (url.pathname.endsWith("/files/read")) {
      const p = url.searchParams.get("path") ?? "";
      this.reads.push(p);
      if (p !== "src/app.py") throw new ApiError(404, "Not a file.");
      return { path: p, name: "app.py", kind: "text", size: 3, mtime_ns: "1", mime: "text/plain", text: "a\nb\nc\n", note: "", editable: false, writable: false, eol: "lf", bom: false, truncated: false } as T;
    }
    return {} as T;
  }
}

let fake: FakeApi;

const item = (id: string, kind: ChatItem["kind"], text: string): ChatItem => ({ id, kind, ts: new Date().toISOString(), text });
const deliver = (msg: unknown) => act(() => FakeSocket.instances[0].deliver(msg));

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  FakeSocket.instances = [];
  useToasts.setState({ toasts: [] });
  useApp.setState({ slug: "demo", view: "home" });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("path links in markdown", () => {
  it("links an inline path with a line number and calls onPath", () => {
    const onPath = vi.fn();
    const { container } = render(<Markdown text="See `src/app.py:12` now" onPath={onPath} />);
    const link = container.querySelector(".md-path") as HTMLElement;
    expect(link.getAttribute("role")).toBe("link");
    expect(link.getAttribute("tabindex")).toBe("0");
    fireEvent.click(link);
    expect(onPath).toHaveBeenCalledWith("src/app.py", 12);
  });

  it("passes null when there is no line number and opens with Enter", () => {
    const onPath = vi.fn();
    const { container } = render(<Markdown text={"`README.md` and `C:\\Work\\demo\\a.ts:3`"} onPath={onPath} />);
    const links = container.querySelectorAll(".md-path");
    expect(links).toHaveLength(2);
    fireEvent.keyDown(links[0], { key: "Enter" });
    expect(onPath).toHaveBeenLastCalledWith("README.md", null);
    fireEvent.click(links[1]);
    expect(onPath).toHaveBeenLastCalledWith("C:\\Work\\demo\\a.ts", 3);
  });

  it("leaves commands, urls, plain text and links alone", () => {
    const onPath = vi.fn();
    const text = "`npm test` `https://example.com/a.js` src/app.py [`x.py`](https://example.com)";
    const { container } = render(<Markdown text={text} onPath={onPath} />);
    expect(container.querySelector(".md-path")).toBeNull();
    fireEvent.click(container.querySelector("code") as HTMLElement);
    expect(onPath).not.toHaveBeenCalled();
  });

  it("does not touch fenced code blocks", () => {
    const onPath = vi.fn();
    const { container } = render(<Markdown text={"```\nsrc/app.py:12\n```"} onPath={onPath} copy />);
    expect(container.querySelector(".md-path")).toBeNull();
    fireEvent.click(container.querySelector("pre code") as HTMLElement);
    expect(onPath).not.toHaveBeenCalled();
  });

  it("adds nothing without onPath", () => {
    const { container } = render(<Markdown text="`src/app.py:12`" />);
    expect(container.querySelector(".md-path")).toBeNull();
  });
});

describe("pathInWorkspace", () => {
  it("keeps paths inside the root and rejects the rest", () => {
    expect(pathInWorkspace("src/app.py", ROOT)).toBe("src/app.py");
    expect(pathInWorkspace("./src/app.py", ROOT)).toBe("src/app.py");
    expect(pathInWorkspace("src\\x\\..\\app.py", ROOT)).toBe("src/app.py");
    expect(pathInWorkspace("c:/work/DEMO/src/app.py", ROOT)).toBe("src/app.py");
    expect(pathInWorkspace("C:\\Work\\demo\\src\\app.py", ROOT)).toBe("src/app.py");
    expect(pathInWorkspace("../x.py", ROOT)).toBeNull();
    expect(pathInWorkspace("src/../../x.py", ROOT)).toBeNull();
    expect(pathInWorkspace("C:\\Work\\other\\a.py", ROOT)).toBeNull();
    expect(pathInWorkspace("C:\\Work\\demo\\..\\other\\a.py", ROOT)).toBeNull();
    expect(pathInWorkspace("C:\\Work\\demo2\\a.py", ROOT)).toBeNull();
    expect(pathInWorkspace("/etc/passwd.txt", ROOT)).toBeNull();
    expect(pathInWorkspace("C:\\x.py", "")).toBeNull();
  });

  it("compares case-sensitively for a POSIX root", () => {
    expect(pathInWorkspace("/home/u/demo/a.py", "/home/u/demo")).toBe("a.py");
    expect(pathInWorkspace("/home/u/DEMO/a.py", "/home/u/demo")).toBeNull();
  });
});

describe("path links in chat", () => {
  async function mount() {
    render(<ChatView sid="s1" slug="demo" onShowTerminal={() => {}} />);
    await deliver({ t: "state", state: "live", session_id: "", busy: false, attention: null, reason: "" });
    await deliver({
      t: "reset",
      items: [item("a1", "assistant", "Edit `src/app.py:2` and `C:\\Other\\x.py` and `npm test`"), item("u1", "user", "look at `src/app.py`")],
      more: false,
      before: 0,
    });
  }

  it("opens an inside path in the Files view", async () => {
    const seen: unknown[] = [];
    const off = on("files:open", (e) => seen.push(e));
    await mount();
    fireEvent.click(document.querySelector('[data-item="a1"] .md-path') as HTMLElement);
    await waitFor(() => expect(seen).toEqual([{ path: "src/app.py", line: 2 }]));
    expect(useApp.getState().view).toBe("files");
    off();
  });

  it("opens a path from a user message", async () => {
    const seen: unknown[] = [];
    const off = on("files:open", (e) => seen.push(e));
    await mount();
    fireEvent.click(document.querySelector('[data-item="u1"] .md-path') as HTMLElement);
    await waitFor(() => expect(seen).toEqual([{ path: "src/app.py", line: null }]));
    off();
  });

  it("refuses a path outside the workspace with a toast", async () => {
    const seen: unknown[] = [];
    const off = on("files:open", (e) => seen.push(e));
    await mount();
    const links = document.querySelectorAll('[data-item="a1"] .md-path');
    fireEvent.click(links[1]);
    await waitFor(() => expect(useToasts.getState().toasts.map((t) => t.title)).toContain("That file is outside this workspace."));
    expect(seen).toEqual([]);
    expect(useApp.getState().view).toBe("home");
    off();
  });
});

describe("files:open", () => {
  const renderFiles = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <FilesView />
      </QueryClientProvider>,
    );

  it("opens the file when the event arrives while the view is mounted", async () => {
    renderFiles();
    await screen.findByText("app.py");
    act(() => emit("files:open", { path: "src/app.py", line: 2 }));
    await waitFor(() => expect(fake.reads).toContain("src/app.py"));
  });

  it("opens the file when the event was sent before the view mounted", async () => {
    emit("files:open", { path: "src/app.py", line: null });
    renderFiles();
    await waitFor(() => expect(fake.reads).toContain("src/app.py"));
  });
});
