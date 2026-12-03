import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatView } from "@/chat/ChatView";
import { DRAFT_KEY, MAX_DRAFT, MAX_DRAFTS, useDrafts } from "@/chat/drafts";
import { BYPASS_RESTART_TEXT, FULL_CONTROL_TEXT } from "@/chat/Pickers";
import type { SlashCommand } from "@/chat/slash";
import { useChat } from "@/chat/store";
import type { ChatItem, ChatState } from "@/chat/types";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { useDialogs } from "@/lib/dialogs";
import { useToasts } from "@/lib/toast";
import { axeViolations } from "./a11y";
import { SRC } from "./cssvars";

class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send() {}
  close() {}
  deliver(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const row = (name: string, opens: SlashCommand["opens"], aliases: string[] = []): SlashCommand => ({ name, description: name, source: "built-in", aliases, opens });
const COMMANDS = [row("clear", "output", ["reset", "new"]), row("compact", "output"), row("config", "dialog", ["settings"]), row("model", "dialog")];

class FakeApi extends ApiClient {
  posts: { path: string; body: unknown }[] = [];
  uploads: { path: string; file: Blob }[] = [];
  finds: string[] = [];
  findReply = ["src/app.py", "src/main.py"];
  uploadError: ApiError | null = null;
  blobs: string[] = [];
  blobFails = false;
  failPost: { suffix: string; message: string } | null = null;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET" && path.includes("/files/find")) {
      this.finds.push(decodeURIComponent(path.split("q=")[1]));
      return { paths: this.findReply, truncated: false } as T;
    }
    if (method === "GET" && path.endsWith("/commands")) return { commands: COMMANDS } as T;
    if (method === "POST") {
      this.posts.push({ path, body });
      if (this.failPost && path.endsWith(this.failPost.suffix)) throw new ApiError(409, this.failPost.message);
    }
    return {} as T;
  }
  override async blob(path: string): Promise<Blob> {
    this.blobs.push(path);
    if (this.blobFails) throw new ApiError(404, "No such image.");
    return new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
  }
  override async upload<T>(path: string, file: Blob | ArrayBuffer): Promise<T> {
    this.uploads.push({ path, file: file as Blob });
    if (this.uploadError) throw this.uploadError;
    const name = decodeURIComponent(path.split("name=")[1]);
    return { name: `20261117-000000-${name}`, path: `.hivemind/attachments/20261117-000000-${name}`, size: 1, image: /\.(png|jpg)$/.test(name) } as T;
  }
  sent() {
    return this.posts.filter((p) => p.path.endsWith("/chat/send")).map((p) => p.body);
  }
}

let fake: FakeApi;

const sock = () => FakeSocket.instances[FakeSocket.instances.length - 1];
const snapshot = (state: Partial<ChatState> = {}) =>
  act(() => {
    sock().deliver({ t: "snapshot", epoch: "e1", seq: 1, items: [], order: [], state });
    sock().deliver({ t: "synced" });
  });

const open = async (state: Partial<ChatState> = {}, slug = "demo") => {
  const view = render(
    <>
      <ChatView slug={slug} visible />
      <Dialogs />
    </>,
  );
  await snapshot(state);
  return view;
};

