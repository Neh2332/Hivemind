import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatView } from "@/chat/ChatView";
import { useDrafts } from "@/chat/drafts";
import type { SlashCommand } from "@/chat/slash";
import type { ChatItem, ChatState } from "@/chat/types";
import { setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { chatSetup, FakeApi, snapshot } from "./chatharness";
import { declarations, midnightVars, SRC } from "./cssvars";

vi.mock("@/terminal/XTermView", () => ({ XTermView: () => null }));

const COMMANDS: SlashCommand[] = [
  { name: "compact", description: "compact", source: "built-in", aliases: [], opens: "output" },
  { name: "review", description: "review", source: "built-in", aliases: [], opens: "turn" },
];

const CHATS = {
  chats: [{ id: "aaaaaaaa-1", started: "", updated: 0, first_prompt: "Tidy the sidebar", title: "Sidebar tidy-up", tasks: [], context_tokens: 0, total_tokens: 0, source: "transcript", chat_id: null }],
  last: null,
  running: null,
};

class A11yApi extends FakeApi {
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET" && path.endsWith("/commands")) return { commands: COMMANDS } as T;
    if (method === "GET" && path.includes("/files/find")) return { paths: ["src/app.py", "src/main.py"], truncated: false } as T;
    if (method === "GET" && path.endsWith("/chats")) return CHATS as T;
    if (method === "GET" && path.endsWith("/terminals")) return [] as T;
    return super.request<T>(method, path, body);
  }
}

let api: A11yApi;

const settle = (ms = 40) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const box = () => screen.getByRole("textbox", { name: "Message to Claude" }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });

const open = async (state: Partial<ChatState> = {}, items: ChatItem[] = []) => {
  const view = render(<ChatView slug="demo" visible />);
  await snapshot(items, state);
  return view;
};

