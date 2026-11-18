import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { chatReducer, initialChat, type ChatItem } from "@/lib/chat";
import { useToasts } from "@/lib/toast";
import { ChatView } from "@/terminal/ChatView";

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = 1;
  sent: string[] = [];
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close() {
    this.readyState = 3;
  }
  deliver(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

class FakeApi extends ApiClient {
  posts: { path: string; body: unknown }[] = [];
  finds: string[] = [];
  uploads: { path: string; file: Blob }[] = [];
  findReply: string[] = ["src/app.py", "src/main.py"];
  findFails = false;
  uploadError: ApiError | null = null;
  uploadGate: Promise<void> | null = null;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET" && path.includes("/files/find")) {
      this.finds.push(decodeURIComponent(path.split("q=")[1]));
      if (this.findFails) throw new ApiError(500, "boom");
      return { paths: this.findReply, truncated: false } as T;
    }
    if (method === "POST") this.posts.push({ path, body });
    return {} as T;
  }
  override async upload<T>(path: string, file: Blob | ArrayBuffer): Promise<T> {
    this.uploads.push({ path, file: file as Blob });
    if (this.uploadGate) await this.uploadGate;
    if (this.uploadError) throw this.uploadError;
    const name = decodeURIComponent(path.split("name=")[1]);
    return { ok: true, path: `.hivemind/attachments/20261117-000000-${name}`, size: 1 } as T;
  }
}

let fake: FakeApi;
const showTerminal = vi.fn();

const item = (id: string, kind: ChatItem["kind"], text: string, extra: Partial<ChatItem> = {}): ChatItem => ({ id, kind, ts: new Date().toISOString(), text, ...extra });

const tool = (id: string, name: string, input: string, status: "running" | "done" = "running", output = ""): ChatItem =>
  item(id, "tool", "", { tool: { name, detail: "", input, status, output, path: "", created: false, hunks: [], test: null, command: "" } });

