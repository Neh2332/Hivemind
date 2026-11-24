import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MiniComposer } from "@/components/shell/MiniComposer";
import { ApiClient, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { useApp } from "@/store";
import { axeViolations } from "./a11y";

let sent: { text: string; submit?: boolean }[];
let off: () => void;

const box = () => screen.getByRole("textbox", { name: "Message to Claude" }) as HTMLTextAreaElement;

beforeEach(() => {
  sent = [];
  off = on("terminal:send", (p) => sent.push(p));
  useApp.setState({ slug: "demo", view: "board", panelMode: "hidden" });
});

afterEach(() => {
  off();
  cleanup();
});

describe("MiniComposer visibility", () => {
  it("shows on a section view with the panel hidden", () => {
    render(<MiniComposer />);
    expect(box()).toBeTruthy();
  });

  it("is hidden in the chat view", () => {
    useApp.setState({ view: "chat" });
    const { container } = render(<MiniComposer />);
    expect(container.querySelector(".hv-mini")).toBeNull();
  });

  it.each(["right", "bottom"] as const)("is hidden when the panel is %s", (panelMode) => {
    useApp.setState({ panelMode });
    const { container } = render(<MiniComposer />);
    expect(container.querySelector(".hv-mini")).toBeNull();
  });

  it("is hidden with no workspace open", () => {
    useApp.setState({ slug: null, view: "home" });
    const { container } = render(<MiniComposer />);
    expect(container.querySelector(".hv-mini")).toBeNull();
  });

  it("appears and disappears as the view changes", () => {
    const { container } = render(<MiniComposer />);
    expect(container.querySelector(".hv-mini")).toBeTruthy();
    act(() => useApp.setState({ view: "chat" }));
    expect(container.querySelector(".hv-mini")).toBeNull();
    act(() => useApp.setState({ view: "git" }));
    expect(container.querySelector(".hv-mini")).toBeTruthy();
  });
});

class UploadApi extends ApiClient {
  uploads: string[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async upload<T>(path: string): Promise<T> {
    this.uploads.push(path);
    return { ok: true } as T;
  }
}

describe("MiniComposer accessibility", () => {
  it("textarea has an accessible name", () => {
    render(<MiniComposer />);
    expect(box().getAttribute("aria-label")).toBe("Message to Claude");
    expect(screen.getByRole("form", { name: "Ask the hive" })).toBeTruthy();
  });

  it("there is a click path to attach a file", async () => {
    const fake = new UploadApi();
    setApi(fake);
    render(<MiniComposer />);
    fireEvent.change(box(), { target: { value: "look at" } });
    const attach = screen.getByRole("button", { name: "Attach a file…" });
    const input = document.querySelector('.hv-mini input[type="file"]') as HTMLInputElement;
    const clicked = vi.spyOn(input, "click").mockImplementation(() => {});
    fireEvent.click(attach);
    expect(clicked).toHaveBeenCalled();
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(fake.uploads).toEqual(["/api/ws/demo/files/upload?path=notes.txt&overwrite=false"]);
    expect(box().value).toBe("look at @notes.txt ");
    expect(sent).toEqual([]);
  });

  it("has no axe violations", async () => {
    const { container } = render(<MiniComposer />);
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("MiniComposer sending", () => {
  it("sends the trimmed text on Enter through terminal:send and clears the box", () => {
    render(<MiniComposer />);
    fireEvent.change(box(), { target: { value: "  fix the build  " } });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(sent).toEqual([{ text: "fix the build", submit: true }]);
    expect(box().value).toBe("");
  });

  it("sends from the Send button", () => {
    render(<MiniComposer />);
    fireEvent.change(box(), { target: { value: "review the diff" } });
    fireEvent.click(screen.getByRole("button", { name: "Send to Claude" }));
    expect(sent).toEqual([{ text: "review the diff", submit: true }]);
  });

  it("keeps a newline on Shift+Enter and sends nothing", () => {
    render(<MiniComposer />);
    fireEvent.change(box(), { target: { value: "one" } });
    const prevented = !fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    expect(prevented).toBe(false);
    expect(sent).toEqual([]);
    expect(box().value).toBe("one");
  });

  it("does not send while an input method is composing", () => {
    render(<MiniComposer />);
    fireEvent.change(box(), { target: { value: "にほん" } });
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    expect(sent).toEqual([]);
  });

  it("does nothing for an empty or blank box", () => {
    render(<MiniComposer />);
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.change(box(), { target: { value: "   \n " } });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(sent).toEqual([]);
    expect((screen.getByRole("button", { name: "Send to Claude" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