const box = () => screen.getByRole("textbox", { name: "Message to Claude" }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(box(), { key: k, ...init });
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const press = async (name: string | RegExp, role: "button" | "menuitemradio" | "menuitem" = "button") => {
  await act(async () => {
    fireEvent.click(screen.getByRole(role, { name }));
  });
};
const drop = (files: File[]) =>
  act(async () => {
    fireEvent.drop(box().closest(".chat-composer")!, { dataTransfer: { types: ["Files"], items: [], files } });
    await new Promise((r) => setTimeout(r, 0));
  });
const png = () => new File([new Uint8Array(4)], "shot.png", { type: "image/png" });

beforeEach(() => {
  FakeSocket.instances = [];
  fake = new FakeApi();
  setApi(fake);
  vi.stubGlobal("WebSocket", FakeSocket);
  useChat.getState().reset("demo");
  useChat.getState().reset("steer1");
  localStorage.clear();
  useDrafts.setState({ drafts: {} });
  useToasts.setState({ toasts: [] });
  useDialogs.setState({ confirm: null });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("sending", () => {
  it("Enter sends and clears the box, Shift+Enter does not send", async () => {
    await open();
    type("hello");
    key("Enter", { shiftKey: true });
    expect(fake.sent()).toEqual([]);
    await act(async () => {
      key("Enter");
    });
    expect(fake.sent()).toEqual([{ text: "hello", mode: "queue" }]);
    expect(box().value).toBe("");
  });

  it("does not send an empty message and ignores Enter during IME composition", async () => {
    await open();
    key("Enter");
    type("nihon");
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(box(), { key: "Enter", keyCode: 229 });
    await flush();
    expect(fake.sent()).toEqual([]);
    expect(box().value).toBe("nihon");
  });

  it("Up recalls the last sent message", async () => {
    await open();
    type("first thing");
    await act(async () => {
      key("Enter");
    });
    key("ArrowUp");
    expect(box().value).toBe("first thing");
  });

  it("keeps the text and shows the reason when the send fails", async () => {
    fake.failPost = { suffix: "/chat/send", message: "Claude is not ready" };
    await open();
    type("hello");
    await act(async () => {
      key("Enter");
    });
    expect(screen.getByRole("alert").textContent).toContain("Claude is not ready");
    expect(box().value).toBe("hello");
  });
});

describe("Stop, Steer and Queue", () => {
  it("Stop posts interrupt, and Escape on an empty box does the same", async () => {
    await open({ state: "running", connected: true });
    await press("Stop");
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/interrupt", body: {} });
    fake.posts.length = 0;
    await act(async () => {
      key("Escape");
    });
    expect(fake.posts.at(-1)?.path).toBe("/api/ws/demo/chat/interrupt");
  });

  it("Escape leaves Claude running when the box has text", async () => {
    await open({ state: "running", connected: true });
    type("draft");
    await act(async () => {
      key("Escape");
    });
    expect(fake.posts).toEqual([]);
  });

  it("while Claude works Send offers Steer and Queue, and Steer says it restarts Claude", async () => {
    await open({ state: "running", connected: true });
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    type("change course");
    await press("Send");
    const steer = screen.getByRole("menuitemradio", { name: /^Steer \(restarts Claude\)/ });
    const queue = screen.getByRole("menuitemradio", { name: /^Queue/ });
    expect(steer.textContent).toContain("Steer (restarts Claude)");
    expect(queue.getAttribute("aria-checked")).toBe("true");
    await press(/^Queue/, "menuitemradio");
    expect(fake.sent()).toEqual([{ text: "change course", mode: "queue" }]);
  });

  it("Steer posts mode steer and becomes the remembered default for Enter", async () => {
    await open({ state: "running", connected: true }, "steer1");
    type("go left");
    await press("Send");
    await press(/^Steer/, "menuitemradio");
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/steer1/chat/send", body: { text: "go left", mode: "steer" } });
    expect(box().value).toBe("");
    type("now right");
    await act(async () => {
      key("Enter");
    });
    expect(fake.posts.at(-1)?.body).toEqual({ text: "now right", mode: "steer" });
    type("again");
    await press("Send");
    expect(screen.getByRole("menuitemradio", { name: /^Steer/ }).getAttribute("aria-checked")).toBe("true");
  });

  it("Enter while Claude works queues by default", async () => {
    await open({ state: "running", connected: true });
    type("later");
    await act(async () => {
      key("Enter");
    });
    expect(fake.sent()).toEqual([{ text: "later", mode: "queue" }]);
  });
});

describe("queued messages", () => {
  const queued = [
    { id: "user:1", text: "first follow-up" },
    { id: "user:2", text: "second follow-up" },
  ];

  it("Send now and Remove post unqueue", async () => {
    await open({ state: "idle", connected: false, queued });
    const list = screen.getByRole("region", { name: "Queued messages" });
    const items = within(list).getAllByRole("listitem");
    await act(async () => {
      fireEvent.click(within(items[0]).getByRole("button", { name: "Send now" }));
    });
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/unqueue", body: { id: "user:1", send: true } });
    await act(async () => {
      fireEvent.click(within(items[1]).getByRole("button", { name: "Remove" }));
    });
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/unqueue", body: { id: "user:2" } });
  });

  it("disables Send now while Claude works and keeps Remove", async () => {
    await open({ state: "running", connected: true, queued });
    const first = within(screen.getByRole("region", { name: "Queued messages" })).getAllByRole("listitem")[0];
    expect((within(first).getByRole("button", { name: "Send now" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(first).getByRole("button", { name: "Remove" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("toasts the reason when unqueue fails", async () => {
    fake.failPost = { suffix: "/chat/unqueue", message: "That message is no longer queued." };
    await open({ state: "idle", queued });
    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]);
    });
    expect(useToasts.getState().toasts[0]).toMatchObject({ kind: "error", title: "Couldn't remove the message", body: "That message is no longer queued." });
  });
});

describe("model and mode pickers", () => {
  it("the model picker posts the chosen model and returns focus to its button", async () => {
    await open({ model: "sonnet" });
    const trigger = screen.getByRole("button", { name: "Model: Sonnet" });
    await press("Model: Sonnet");
    expect(screen.getAllByRole("menuitemradio").map((i) => i.textContent)).toEqual(["Opus", "Sonnet", "Haiku"]);
    await press("Opus", "menuitemradio");
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/model", body: { model: "opus" } });
    expect(document.activeElement).toBe(trigger);
  });

  it("choosing the current model posts nothing", async () => {
    await open({ model: "sonnet" });
    await press("Model: Sonnet");
    await press("Sonnet", "menuitemradio");
    expect(fake.posts).toEqual([]);
  });

  it("the mode picker lists all five modes including auto, and a plain mode posts at once", async () => {
    await open({ mode: "default" });
    const trigger = screen.getByRole("button", { name: "Mode: Default" });
    await press("Mode: Default");
    const names = screen.getAllByRole("menuitemradio").map((i) => i.textContent);
    expect(names).toHaveLength(5);
    expect(names.some((n) => /^Auto/.test(n ?? ""))).toBe(true);
    expect(names.some((n) => /^Bypass/.test(n ?? ""))).toBe(true);
    await press(/^Plan/, "menuitemradio");
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/permission-mode", body: { mode: "plan" } });
    expect(document.activeElement).toBe(trigger);
  });

  it("auto needs a confirm with the task 26 text, cancel posts nothing and returns focus", async () => {
    await open({ mode: "default", connected: true });
    const trigger = screen.getByRole("button", { name: "Mode: Default" });
    await press("Mode: Default");
    await press(/^Auto/, "menuitemradio");
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain(FULL_CONTROL_TEXT);
    expect(dialog.textContent).not.toContain(BYPASS_RESTART_TEXT);
    await press("Cancel");
    expect(fake.posts).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await press("Mode: Default");
    await press(/^Auto/, "menuitemradio");
    await press("Use Auto mode");
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/permission-mode", body: { mode: "auto" } });
  });

  it("bypass on a connected chat adds the restart line, and an idle one does not", async () => {
    await open({ mode: "default", connected: true });
    await press("Mode: Default");
    await press(/^Bypass/, "menuitemradio");
    expect(screen.getByRole("dialog").textContent).toContain(FULL_CONTROL_TEXT);
    expect(screen.getByRole("dialog").textContent).toContain(BYPASS_RESTART_TEXT);
    await press("Use Bypass mode");
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/permission-mode", body: { mode: "bypassPermissions" } });
    cleanup();
    FakeSocket.instances = [];
    await open({ mode: "default", connected: false });
    await press("Mode: Default");
    await press(/^Bypass/, "menuitemradio");
    expect(screen.getByRole("dialog").textContent).not.toContain(BYPASS_RESTART_TEXT);
  });

  it("toasts when the mode change fails", async () => {
    fake.failPost = { suffix: "/chat/permission-mode", message: "Claude is busy" };
    await open({ mode: "default" });
    await press("Mode: Default");
    await press(/^Accept edits/, "menuitemradio");
    expect(useToasts.getState().toasts[0]).toMatchObject({ kind: "error", title: "Couldn't change the mode", body: "Claude is busy" });
  });
});

describe("@ mention picker", () => {
  it("lists the found paths and Enter inserts the highlighted one without sending", async () => {
    await open();
    type("look at @sr");
    const list = await screen.findByRole("listbox", { name: "Files in this workspace" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["src/app.py", "src/main.py"]);
    expect(fake.finds).toEqual(["sr"]);
    key("ArrowDown");
    key("Enter");
    expect(box().value).toBe("look at @src/main.py ");
    expect(fake.sent()).toEqual([]);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("a click picks a path and Escape closes the list without inserting", async () => {
    await open();
    type("@sr");
    fireEvent.click(await screen.findByRole("option", { name: "src/app.py" }));
    expect(box().value).toBe("@src/app.py ");
    type("@sr");
    await screen.findByRole("listbox");
    key("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box().value).toBe("@sr");
  });

  it("the Add file button starts a mention", async () => {
    await open();
    type("see");
    await press("Add file");
    expect(box().value).toBe("see @");
    expect(screen.getByText("Type to search this workspace's files.")).toBeTruthy();
  });
});

describe("slash picker", () => {
  it("/clear starts a new chat", async () => {
    await open();
    type("/cl");
    const option = await screen.findByRole("option", { name: /^\/clear/ });
    expect(option).toBeTruthy();
    await act(async () => {
      key("Enter");
    });
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/new", body: {} });
    expect(box().value).toBe("");
    expect(fake.sent()).toEqual([]);
  });

  it("/config shows the terminal toast with an Open shell button that opens a shell", async () => {
    const opened = vi.fn();
    const off = on("terminal:new-shell", opened);
    await open();
    type("/conf");
    await screen.findByRole("option", { name: /^\/config/ });
    await act(async () => {
      key("Enter");
    });
    const toast = useToasts.getState().toasts[0];
    expect(toast.title).toBe("/config needs Claude Code's own terminal. Open a shell and run claude there.");
    expect(toast.action?.label).toBe("Open shell");
    toast.action?.run();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(fake.sent()).toEqual([]);
    off();
  });

  it("a fully typed terminal-only command also maps instead of being sent", async () => {
    await open();
    type("/config");
    await act(async () => {
      key("Enter");
    });
    expect(useToasts.getState().toasts[0].action?.label).toBe("Open shell");
    expect(fake.sent()).toEqual([]);
  });

  it("a prompt command is inserted for you to finish and sent as text", async () => {
    await open();
    type("/comp");
    await screen.findByRole("option", { name: /^\/compact/ });
    fireEvent.click(screen.getByRole("option", { name: /^\/compact/ }));
    expect(box().value).toBe("/compact ");
    type("/compact focus on tests");
    await act(async () => {
      key("Enter");
    });
    expect(fake.sent()).toEqual([{ text: "/compact focus on tests", mode: "queue" }]);
  });

  it("the Commands button opens the list", async () => {
    await open();
    await press("Commands");
    expect(await screen.findByRole("listbox", { name: "Commands" })).toBeTruthy();
  });
});

describe("attachments", () => {
  it("uploads a dropped image, shows a chip and sends the stored name", async () => {
    await open();
    type("look");
    await drop([png()]);
    expect(fake.uploads.map((u) => u.path)).toEqual(["/api/ws/demo/chat/attachments?name=shot.png"]);
    const chips = screen.getByRole("list", { name: "Attachments" });
    expect(within(chips).getByText("shot.png")).toBeTruthy();
    expect(box().value).toBe("look");
    await act(async () => {
      key("Enter");
    });
    expect(fake.sent()).toEqual([{ text: "look", mode: "queue", attachments: ["20261117-000000-shot.png"] }]);
    expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
  });

  it("a chip's remove button drops the attachment before sending", async () => {
    await open();
    await drop([png()]);
    await press("Remove shot.png");
    expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
    type("plain");
    await act(async () => {
      key("Enter");
    });
    expect(fake.sent()).toEqual([{ text: "plain", mode: "queue" }]);
  });

  it("Attach opens the chooser and uploads what is chosen", async () => {
    await open();
    const input = screen.getByTestId("composer-file-input") as HTMLInputElement;
    const click = vi.spyOn(input, "click");
    await press("Attach");
    expect(click).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File([new Uint8Array(4)], "spec.pdf", { type: "application/pdf" })] } });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(within(screen.getByRole("list", { name: "Attachments" })).getByText("spec.pdf")).toBeTruthy();
  });

  it("uploads an image pasted from the clipboard and leaves a text paste alone", async () => {
    await open();
    await act(async () => {
      fireEvent.paste(box(), { clipboardData: { files: [new File([new Uint8Array(4)], "", { type: "image/png" })] } });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(fake.uploads[0].path).toBe("/api/ws/demo/chat/attachments?name=pasted.png");
    fireEvent.paste(box(), { clipboardData: { files: [] } });
    expect(fake.uploads).toHaveLength(1);
  });

  it("keeps a small text file inline as a fenced block", async () => {
    await open();
    const file = new File(["print(1)\n"], "run.py");
    Object.defineProperty(file, "text", { value: async () => "print(1)\n" });
    await drop([file]);
    expect(fake.uploads).toEqual([]);
    expect(box().value).toBe("run.py\n```py\nprint(1)\n```\n");
  });

  it("refuses a file over 20 MB and toasts the server's reason when an upload fails", async () => {
    await open();
    const huge = png();
    Object.defineProperty(huge, "size", { value: 21_000_000 });
    await drop([huge]);
    expect(fake.uploads).toEqual([]);
    expect(useToasts.getState().toasts[0].body).toContain("shot.png (over 20 MB)");
    useToasts.setState({ toasts: [] });
    fake.uploadError = new ApiError(422, "Hivemind can attach images, PDFs and text files.");
    await drop([png()]);
    expect(useToasts.getState().toasts[0]).toMatchObject({ kind: "error", body: "Hivemind can attach images, PDFs and text files." });
    expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
  });

  it("refuses an image over 5 MB before uploading and still uploads a 5 MB one", async () => {
    await open();
    const big = png();
    Object.defineProperty(big, "size", { value: 5 * 1024 * 1024 + 1 });
    await drop([big]);
    expect(fake.uploads).toEqual([]);
    expect(useToasts.getState().toasts[0]).toMatchObject({ kind: "error", title: "Couldn't attach shot.png", body: "Images can be at most 5 MB." });
    expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
    useToasts.setState({ toasts: [] });
    const edge = png();
    Object.defineProperty(edge, "size", { value: 5 * 1024 * 1024 });
    await drop([edge]);
    expect(fake.uploads).toHaveLength(1);
    expect(useToasts.getState().toasts).toEqual([]);
  });

  it("shows Uploading while a request runs", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    await open();
    const base = fake.upload.bind(fake);
    fake.upload = (async (path: string, file: Blob | ArrayBuffer) => {
      await gate;
      return base(path, file);
    }) as typeof fake.upload;
    await drop([png()]);
    expect((screen.getByRole("button", { name: "Uploading…" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.getByRole("button", { name: "Attach" })).toBeTruthy();
  });
});

describe("axe", () => {
  it("has no violations with a queue, a chip and the footer pickers", async () => {
    const { container } = await open({ state: "idle", model: "sonnet", mode: "default", queued: [{ id: "user:1", text: "later" }] });
    await drop([png()]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("has no violations while a picker or the Send menu is open", async () => {
    const { container } = await open({ state: "running", connected: true });
    type("@sr");
    await screen.findByRole("listbox");
    expect(await axeViolations(container)).toEqual([]);
    type("/cl");
    await screen.findByRole("option", { name: /^\/clear/ });
    expect(await axeViolations(container)).toEqual([]);
    type("steer me");
    await press("Send");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("has no violations with the mode menu open", async () => {
    const { container } = await open({ mode: "plan" });
    await press("Mode: Plan");
    expect(await axeViolations(container)).toEqual([]);
  });
});

const openItems = async (items: ChatItem[], state: Partial<ChatState> = {}, slug = "demo") => {
  const view = render(
    <>
      <ChatView slug={slug} visible />
      <Dialogs />
    </>,
  );
  await act(async () => {
    sock().deliver({ t: "snapshot", epoch: "e1", seq: 1, items, order: items.map((i) => i.id), state });
    sock().deliver({ t: "synced" });
  });
  return view;
};

const stored = () => JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "{}").state?.drafts ?? {};

describe("drafts", () => {
  it("keeps the unsent text and the attachment across unmount and remount", async () => {
    const first = await open();
    type("half a thought");
    await drop([png()]);
    expect(screen.getByRole("list", { name: "Attachments" })).toBeTruthy();
    first.unmount();
    await open();
    expect(box().value).toBe("half a thought");
    const chips = within(screen.getByRole("list", { name: "Attachments" })).getAllByRole("listitem");
    expect(chips).toHaveLength(1);
    expect(chips[0].textContent).toContain("shot.png");
    expect(useDrafts.getState().drafts.demo).toEqual({ text: "half a thought", attachments: ["20261117-000000-shot.png"] });
  });

  it("is saved under its own localStorage key", async () => {
    await open();
    type("saved text");
    expect(stored().demo.text).toBe("saved text");
    expect(Object.keys(localStorage)).toContain(DRAFT_KEY);
    expect(localStorage.getItem(DRAFT_KEY)).not.toContain("panelMode");
  });

  it("is cleared on send and comes back if the send fails", async () => {
    await open();
    await drop([png()]);
    type("send me");
    await act(async () => {
      key("Enter");
    });
    expect(fake.sent()).toEqual([{ text: "send me", mode: "queue", attachments: ["20261117-000000-shot.png"] }]);
    expect(useDrafts.getState().drafts.demo).toBeUndefined();
    expect(stored().demo).toBeUndefined();
    expect(box().value).toBe("");
    cleanup();
    fake.failPost = { suffix: "/chat/send", message: "Claude is busy." };
    await open();
    type("try again");
    await act(async () => {
      key("Enter");
    });
    expect(box().value).toBe("try again");
    expect(useDrafts.getState().drafts.demo.text).toBe("try again");
  });

  it("leaves the drafts of other workspaces alone", async () => {
    useChat.getState().reset("other");
    const first = await open({}, "demo");
    type("for demo");
    first.unmount();
    const second = await open({}, "other");
    expect(box().value).toBe("");
    type("for other");
    await act(async () => {
      key("Enter");
    });
    expect(useDrafts.getState().drafts.demo.text).toBe("for demo");
    expect(useDrafts.getState().drafts.other).toBeUndefined();
    expect(stored().demo.text).toBe("for demo");
    second.unmount();
    await open({}, "demo");
    expect(box().value).toBe("for demo");
  });

  it("drops an emptied draft and caps a saved draft at 20,000 characters", () => {
    useDrafts.getState().update("a", { text: "x".repeat(MAX_DRAFT + 500) });
    expect(stored().a.text).toHaveLength(MAX_DRAFT);
    useDrafts.getState().update("a", { text: "" });
    expect(stored().a).toBeUndefined();
    useDrafts.getState().update("b", { attachments: ["n.png"] });
    expect(stored().b).toEqual({ text: "", attachments: ["n.png"] });
  });

  it("keeps the 30 newest workspaces and drops the oldest", () => {
    for (let i = 0; i < MAX_DRAFTS + 2; i++) useDrafts.getState().update(`s${i}`, { text: `t${i}` });
    useDrafts.getState().update("s5", { text: "touched" });
    const names = Object.keys(stored());
    expect(names).toHaveLength(MAX_DRAFTS);
    expect(names).not.toContain("s0");
    expect(names).not.toContain("s1");
    expect(names).toContain("s5");
    expect(names[names.length - 1]).toBe("s5");
    expect(Object.keys(useDrafts.getState().drafts)).toHaveLength(MAX_DRAFTS);
  });

  it("restores from storage, cuts long text and ignores a damaged entry", async () => {
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ state: { drafts: { good: { text: "y".repeat(MAX_DRAFT + 10), attachments: ["a.png"] }, bad: { text: 4, attachments: [] }, worse: "x" } }, version: 1 }),
    );
    await useDrafts.persist.rehydrate();
    const drafts = useDrafts.getState().drafts;
    expect(Object.keys(drafts)).toEqual(["good"]);
    expect(drafts.good.text).toHaveLength(MAX_DRAFT);
    useDrafts.setState({ drafts: {} });
    localStorage.setItem(DRAFT_KEY, "{not json");
    await useDrafts.persist.rehydrate();
    expect(useDrafts.getState().drafts).toEqual({});
  });
});

describe("queued messages: steer and edit", () => {
  const queued = [
    { id: "user:1", text: "first follow-up" },
    { id: "user:2", text: "second follow-up", attachments: ["20261117-000000-shot.png"] },
  ];
  const item = (n: number) => within(screen.getByRole("region", { name: "Queued messages" })).getAllByRole("listitem")[n];

  it("Steer now posts unqueue with steer, while Claude works and while idle", async () => {
    await open({ state: "running", connected: true, queued });
    await act(async () => {
      fireEvent.click(within(item(0)).getByRole("button", { name: "Steer now" }));
    });
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/unqueue", body: { id: "user:1", steer: true } });
    expect(within(item(0)).getByRole("button", { name: "Steer now" }).getAttribute("title")).toContain("Claude restarts");
    cleanup();
    await open({ state: "idle", connected: false, queued });
    await act(async () => {
      fireEvent.click(within(item(1)).getByRole("button", { name: "Steer now" }));
    });
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/unqueue", body: { id: "user:2", steer: true } });
  });

  it("Edit removes the message from the queue and moves its text and files into the box", async () => {
    await open({ state: "running", connected: true, queued });
    await act(async () => {
      fireEvent.click(within(item(1)).getByRole("button", { name: "Edit" }));
    });
    expect(fake.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/unqueue", body: { id: "user:2" } });
    expect(box().value).toBe("second follow-up");
    expect(within(screen.getByRole("list", { name: "Attachments" })).getByText("shot.png")).toBeTruthy();
    expect(document.activeElement).toBe(box());
    await act(async () => {
      sock().deliver({ t: "event", seq: 2, type: "state", state: { queued: [queued[0]] } });
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(within(screen.getByRole("region", { name: "Queued messages" })).queryByText("second follow-up")).toBeNull();
  });

  it("Edit keeps what was already typed after the queued text", async () => {
    await open({ state: "running", connected: true, queued });
    type("already typed");
    await act(async () => {
      fireEvent.click(within(item(0)).getByRole("button", { name: "Edit" }));
    });
    expect(box().value).toBe("first follow-up\nalready typed");
  });

  it("Edit leaves the box alone and toasts when the message could not be removed", async () => {
    fake.failPost = { suffix: "/chat/unqueue", message: "That message is no longer queued." };
    await open({ state: "idle", queued });
    await act(async () => {
      fireEvent.click(within(item(0)).getByRole("button", { name: "Edit" }));
    });
    expect(box().value).toBe("");
    expect(useToasts.getState().toasts[0]).toMatchObject({ kind: "error", title: "Couldn't edit the message", body: "That message is no longer queued." });
  });
});

describe("image thumbnails", () => {
  const created: string[] = [];
  const revoked: string[] = [];
  const stored1 = "20261117-000000-shot.png";

  beforeEach(() => {
    created.length = 0;
    revoked.length = 0;
    let n = 0;
    URL.createObjectURL = vi.fn(() => {
      const url = `blob:fake/${++n}`;
      created.push(url);
      return url;
    });
    URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
  });

  afterEach(() => {
    Reflect.deleteProperty(URL, "createObjectURL");
    Reflect.deleteProperty(URL, "revokeObjectURL");
  });

  it("an image chip shows a thumbnail fetched through the attachments route, a PDF chip does not", async () => {
    await open();
    await drop([png(), new File([new Uint8Array(4)], "doc.pdf", { type: "application/pdf" })]);
    await flush();
    expect(fake.blobs).toEqual([`/api/ws/demo/chat/attachments/${stored1}`]);
    const chips = within(screen.getByRole("list", { name: "Attachments" })).getAllByRole("listitem");
    expect(chips).toHaveLength(2);
    const thumb = within(chips[0]).getByRole("button", { name: "View shot.png" });
    expect(thumb.querySelector("img")?.getAttribute("src")).toBe(created[0]);
    expect(within(chips[1]).queryByRole("button", { name: /^View/ })).toBeNull();
  });

  it("falls back to the file name alone when the image cannot be fetched", async () => {
    fake.blobFails = true;
    await open();
    await drop([png()]);
    await flush();
    expect(screen.getByText("shot.png")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "View shot.png" })).toBeNull();
    expect(created).toEqual([]);
  });

  it("a click opens the image at full size with the file name as alt text, and closing returns focus", async () => {
    const user = userEvent.setup();
    await open();
    await drop([png()]);
    await flush();
    const thumb = screen.getByRole("button", { name: "View shot.png" });
    await user.click(thumb);
    const dialog = screen.getByRole("dialog", { name: "shot.png" });
    const full = within(dialog).getByRole("img", { name: "shot.png" });
    expect(full.getAttribute("src")).toBe(created[0]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(thumb);
    await user.click(thumb);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(thumb);
  });

  it("user rows show the images they sent and the names of other files, and revoke the object URLs on unmount", async () => {
    const user = userEvent.setup();
    const view = await openItems([{ id: "user:1", kind: "user", text: "look at this", attachments: [stored1, "20261117-000000-notes.pdf"] }]);
    await flush();
    const row = document.querySelector(".chat-user") as HTMLElement;
    expect(row.querySelector(".chat-user-text")?.textContent).toBe("look at this");
    const thumb = within(row).getByRole("button", { name: "View shot.png" });
    expect(within(row).getByText("notes.pdf")).toBeTruthy();
    expect(fake.blobs).toEqual([`/api/ws/demo/chat/attachments/${stored1}`]);
    await user.click(thumb);
    expect(within(screen.getByRole("dialog")).getByRole("img", { name: "shot.png" }).getAttribute("src")).toBe(created[0]);
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(thumb);
    view.unmount();
    expect(revoked).toEqual(created);
  });

  it("a user row without attachments has no file list", async () => {
    await openItems([{ id: "user:1", kind: "user", text: "plain" }]);
    expect(document.querySelector(".chat-user-files")).toBeNull();
  });
});

describe("copy", () => {
  const writes: string[] = [];
  const REPLY = "Done, **fixed**.\n\n```py\nprint(1)\n```\n\nBye.";
  const live = () => document.querySelector('.sr-only[aria-live="polite"]') as HTMLElement;
  const reply = (extra: Partial<ChatItem> = {}): ChatItem => ({ id: "a1", kind: "assistant", text: REPLY, ...extra });

  beforeEach(() => {
    writes.length = 0;
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t: string) => void writes.push(t) }, configurable: true });
  });

  afterEach(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  });

  it("assistant rows have a Copy reply button that copies the raw markdown and announces Copied", async () => {
    await openItems([reply()]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy reply" }));
    });
    expect(writes).toEqual([REPLY]);
    expect(live().textContent?.trim()).toBe("Copied");
    const before = live().textContent;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy reply" }));
    });
    expect(writes).toEqual([REPLY, REPLY]);
    expect(live().textContent).not.toBe(before);
    expect(live().textContent?.trim()).toBe("Copied");
  });

  it("the Copy reply button is reachable by keyboard and revealed on hover and focus", async () => {
    await openItems([reply()]);
    const button = screen.getByRole("button", { name: "Copy reply" });
    expect(button.tabIndex).toBe(0);
    expect(button.getAttribute("title")).toBe("Copy reply");
    const css = readFileSync(join(SRC, "chat/ChatRows.css"), "utf8");
    expect(css).toMatch(/\.chat-assistant:hover \.chat-row-tools,\s*\.chat-assistant:focus-within \.chat-row-tools\s*\{\s*opacity: 1;/);
  });

  it("a reply that is still streaming has no Copy reply button", async () => {
    await openItems([reply({ streaming: true })]);
    expect(screen.queryByRole("button", { name: "Copy reply" })).toBeNull();
  });

  it("fenced code blocks get a Copy code button that copies only the code", async () => {
    await openItems([reply()]);
    const buttons = screen.getAllByRole("button", { name: "Copy code" });
    expect(buttons).toHaveLength(1);
    expect(buttons[0].closest("pre")).toBeTruthy();
    await act(async () => {
      fireEvent.click(buttons[0]);
    });
    expect(writes).toHaveLength(1);
    expect(writes[0].trim()).toBe("print(1)");
    expect(live().textContent?.trim()).toBe("Copied");
  });

  it("a reply without a code fence has no Copy code button", async () => {
    await openItems([reply({ text: "Just `inline` code." })]);
    expect(screen.queryByRole("button", { name: "Copy code" })).toBeNull();
  });

  it("toasts when the clipboard is not available", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    await openItems([reply()]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy reply" }));
    });
    expect(useToasts.getState().toasts[0]).toMatchObject({ kind: "error", title: "Couldn't copy" });
    expect(live().textContent?.trim()).toBe("");
  });
});

describe("axe with the composer extras", () => {
  it("has no violations with drafts, queued edit buttons, thumbnails, a user image row and copy buttons", async () => {
    URL.createObjectURL = vi.fn(() => "blob:fake/1");
    URL.revokeObjectURL = vi.fn();
    const { container } = await openItems(
      [
        { id: "user:1", kind: "user", text: "see", attachments: ["20261117-000000-shot.png"] },
        { id: "a1", kind: "assistant", text: "Done.\n\n```py\nprint(1)\n```" },
      ],
      { state: "idle", queued: [{ id: "user:2", text: "later" }] },
    );
    await drop([png()]);
    await flush();
    type("a draft");
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.setup().click(screen.getAllByRole("button", { name: "View shot.png" })[0]);
    expect(await axeViolations(document.body)).toEqual([]);
    Reflect.deleteProperty(URL, "createObjectURL");
    Reflect.deleteProperty(URL, "revokeObjectURL");
  });
});
