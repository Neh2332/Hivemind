import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, setApi } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { NotesView } from "@/views/NotesView";
import { axeViolations } from "./a11y";

const now = Date.now() / 1000;
const NOTES = [
  { id: "inbox", title: "Inbox", updated: now, preview: "first idea", size: 20 },
  { id: "plan", title: "Launch plan", updated: now - 60, preview: "ship it", size: 7 },
];
const BODIES: Record<string, string> = { inbox: "- first idea about caching", plan: "ship it" };

let notes = NOTES;

class FakeApi extends ApiClient {
  calls: string[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    this.calls.push(`${method} ${path}`);
    const bare = path.split("?")[0];
    if (method === "GET" && bare.endsWith("/notes")) return structuredClone(notes) as T;
    const one = bare.match(/\/notes\/([a-z0-9-]+)$/);
    if (method === "GET" && one) {
      const meta = notes.find((n) => n.id === one[1])!;
      return { ...meta, body: BODIES[meta.id] } as T;
    }
    if (method !== "GET") return { ok: true, updated: now } as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  notes = NOTES;
  localStorage.clear();
  useApp.setState({ slug: "demo", view: "notes" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useDialogs.setState({ confirm: null });
});

async function settle(ms = 60) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function mountNotes() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <NotesView />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
  return view;
}

describe("Notes view", () => {
  it("is titled Notes", async () => {
    await mountNotes();
    expect(screen.getByRole("heading", { level: 1, name: "Notes" })).toBeTruthy();
  });

  it("notes has no axe violations", async () => {
    const { container } = await mountNotes();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("the editor has a label", async () => {
    await mountNotes();
    const editor = screen.getByLabelText("Note text");
    expect(editor.tagName).toBe("TEXTAREA");
    expect((editor as HTMLTextAreaElement).value).toBe("- first idea about caching");
    expect(screen.getByLabelText("Note title")).toBeTruthy();
    expect(screen.getByLabelText("Search notes")).toBeTruthy();
  });

  it("delete asks to confirm and says where the note goes", async () => {
    await mountNotes();
    fireEvent.click(screen.getByRole("button", { name: "Delete Inbox" }));
    await settle();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain(".hivemind/notes/.trash");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await settle();
    expect(fake.calls.some((c) => c.startsWith("DELETE"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Delete Inbox" }));
    await settle();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await settle();
    expect(fake.calls).toContain("DELETE /api/ws/demo/notes/inbox");
  });

  it("row actions include the item name", async () => {
    await mountNotes();
    const list = screen.getByRole("list", { name: "Notes" });
    expect(within(list).getByRole("button", { name: /^Inbox/ })).toBeTruthy();
    expect(within(list).getByRole("button", { name: /^Launch plan/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy Inbox" })).toBeTruthy();
  });

  it("arrow keys move through the notes and Enter opens one", async () => {
    await mountNotes();
    const user = userEvent.setup();
    const inbox = screen.getByRole("button", { name: /^Inbox/ });
    const plan = screen.getByRole("button", { name: /^Launch plan/ });
    expect(inbox.getAttribute("aria-current")).toBe("true");
    expect(plan.tabIndex).toBe(-1);
    inbox.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(plan);
    await user.keyboard("{Enter}");
    await settle();
    expect(plan.getAttribute("aria-current")).toBe("true");
    expect((screen.getByLabelText("Note text") as HTMLTextAreaElement).value).toBe("ship it");
  });

  it("Edit and Preview are the house segmented control", async () => {
    await mountNotes();
    const user = userEvent.setup();
    const group = screen.getByRole("radiogroup", { name: "Note view" });
    expect(group.classList.contains("hm-seg")).toBe(true);
    const edit = within(group).getByRole("radio", { name: "Edit" });
    expect(edit.getAttribute("aria-checked")).toBe("true");
    edit.focus();
    await user.keyboard("{ArrowRight}");
    const preview = within(group).getByRole("radio", { name: "Preview" });
    expect(document.activeElement).toBe(preview);
    expect(preview.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByLabelText("Note text")).toBeNull();
  });

  it("save state shows a symbol and a word", async () => {
    await mountNotes();
    const state = document.querySelector(".note-status") as HTMLElement;
    expect(state.querySelector('[aria-hidden="true"]')?.textContent).toBe("✓");
    expect(state.textContent).toMatch(/Saved/);
  });

  it("switching notes after a save sends one PUT", async () => {
    await mountNotes();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Note text"), " more");
    await settle(900);
    fireEvent.click(screen.getByRole("button", { name: /^Launch plan/ }));
    await settle();
    expect(fake.calls.filter((c) => c.startsWith("PUT"))).toHaveLength(1);
  });

  it("explains an empty notepad", async () => {
    notes = [];
    await mountNotes();
    expect(screen.getByRole("heading", { level: 2, name: "No notes yet" })).toBeTruthy();
    expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
  });
});