beforeEach(() => {
  chatSetup();
  api = new A11yApi();
  setApi(api);
  localStorage.clear();
  useDrafts.setState({ drafts: {} });
  useApp.setState({ slug: "demo", view: "chat", panelMode: "right" });
  queryClient.clear();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("focus return in the composer", () => {
  it("the Commands picker hands focus to the message box when it opens, picks and closes", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "Commands" }));
    await settle();
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeTruthy();
    expect(document.activeElement).toBe(box());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull();
    expect(document.activeElement).toBe(box());
    await user.click(screen.getByRole("button", { name: "Commands" }));
    await settle();
    await user.click(within(screen.getByRole("listbox", { name: "Commands" })).getByRole("option", { name: /^\/review/ }));
    expect(box().value).toBe("/review ");
    expect(document.activeElement).toBe(box());
  });

  it("the @ file picker keeps focus in the message box after Add file, a pick and Escape", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "Add file" }));
    expect(box().value).toBe("@");
    expect(document.activeElement).toBe(box());
    type("@src");
    const list = await screen.findByRole("listbox", { name: "Files in this workspace" });
    await user.click(within(list).getByRole("option", { name: "src/app.py" }));
    expect(box().value).toBe("@src/app.py ");
    expect(document.activeElement).toBe(box());
    type("@sr");
    await screen.findByRole("listbox", { name: "Files in this workspace" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox", { name: "Files in this workspace" })).toBeNull();
    expect(document.activeElement).toBe(box());
  });

  it("the Steer and Queue menu returns focus to Send on Escape and to the message box after a choice", async () => {
    const user = userEvent.setup();
    await open({ state: "running", connected: true });
    type("next step");
    const trigger = screen.getByRole("button", { name: "Send" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    await user.click(trigger);
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(document.activeElement?.getAttribute("role")).toBe("menuitemradio");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await user.click(trigger);
    await user.click(screen.getByRole("menuitemradio", { name: /^Queue/ }));
    await settle();
    expect(api.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/send", body: { text: "next step", mode: "queue" } });
    expect(document.activeElement).toBe(box());
  });

  it("the Mode chip opens the permission wheel and Escape returns focus to the chip", async () => {
    const user = userEvent.setup();
    await open({ mode: "default" });
    const trigger = screen.getByRole("button", { name: "Mode: Default" });
    await user.click(trigger);
    expect(screen.getByRole("radiogroup", { name: "Permission mode" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("radiogroup", { name: "Permission mode" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe("focus return for the Chats dialog", () => {
  const panel = async () => {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <TerminalPanel slug="demo" visible />
      </QueryClientProvider>,
    );
    await settle();
    return view;
  };

  const openChats = async (user: ReturnType<typeof userEvent.setup>) => {
    const opener = screen.getByRole("button", { name: "Chats" });
    await user.click(opener);
    await settle();
    return { opener, dialog: screen.getByRole("dialog") };
  };

  it("moves focus into the dialog and gives it back on Escape", async () => {
    const user = userEvent.setup();
    await panel();
    const { opener, dialog } = await openChats(user);
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("gives focus back after Close", async () => {
    const user = userEvent.setup();
    await panel();
    const { opener, dialog } = await openChats(user);
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("gives focus back after Resume and after New chat", async () => {
    const user = userEvent.setup();
    await panel();
    const first = await openChats(user);
    await user.click(within(first.dialog).getByRole("button", { name: /Resume/ }));
    await settle();
    expect(api.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/resume", body: { session_id: "aaaaaaaa-1" } });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(first.opener);
    const second = await openChats(user);
    await user.click(within(second.dialog).getByRole("button", { name: /New chat/ }));
    await settle();
    expect(api.posts.at(-1)).toEqual({ path: "/api/ws/demo/chat/new", body: {} });
    expect(document.activeElement).toBe(second.opener);
  });
});

const CHAT_DIR = join(SRC, "chat");

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

const chatFiles = walk(CHAT_DIR);
const chatCss = chatFiles.filter((f) => f.endsWith(".css")).map((f) => readFileSync(f, "utf8").replace(/\r/g, ""));
const chatSource = chatFiles.filter((f) => /\.tsx?$/.test(f)).map((f) => ({ f, text: readFileSync(f, "utf8") }));
const styleSheet = (name: string) => readFileSync(join(SRC, "styles", name), "utf8").replace(/\r/g, "");

describe("target size", () => {
  const vars = midnightVars(false);
  const px = (value: string) => {
    const token = /^var\((--[\w-]+)\)$/.exec(value);
    return parseFloat(token ? (vars[token[1]] ?? "") : value);
  };
  const SIZE_PROPS = ["width", "height", "min-width", "min-height"];
  const sizeOf = (selector: string) => {
    const found = chatCss.map((css) => declarations(css, (s) => s === selector));
    const merged = Object.assign({}, ...found) as Record<string, string>;
    return Object.fromEntries(SIZE_PROPS.filter((p) => p in merged).map((p) => [p, merged[p]]));
  };

  it("keeps the control tokens at 24px or more", () => {
    for (const name of ["--control-sm", "--control-md", "--control-lg"]) expect(px(`var(${name})`), name).toBeGreaterThanOrEqual(24);
  });

  it("gives every chat button the Button size, at least 24px", () => {
    const button = readFileSync(join(SRC, "ui", "Button.css"), "utf8").replace(/\r/g, "");
    const btn = declarations(button, (s) => s === ".hm-btn");
    const sm = declarations(button, (s) => s === ".hm-btn--sm");
    expect(px(btn["min-height"])).toBeGreaterThanOrEqual(24);
    expect(px(sm["min-height"])).toBeGreaterThanOrEqual(24);
    const raw = chatSource.filter(({ text }) => /<button\b/.test(text)).map(({ f }) => f.slice(CHAT_DIR.length + 1).replace(/\\/g, "/"));
    const allowed = ["ChatHeader.tsx", "Thumb.tsx", "rows/DiffRow.tsx", "rows/FileLink.tsx", "AgentSwitcher.tsx", "Pickers.tsx", "rows/WorkLog.tsx", "rows/ToolRow.tsx", "rows/PrCard.tsx"];
    expect(raw.filter((f) => !allowed.includes(f))).toEqual([]);
  });

  it.each([".chat-filelink", ".chat-thumb", ".chat-question-option", ".composer-option"])("%s sets a tall enough hit area", (selector) => {
    const size = sizeOf(selector);
    expect(Object.keys(size), selector).toContain("min-height");
    for (const [prop, value] of Object.entries(size)) expect(px(value), `${selector} ${prop}`).toBeGreaterThanOrEqual(24);
  });

  it("never sizes a chat control below 24px", () => {
    const small: string[] = [];
    const CONTROL = /chat-(fold|tool-head|work-toggle|jump|filelink|thumb|question-option|queue-actions)|composer-(option|chip)|hm-btn|chat-(tab|tools-head|wheel-option|icon-btn|send|pr|ring-btn|model-chip|mode-chip|diff-more)(?![\w-])|sp-link(?![\w-])/;
    const homeColumn = readFileSync(join(SRC, "views", "HomeColumn.css"), "utf8").replace(/\r/g, "");
    for (const css of [...chatCss, homeColumn]) {
      for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!CONTROL.test(selectors)) continue;
        const sized = [...body.matchAll(/(?:^|[;\s])(width|height|min-width|min-height)\s*:\s*([^;]+)/g)];
        const height = sized.find((m) => m[1] === "height");
        const tall = height ? px(height[2].trim()) >= 24 : false;
        for (const m of sized) {
          const value = px(m[2].trim());
          if (m[1] === "min-height" && tall) continue;
          if (Number.isFinite(value) && value < 24) small.push(`${selectors.trim()} { ${m[1]}: ${m[2].trim()} }`);
        }
      }
    }
    expect(small).toEqual([]);
  });
});

describe("reduced motion and smooth scroll", () => {
  it("chat styles animate only through motion tokens", () => {
    const files = ["chat/ChatRows.css", "chat/ChatView.css", "chat/Composer.css", "chat/ChatHeader.css", "views/HomeColumn.css", "components/Shell.css"].filter((f) => existsSync(join(SRC, f)));
    expect(files).toContain("chat/ChatView.css");
    for (const file of files) {
      const css = readFileSync(join(SRC, file), "utf8").replace(/\r/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const [, prop, value] of css.matchAll(/(?:^|[\s;{])((?:transition|animation)[\w-]*)\s*:\s*([^;}]+)/g)) {
        expect(value, `${file} ${prop}`).not.toMatch(/\b\d*\.?\d+m?s\b|cubic-bezier\(/);
      }
      for (const [, name] of css.matchAll(/@keyframes\s+([\w-]+)/g)) expect(name, file).toMatch(/^(chat|hm)-/);
      expect(css, file).not.toMatch(/scroll-behavior\s*:/);
    }
  });

  it("pulses only through hm-pulse and spins nothing in the chat components", () => {
    for (const { f, text } of chatSource) {
      expect(text, f).not.toMatch(/className=["'`{][^"'`}]*(?<![\w-])(pulse|hv-pulse|spin|spinner|hv-in|hv-pop)(?![\w-])/);
      expect(text, f).not.toMatch(/behavior:\s*["']smooth["']/);
    }
  });

  it("switches off animation and smooth scrolling under the OS setting and Motion: reduce", () => {
    const base = styleSheet("base.css");
    const media = base.slice(base.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(media.slice(0, media.indexOf("}\n}") + 3)).toContain("scroll-behavior: auto !important");
    const reduce = base.slice(base.indexOf(':root[data-motion="reduce"] *,'));
    expect(reduce.slice(0, reduce.indexOf("}") + 1)).toContain("scroll-behavior: auto !important");
    const midnight = styleSheet("midnight.css");
    expect(midnight).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*{\s*:root\[data-design="midnight"\] \.hm-pulse\s*{\s*animation: none/);
  });

  it("Jump to latest moves the log without a smooth scroll", async () => {
    const scrollTo = vi.fn();
    const intoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, writable: true, value: scrollTo });
    Element.prototype.scrollIntoView = intoView;
    await open({}, [{ id: "u1", kind: "user", text: "go" }]);
    const log = screen.getByRole("log");
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
    log.scrollTop = 0;
    fireEvent.scroll(log);
    fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
    expect(log.scrollTop).toBe(2000);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    for (const call of [...scrollTo.mock.calls, ...intoView.mock.calls]) expect(JSON.stringify(call)).not.toContain("smooth");
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
});
