import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatView } from "@/chat/ChatView";
import { BYPASS_RESTART_TEXT, FULL_CONTROL_TEXT } from "@/chat/Pickers";
import type { SlashCommand } from "@/chat/slash";
import { useChat } from "@/chat/store";
import type { ChatState } from "@/chat/types";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { useDialogs } from "@/lib/dialogs";
import { useToasts } from "@/lib/toast";
import { axeViolations } from "./a11y";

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