const sock = () => FakeSocket.instances[0];
const deliver = (msg: unknown) => act(() => sock().deliver(msg));
const live = () => ({ t: "state", state: "live", session_id: "s", busy: false, attention: null, reason: "" });
const box = () => screen.getByRole("textbox", { name: "Message Claude" }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(box(), { key: k, ...init });
const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const inputs = () => fake.posts.filter((p) => p.path === "/api/terminals/s1/input");
const zone = () => box().closest(".composer")!;
const drop = (files: File[]) =>
  act(async () => {
    fireEvent.drop(zone(), { dataTransfer: { types: ["Files"], items: [], files } });
    await vi.advanceTimersByTimeAsync(0);
  });
const open = async (query = "@sr") => {
  type(query);
  await settle(150);
};

beforeEach(async () => {
  vi.useFakeTimers();
  fake = new FakeApi();
  setApi(fake);
  FakeSocket.instances = [];
  showTerminal.mockReset();
  useToasts.setState({ toasts: [] });
  vi.stubGlobal("WebSocket", FakeSocket);
  render(<ChatView sid="s1" slug="demo" onShowTerminal={showTerminal} />);
  await deliver(live());
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("@ mention picker", () => {
  it("waits 150 ms, queries the find route and lists the paths", async () => {
    type("@sr");
    await settle(100);
    expect(fake.finds).toEqual([]);
    await settle(60);
    expect(fake.finds).toEqual(["sr"]);
    const list = screen.getByRole("listbox", { name: "Files in this workspace" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["src/app.py", "src/main.py"]);
  });

  it("Enter picks the highlighted path, inserts it with a trailing space and does not send", async () => {
    type("look at @sr");
    await settle(150);
    key("Enter");
    expect(box().value).toBe("look at @src/app.py ");
    expect(inputs()).toHaveLength(0);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("does not send on Enter while the picker is open even with no results", async () => {
    fake.findReply = [];
    await open("@zzz");
    expect(screen.getByText("No files match.")).toBeTruthy();
    key("Enter");
    expect(inputs()).toHaveLength(0);
    expect(box().value).toBe("@zzz");
  });

  it("arrow keys move the highlight and Tab picks", async () => {
    await open();
    key("ArrowDown");
    expect(screen.getAllByRole("option")[1].getAttribute("aria-selected")).toBe("true");
    key("ArrowDown");
    expect(screen.getAllByRole("option")[0].getAttribute("aria-selected")).toBe("true");
    key("ArrowUp");
    key("Tab");
    expect(box().value).toBe("@src/main.py ");
  });

  it("a click picks a path", async () => {
    await open();
    fireEvent.click(screen.getByRole("option", { name: "src/main.py" }));
    expect(box().value).toBe("@src/main.py ");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("Escape closes the picker without inserting and a following Enter sends", async () => {
    await open();
    key("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box().value).toBe("@sr");
    key("Enter");
    await settle();
    expect(inputs().at(-1)?.body).toEqual({ data: "@sr", submit: true });
  });

  it("only opens at a word start", async () => {
    await open("mail me at a@sr");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(fake.finds).toEqual([]);
  });

  it("shows a hint for a bare @ and does not query", async () => {
    await open("@");
    expect(screen.getByText("Type to search this workspace's files.")).toBeTruthy();
    expect(fake.finds).toEqual([]);
  });

  it("shows an error line when the search fails", async () => {
    fake.findFails = true;
    await open();
    expect(screen.getByText("Could not search files.")).toBeTruthy();
  });

  it("ignores Enter while an IME composition is running", async () => {
    await open();
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    expect(box().value).toBe("@sr");
    fireEvent.keyDown(box(), { key: "Enter", keyCode: 229 });
    expect(box().value).toBe("@sr");
    expect(inputs()).toHaveLength(0);
  });

  it("the Add file button opens the same picker", async () => {
    type("see");
    fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    expect(box().value).toBe("see @");
    expect(screen.getByRole("listbox")).toBeTruthy();
    type("see @ap");
    await settle(150);
    fireEvent.click(screen.getByRole("option", { name: "src/app.py" }));
    expect(box().value).toBe("see @src/app.py ");
  });

  it("disables Add file and Attach while the composer is locked", async () => {
    await deliver({ ...live(), attention: { type: "elicitation_dialog", message: "q", ts: "2026-11-17T10:00:00Z" } });
    expect((screen.getByRole("button", { name: "Add file" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Attach" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("attachments", () => {
  const png = () => new File([new Uint8Array(4)], "shot.png", { type: "image/png" });

  it("uploads a dropped png and inserts the returned path", async () => {
    type("look");
    await drop([png()]);
    expect(fake.uploads).toHaveLength(1);
    expect(fake.uploads[0].path).toBe("/api/ws/demo/chat/attachments?name=shot.png");
    expect(box().value).toBe("look @.hivemind/attachments/20261117-000000-shot.png ");
    expect(useToasts.getState().toasts).toHaveLength(0);
  });

  it("uploads a PDF and a text file over 200 KB", async () => {
    const pdf = new File([new Uint8Array(4)], "spec.pdf", { type: "application/pdf" });
    const big = new File(["x"], "huge.py");
    Object.defineProperty(big, "size", { value: 300_000 });
    await drop([pdf, big]);
    expect(fake.uploads.map((u) => u.path)).toEqual(["/api/ws/demo/chat/attachments?name=spec.pdf", "/api/ws/demo/chat/attachments?name=huge.py"]);
    expect(box().value).toContain("spec.pdf ");
    expect(box().value).toContain("huge.py ");
  });

  it("keeps the inline behavior for a small text file", async () => {
    const file = new File(["print(1)\n"], "run.py");
    Object.defineProperty(file, "text", { value: async () => "print(1)\n" });
    await drop([file]);
    expect(fake.uploads).toHaveLength(0);
    expect(box().value).toBe("run.py\n```py\nprint(1)\n```\n");
  });

  it("refuses a file over 20 MB without uploading", async () => {
    const huge = png();
    Object.defineProperty(huge, "size", { value: 21_000_000 });
    await drop([huge]);
    expect(fake.uploads).toHaveLength(0);
    expect(useToasts.getState().toasts[0].body).toContain("shot.png (over 20 MB)");
  });

  it("shows the server's detail in a toast and inserts nothing when the upload fails", async () => {
    fake.uploadError = new ApiError(422, "Hivemind can attach images, PDFs and text files.");
    await drop([png()]);
    const toasts = useToasts.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].kind).toBe("error");
    expect(toasts[0].body).toBe("Hivemind can attach images, PDFs and text files.");
    expect(box().value).toBe("");
  });

  it("shows Uploading… on the button while a request runs, as a word", async () => {
    let release = () => {};
    fake.uploadGate = new Promise<void>((r) => (release = r));
    await drop([png()]);
    const busy = screen.getByRole("button", { name: "Uploading…" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    await act(async () => {
      release();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole("button", { name: "Attach" })).toBeTruthy();
  });

  it("Attach opens the file chooser and uploads what is chosen", async () => {
    const input = screen.getByTestId("composer-file-input") as HTMLInputElement;
    const click = vi.spyOn(input, "click");
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    expect(click).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.change(input, { target: { files: [png()] } });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(box().value).toContain("@.hivemind/attachments/20261117-000000-shot.png ");
  });

  it("uploads an image pasted from the clipboard and leaves plain text pastes alone", async () => {
    const clipboardData = { files: [new File([new Uint8Array(4)], "", { type: "image/png" })] };
    await act(async () => {
      fireEvent.paste(box(), { clipboardData });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fake.uploads[0].path).toBe("/api/ws/demo/chat/attachments?name=pasted.png");
    expect(box().value).toContain("pasted.png ");
    fireEvent.paste(box(), { clipboardData: { files: [] } });
    expect(fake.uploads).toHaveLength(1);
  });
});

describe("load earlier messages", () => {
  const reset = (more: boolean) => deliver({ t: "reset", items: [item("c", "assistant", "third"), item("d", "assistant", "fourth")], more, before: 900 });

  it("has no button when the stream has no more", async () => {
    await reset(false);
    expect(screen.queryByRole("button", { name: "Load earlier messages" })).toBeNull();
  });

  it("sends the earlier message, disables while in flight and prepends the reply without duplicates", async () => {
    await reset(true);
    fireEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
    expect(sock().sent.map((s) => JSON.parse(s))).toEqual([{ t: "earlier", before: 900 }]);
    const waiting = screen.getByRole("button", { name: "Loading earlier messages…" }) as HTMLButtonElement;
    expect(waiting.disabled).toBe(true);
    fireEvent.click(waiting);
    expect(sock().sent).toHaveLength(1);
    await deliver({ t: "earlier", items: [item("a", "assistant", "first"), item("b", "assistant", "second"), item("c", "assistant", "third")], more: false, before: 0 });
    const texts = Array.from(document.querySelectorAll(".chat-bubble")).map((n) => n.textContent?.trim());
    expect(texts).toEqual(["first", "second", "third", "fourth"]);
    expect(screen.queryByRole("button", { name: /earlier messages/ })).toBeNull();
  });

  it("keeps the previously first item where it was", async () => {
    await reset(true);
    const list = screen.getByRole("log");
    let height = 400;
    let top = 40;
    Object.defineProperty(list, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(list, "clientHeight", { configurable: true, value: 100 });
    Object.defineProperty(list, "scrollTop", { configurable: true, get: () => top, set: (v: number) => void (top = v) });
    fireEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
    height = 1000;
    await deliver({ t: "earlier", items: [item("a", "assistant", "first")], more: true, before: 500 });
    expect(top).toBe(40 + 600);
    expect(screen.getByRole("button", { name: "Load earlier messages" })).toBeTruthy();
  });

  it("the reducer dedupes by id and updates more and before", () => {
    const base = { ...initialChat, items: [item("c", "assistant", "third")], more: true, before: 900 };
    const next = chatReducer(base, { t: "earlier", items: [item("b", "assistant", "second"), item("c", "assistant", "third")], more: false, before: 0 });
    expect(next.items.map((i) => i.id)).toEqual(["b", "c"]);
    expect(next.more).toBe(false);
    expect(next.before).toBe(0);
  });
});

describe("chat polish", () => {
  it("renders an AskUserQuestion as Markdown with an Answer in terminal button that switches view", async () => {
    const input = JSON.stringify({ questions: [{ header: "Library", question: "Which **library**?", options: [{ label: "React", description: "popular" }, { label: "Vue" }] }] });
    await deliver({ t: "reset", items: [tool("q1", "AskUserQuestion", input)] });
    expect(screen.getByText(/Which/)).toBeTruthy();
    expect(screen.getByText("library").tagName).toBe("STRONG");
    expect(screen.getByText(/React: popular/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Answer in terminal" }));
    expect(showTerminal).toHaveBeenCalledTimes(1);
  });

  it("renders an ExitPlanMode plan as Markdown with the button, and drops the button once answered", async () => {
    const input = JSON.stringify({ plan: "# Plan\n\n- step one" });
    await deliver({ t: "reset", items: [tool("p1", "ExitPlanMode", input)] });
    expect(screen.getByRole("heading", { name: "Plan" })).toBeTruthy();
    expect(screen.getByText("step one")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Answer in terminal" })).toBeTruthy();
    await deliver({ t: "items", items: [tool("p1", "ExitPlanMode", input, "done")] });
    expect(screen.queryByRole("button", { name: "Answer in terminal" })).toBeNull();
    expect(screen.getByText("step one")).toBeTruthy();
  });

  it("falls back to the raw input when it cannot be parsed", async () => {
    await deliver({ t: "reset", items: [tool("q2", "AskUserQuestion", '{"questions":[{"question":"cut off')] });
    expect(screen.getByText('{"questions":[{"question":"cut off')).toBeTruthy();
    expect(screen.getByRole("button", { name: "Answer in terminal" })).toBeTruthy();
  });

  it("collapses tool output after 20 lines and Show all reveals the rest", async () => {
    const output = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
    await deliver({ t: "reset", items: [tool("b1", "Bash", "{}", "done", output)] });
    fireEvent.click(screen.getByRole("button", { name: /Bash/ }));
    const pre = () => document.querySelector(".chat-tool-body .chat-tool-pre:last-of-type") as HTMLElement;
    expect(pre().textContent?.split("\n")).toHaveLength(20);
    fireEvent.click(screen.getByRole("button", { name: "Show all (30 lines)" }));
    expect(pre().textContent?.split("\n")).toHaveLength(30);
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(pre().textContent?.split("\n")).toHaveLength(20);
  });

  it("does not collapse output of 20 lines or fewer", async () => {
    const output = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
    await deliver({ t: "reset", items: [tool("b2", "Bash", "{}", "done", output)] });
    fireEvent.click(screen.getByRole("button", { name: /Bash/ }));
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });
});
