import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { Composer } from "@/terminal/Composer";
import { useApp } from "@/store";

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    if (method === "GET" && path.endsWith("/commands")) {
      return { commands: [{ name: "compact", description: "Summarize", source: "built-in" }], truncated: false } as T;
    }
    return { paths: [], truncated: false } as T;
  }
}

const onSend = vi.fn(async (_text: string) => true);
const onStop = vi.fn();

const mount = () => render(<Composer slug="demo" busy={false} onSend={onSend} onStop={onStop} />);
const box = () => screen.getByRole("textbox", { name: "Message Claude" }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(box(), { key: k, ...init });
const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const send = async (value: string) => {
  type(value);
  key("Enter");
  await settle();
};
const history = () => useApp.getState().promptHistory.demo ?? [];

beforeEach(() => {
  vi.useFakeTimers();
  queryClient.clear();
  setApi(new FakeApi());
  useApp.setState({ promptHistory: {}, drafts: {} });
  onSend.mockClear();
  onSend.mockImplementation(async () => true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("prompt history", () => {
  it("Up recalls the last prompt and Down returns to the draft", async () => {
    mount();
    await send("first");
    await send("second");
    type("half typed");
    key("ArrowUp");
    expect(box().value).toBe("second");
    key("ArrowUp");
    expect(box().value).toBe("first");
    key("ArrowUp");
    expect(box().value).toBe("first");
    key("ArrowDown");
    expect(box().value).toBe("second");
    key("ArrowDown");
    expect(box().value).toBe("half typed");
  });

  it("Escape while browsing restores the draft", async () => {
    mount();
    await send("older");
    type("draft");
    key("ArrowUp");
    expect(box().value).toBe("older");
    key("Escape");
    expect(box().value).toBe("draft");
    key("ArrowDown");
    expect(box().value).toBe("draft");
  });

  it("Up does nothing when the history is empty or the caret is below the first line", async () => {
    mount();
    type("a\nb");
    key("ArrowUp");
    expect(box().value).toBe("a\nb");
    await send("sent");
    type("one\ntwo");
    box().setSelectionRange(7, 7);
    key("ArrowUp");
    expect(box().value).toBe("one\ntwo");
    box().setSelectionRange(1, 1);
    key("ArrowUp");
    expect(box().value).toBe("sent");
  });

  it("typing while browsing makes the recalled text the new draft", async () => {
    mount();
    await send("older");
    key("ArrowUp");
    type("older plus");
    key("ArrowDown");
    expect(box().value).toBe("older plus");
  });

  it("Up and Down move the picker, not the history, while the slash picker is open", async () => {
    mount();
    await send("old prompt");
    type("/co");
    await settle();
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeTruthy();
    key("ArrowUp");
    expect(box().value).toBe("/co");
  });

  it("keeps at most 50 entries, newest last, and skips a repeat of the newest", async () => {
    mount();
    for (let i = 1; i <= 55; i++) await send(`prompt ${i}`);
    await send("prompt 55");
    expect(history()).toHaveLength(50);
    expect(history()[0]).toBe("prompt 6");
    expect(history()[49]).toBe("prompt 55");
  });

  it("stores a 25,000-character prompt cut to 20,000", async () => {
    mount();
    await send("a".repeat(25_000));
    expect(history()[0]).toHaveLength(20_000);
    expect(onSend.mock.calls[0][0]).toHaveLength(25_000);
  });

  it("does not store a prompt that failed to send", async () => {
    onSend.mockImplementation(async () => false);
    mount();
    await send("lost");
    expect(history()).toEqual([]);
    expect(box().value).toBe("lost");
  });

  it("keeps working when localStorage throws", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    mount();
    await send("still works");
    type("next");
    await settle(300);
    key("ArrowUp");
    expect(box().value).toBe("still works");
  });
});

describe("drafts", () => {
  it("a draft survives unmount and remount", async () => {
    const first = mount();
    type("unfinished thought");
    await settle(300);
    first.unmount();
    mount();
    expect(box().value).toBe("unfinished thought");
  });

  it("saves 300 ms after the last change", async () => {
    mount();
    type("abc");
    await settle(299);
    expect(useApp.getState().drafts.demo).toBeUndefined();
    await settle(1);
    expect(useApp.getState().drafts.demo).toBe("abc");
  });

  it("clears the draft on send", async () => {
    mount();
    type("to send");
    await settle(300);
    expect(useApp.getState().drafts.demo).toBe("to send");
    key("Enter");
    await settle(300);
    expect(useApp.getState().drafts.demo).toBeUndefined();
  });

  it("does not save a 250,000-character draft", async () => {
    mount();
    type("x".repeat(250_000));
    await settle(300);
    expect(useApp.getState().drafts.demo).toBeUndefined();
  });

  it("keeps drafts separate per workspace", async () => {
    const view = mount();
    type("for demo");
    await settle(300);
    view.unmount();
    render(<Composer slug="other" busy={false} onSend={onSend} onStop={onStop} />);
    expect(box().value).toBe("");
  });
});
