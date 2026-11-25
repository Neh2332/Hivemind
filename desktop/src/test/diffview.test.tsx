import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiffView, splitRows, parseDiff } from "@/components/DiffView";
import { buildCommands } from "@/lib/commands";
import { useApp } from "@/store";
import { FileDiffBrowser } from "@/views/scm/FileDiffBrowser";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { axeViolations } from "./a11y";

const DIFF = "@@ -1,4 +1,2 @@\n keep\n-one\n-two\n-three\n+uno\n keep2";

beforeEach(() => {
  useApp.setState({ diffStyle: "split" });
});

afterEach(() => {
  cleanup();
  useApp.setState({ diffStyle: "unified" });
});

describe("split diff", () => {
  it("pairs a three-del, one-add run as three rows with two blank right cells", () => {
    const rows = splitRows(parseDiff("@@ -1,3 +1,1 @@\n-one\n-two\n-three\n+uno"));
    expect(rows.slice(1).map((r) => ("left" in r ? [r.left?.text, r.right?.text] : null))).toEqual([
      ["one", "uno"],
      ["two", undefined],
      ["three", undefined],
    ]);
    const { container } = render(<DiffView diff={"@@ -1,3 +1,1 @@\n-one\n-two\n-three\n+uno"} />);
    expect(container.querySelectorAll(".diff-row")).toHaveLength(3);
    expect(container.querySelectorAll(".diff-cell.blank")).toHaveLength(2);
  });

  it("shows context rows on both sides with both line numbers", () => {
    const { container } = render(<DiffView diff={DIFF} />);
    const first = container.querySelector(".diff-row")!;
    expect(Array.from(first.querySelectorAll(".diff-no")).map((e) => e.textContent)).toEqual(["1", "1"]);
    expect(Array.from(first.querySelectorAll(".diff-text")).map((e) => e.textContent)).toEqual(["keep", "keep"]);
  });

  it("calls onComment with the right line from either side", () => {
    const onComment = vi.fn();
    render(<DiffView diff={DIFF} onComment={onComment} />);
    fireEvent.click(screen.getByRole("button", { name: "Comment on removed line 2" }));
    expect(onComment.mock.calls[0][0]).toMatchObject({ kind: "del", text: "one", a: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Comment on line 2" }));
    expect(onComment.mock.calls[1][0]).toMatchObject({ kind: "add", text: "uno", b: 2 });
  });

  it("keeps the unified layout when unified", () => {
    useApp.setState({ diffStyle: "unified" });
    const { container } = render(<DiffView diff={DIFF} />);
    expect(container.querySelector(".diff-row")).toBeNull();
    expect(container.querySelectorAll(".diff-line.del")).toHaveLength(3);
  });
});

describe("diff accessibility", () => {
  it.each(["unified", "split"] as const)("added and removed lines carry symbols and words (%s)", (style) => {
    useApp.setState({ diffStyle: style });
    const { container } = render(<DiffView diff={DIFF} />);
    const add = container.querySelector(".diff-line.add .diff-sign")!;
    const del = container.querySelector(".diff-line.del .diff-sign")!;
    expect(add.textContent).toBe("+ added");
    expect(del.textContent).toBe("- removed");
    expect(add.querySelector(".sr-only")?.textContent).toBe(" added");
    expect(del.querySelector(".sr-only")?.textContent).toBe(" removed");
    expect(container.querySelector(".diff-line.add .diff-text")?.textContent).toBe("uno");
  });

  it("the diff is marked as a two-dimensional scroll area", () => {
    const { container } = render(<DiffView diff={DIFF} />);
    expect(container.querySelector(".diff")?.hasAttribute("data-scroll-2d")).toBe(true);
  });

  it("the diff has no axe violations with comment buttons", async () => {
    const { container } = render(<DiffView diff={DIFF} onComment={() => undefined} />);
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("diff style toggle", () => {
  it("buttons switch and persist the style, and palette commands match", async () => {
    useApp.setState({ diffStyle: "unified" });
    const qc = new QueryClient();
    render(
      <QueryClientProvider client={qc}>
        <FileDiffBrowser files={[]} queryKey={["t"]} load={async () => ""} />
      </QueryClientProvider>,
    );
    const split = screen.getByRole("button", { name: "Side by side" });
    expect(split.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(split);
    expect(useApp.getState().diffStyle).toBe("split");
    expect(screen.getByRole("button", { name: "Side by side" }).getAttribute("aria-pressed")).toBe("true");
    expect(JSON.parse(localStorage.getItem("hivemind.app")!).state.diffStyle).toBe("split");
    fireEvent.click(screen.getByRole("button", { name: "Unified" }));
    expect(useApp.getState().diffStyle).toBe("unified");
    const cmd = (id: string) => buildCommands().find((c) => c.id === id)!;
    await act(async () => cmd("diff.split").run());
    expect(useApp.getState().diffStyle).toBe("split");
    await act(async () => cmd("diff.unified").run());
    expect(useApp.getState().diffStyle).toBe("unified");
  });
});
