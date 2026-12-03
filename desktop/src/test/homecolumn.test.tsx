import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { HomeColumn } from "@/views/HomeColumn";
import { axeViolations } from "./a11y";
import { FIXTURES } from "./fixtures";

let noApprovals = false;
let noNotes = false;
let created = false;
let calls: { method: string; path: string; body?: unknown }[] = [];

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const bare = path.split("?")[0];
    calls.push({ method, path: bare, body });
    if (method === "POST" && bare.endsWith("/notes")) created = true;
    if (method === "POST" && bare.endsWith("/notes")) return { id: "fresh", title: "Untitled", updated: Date.now() / 1000, preview: "", size: 0 } as T;
    if (method === "PUT" && bare.includes("/notes/")) return { id: "inbox", title: "Inbox", updated: Date.now() / 1000, preview: "", size: 0 } as T;
    if (method !== "GET") return { message: "ok" } as T;
    if (bare.endsWith("/notes") && noNotes) return [] as T;
    const fresh = { id: "fresh", title: "Untitled", updated: Date.now() / 1000 + 10, preview: "", size: 0 };
    if (created && bare.endsWith("/notes")) return [fresh, ...(FIXTURES.find(([re]) => re.test(bare))![1] as unknown[])] as T;
    if (created && bare.endsWith("/notes/fresh")) return { ...fresh, body: "" } as T;
    if (bare.endsWith("/approvals") && noApprovals) return [] as T;
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

const mount = async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <HomeColumn />
    </QueryClientProvider>,
  );
  await settle();
  return view;
};

beforeEach(() => {
  setApi(new FakeApi());
  noApprovals = false;
  noNotes = false;
  created = false;
  calls = [];
  useApp.setState({ slug: "demo", view: "chat", openPlan: null });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("HomeColumn", () => {
  it("lists the waiting approvals", async () => {
    await mount();
    const region = screen.getByRole("region", { name: "Waiting for approval" });
    expect(within(region).getByText("dev would like to run a command")).toBeTruthy();
    expect(within(region).getByText("git push")).toBeTruthy();
  });

  it("hides the approvals region when none are waiting", async () => {
    noApprovals = true;
    await mount();
    expect(screen.queryByRole("region", { name: "Waiting for approval" })).toBeNull();
  });

  it("shows every overview agent with a status word", async () => {
    await mount();
    const list = screen.getByRole("list", { name: "Agents" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(within(list).getByText("Explorer")).toBeTruthy();
    expect(within(list).getByText("Idle")).toBeTruthy();
  });

  it("focuses the terminal for the manager and opens the team from All agents", async () => {
    await mount();
    let focused = 0;
    const off = on("terminal:focus", () => focused++);
    const user = userEvent.setup();
    await user.click(within(screen.getByRole("list", { name: "Agents" })).getByRole("button", { name: /Manager/ }));
    off();
    expect(focused).toBe(1);
    await user.click(screen.getByRole("button", { name: "All agents" }));
    expect(useApp.getState().view).toBe("team");
  });

  it("shows no plan or pull request tiles and asks for neither", async () => {
    await mount();
    expect(screen.queryByRole("button", { name: /^Plan/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Pull requests/ })).toBeNull();
    expect(calls.some((c) => c.path.includes("/plans") || c.path.endsWith("/github/pulls"))).toBe(false);
  });

  it("shows the shells under the notes with their latest output", async () => {
    await mount();
    const card = screen.getByRole("heading", { name: "Shells" }).closest("section")!;
    const notes = screen.getByRole("heading", { name: "Notes" }).closest("section")!;
    expect(notes.compareDocumentPosition(card)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(card).getByText("1 running, 0 ended")).toBeTruthy();
    const list = within(card).getByRole("list", { name: "Shells" });
    expect(within(list).getByText("Metro bundler")).toBeTruthy();
    expect(within(list).getByText("running")).toBeTruthy();
    expect(within(list).getByRole("region", { name: "Latest output of Metro bundler" }).textContent).toBe("Metro waiting on http://localhost:8081");
    await userEvent.setup().click(within(card).getByRole("button", { name: "All shells" }));
    expect(useApp.getState().view).toBe("run");
  });

  it("shows the latest note in an editable box", async () => {
    await mount();
    const region = screen.getByRole("region", { name: "Notes" });
    const box = within(region).getByLabelText("Note text") as HTMLTextAreaElement;
    expect(box.value).toBe("- first idea about caching");
    expect(within(region).getByText("Inbox")).toBeTruthy();
    expect(within(region).getByRole("status").textContent).toMatch(/Saved/);
  });

  it("saves edits through the notes API and says so in words", async () => {
    await mount();
    const region = screen.getByRole("region", { name: "Notes" });
    const box = within(region).getByLabelText("Note text") as HTMLTextAreaElement;
    const user = userEvent.setup();
    await user.type(box, " more");
    expect(within(region).getByRole("status").textContent).toContain("Unsaved");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 900));
    });
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.path).toBe("/api/ws/demo/notes/inbox");
    expect(put?.body).toEqual({ title: "Inbox", body: "- first idea about caching more" });
    expect(within(region).getByRole("status").textContent).toMatch(/Saved/);
  });

  it("typing in the notes box does not reach the terminal or the shortcuts", async () => {
    await mount();
    let sent = 0;
    const off = on("terminal:send", () => sent++);
    const seen: string[] = [];
    const spy = (e: KeyboardEvent) => seen.push(e.key);
    window.addEventListener("keydown", spy);
    await userEvent.setup().type(within(screen.getByRole("region", { name: "Notes" })).getByLabelText("Note text"), "hello");
    window.removeEventListener("keydown", spy);
    off();
    expect(sent).toBe(0);
    expect(useApp.getState().view).toBe("chat");
    expect(useApp.getState().palette ?? null).toBeNull();
    expect(seen).toContain("h");
  });

  it("New note creates a note and opens it for typing", async () => {
    await mount();
    await userEvent.setup().click(screen.getByRole("button", { name: "New note" }));
    await settle();
    const post = calls.find((c) => c.method === "POST" && c.path.endsWith("/notes"));
    expect(post?.body).toEqual({ title: "Untitled", body: "" });
    expect(calls.some((c) => c.method === "GET" && c.path.endsWith("/notes/fresh"))).toBe(true);
    const box = within(screen.getByRole("region", { name: "Notes" })).getByLabelText("Note text");
    expect(document.activeElement).toBe(box);
  });

  it("All notes opens the Notes view", async () => {
    await mount();
    await userEvent.setup().click(screen.getByRole("button", { name: "All notes" }));
    expect(useApp.getState().view).toBe("notes");
  });

  it("creates the first note on first input when there are none", async () => {
    noNotes = true;
    await mount();
    const region = screen.getByRole("region", { name: "Notes" });
    const box = within(region).getByLabelText("Note text") as HTMLTextAreaElement;
    expect(box.value).toBe("");
    await userEvent.setup().type(box, "a");
    await settle();
    const posts = calls.filter((c) => c.method === "POST" && c.path.endsWith("/notes"));
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({ title: "Untitled", body: "a" });
  });

  it("has no axe violations", async () => {
    const { container } = await mount();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("has no axe violations with no notes yet", async () => {
    noNotes = true;
    const { container } = await mount();
    expect(await axeViolations(container)).toEqual([]);
  });
});
