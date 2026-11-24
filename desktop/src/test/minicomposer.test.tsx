import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MiniComposer } from "@/components/shell/MiniComposer";
import { on } from "@/lib/bus";
import { useApp } from "@/store";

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
