import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { CaptionStrip } from "@/components/shell/CaptionStrip";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { buildCommands } from "@/lib/commands";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import type { AppUpdate } from "@/lib/types";
import { useApp } from "@/store";
import { FIXTURES } from "./fixtures";

const base = (): AppUpdate => ({
  phase: "idle",
  mode: "build",
  head: "d8e1be6",
  installed_commit: "d8e1be6",
  desktop_changes: 0,
  desktop_dirty: false,
  python_stale: false,
  remote: null,
  busy: [],
  whats_new: [],
  available: true,
  reason: "",
  running: false,
  started: null,
  finished: null,
  exit_code: null,
  log: "",
  log_path: "C:/u/.hivemind/update.log",
});

let update: AppUpdate;
let checkResult: AppUpdate;
let postError: ApiError | null;

class FakeApi extends ApiClient {
  posts: { path: string; body: unknown }[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const bare = path.split("?")[0];
    if (bare === "/api/app/update/check") {
      this.posts.push({ path: bare, body });
      update = checkResult;
      return structuredClone(update) as T;
    }
    if (bare === "/api/app/update") {
      if (method === "POST") {
        this.posts.push({ path: bare, body });
        if (postError) throw postError;
        update = { ...update, running: true, phase: "building", message: "Building." };
      }
      return structuredClone(update) as T;
    }
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    if (method !== "GET") return { ok: true } as T;
    throw new Error(`no fixture for ${path}`);
  }
  updatePosts() {
    return this.posts.filter((p) => p.path === "/api/app/update").map((p) => p.body);
  }
}

let fake: FakeApi;

async function settle(ms = 60) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function mount() {
  render(
    <QueryClientProvider client={queryClient}>
      <CaptionStrip />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
}

const click = async (name: string | RegExp) => {
  fireEvent.click(await screen.findByRole("button", { name }));
  await settle();
};

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  update = base();
  checkResult = base();
  postError = null;
  useApp.setState({ slug: "demo", view: "team", widths: {} });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useDialogs.setState({ confirm: null });
  useToasts.setState({ toasts: [] });
});

describe("update button states", () => {
  const cases: [string, Partial<AppUpdate>, string][] = [
    ["idle", {}, "Check for updates"],
    ["update", { desktop_changes: 2, remote: { upstream: "origin/main", behind: 1, ahead: 0, checked: 1, error: "", subjects: [] } }, "Update (3)"],
    ["dirty", { desktop_dirty: true }, "Update"],
    ["python", { python_stale: true }, "Restart"],
    ["building", { running: true, phase: "building" }, "Building"],
    ["built", { phase: "built" }, "Restart to update"],
    ["installing", { running: true, phase: "installing" }, "Installing"],
    ["restarting", { running: true, phase: "restarting" }, "Restarting"],
    ["failed", { phase: "failed", exit_code: 1 }, "Update failed"],
  ];
  for (const [name, over, label] of cases) {
    it(`shows ${label} when ${name}`, async () => {
      update = { ...base(), ...over };
      await mount();
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    });
  }

  it("explains why it can't update when the source folder is missing", async () => {
    update = { ...base(), available: false, reason: "Hivemind isn't installed from a source folder." };
    await mount();
    const btn = screen.getByRole("button", { name: "Check for updates" });
    expect(btn.getAttribute("title")).toContain("not available here");
    fireEvent.click(btn);
    await settle();
    expect(fake.posts).toEqual([]);
  });
});

describe("check and build", () => {
  it("checks, then builds without pulling after you confirm", async () => {
    checkResult = { ...base(), desktop_changes: 2, whats_new: ["abc1234 feat(app): new thing"] };
    await mount();
    await click("Check for updates");
    expect(fake.posts[0].path).toBe("/api/app/update/check");
    expect(await screen.findByText(/What's new:/)).toBeTruthy();
    expect(screen.getByText(/abc1234 feat\(app\): new thing/)).toBeTruthy();
    expect(screen.queryByText(/commits behind/)).toBeNull();
    await click("Build");
    expect(fake.updatePosts()).toEqual([{ mode: "build", pull: false, keep_claude: false }]);
    expect(await screen.findByRole("button", { name: "Building" })).toBeTruthy();
  });

  it("shows the pull line and pulls first when the checkout is behind", async () => {
    checkResult = { ...base(), remote: { upstream: "origin/main", behind: 2, ahead: 0, checked: 1, error: "", subjects: ["a1b2c3d fix(app): x", "e4f5a6b feat(app): y"] } };
    await mount();
    await click("Check for updates");
    expect(await screen.findByText(/Your checkout is 2 commits behind origin\/main\. Hivemind pulls them first \(fast-forward only\)\./)).toBeTruthy();
    expect(screen.getByText(/a1b2c3d fix\(app\): x/)).toBeTruthy();
    await click("Pull and build");
    expect(fake.updatePosts()).toEqual([{ mode: "build", pull: true, keep_claude: false }]);
  });

  it("posts nothing after the check when you cancel", async () => {
    checkResult = { ...base(), desktop_changes: 1 };
    await mount();
    await click("Check for updates");
    await click("Cancel");
    expect(fake.updatePosts()).toEqual([]);
  });

  it("offers Rebuild anyway when nothing is new", async () => {
    await mount();
    await click("Check for updates");
    expect(useDialogs.getState().confirm).toBeNull();
    const t = useToasts.getState().toasts.find((x) => x.title === "Hivemind is up to date.");
    expect(t?.action?.label).toBe("Rebuild anyway");
    await act(async () => t?.action?.run());
    await settle();
    expect(fake.updatePosts()).toEqual([{ mode: "build", pull: false, keep_claude: false }]);
  });

  it("shows the server's detail when the update is refused", async () => {
    checkResult = { ...base(), desktop_changes: 1 };
    postError = new ApiError(409, "Your branch can't be fast-forwarded.");
    await mount();
    await click("Check for updates");
    await click("Build");
    const t = useToasts.getState().toasts.find((x) => x.title === "The update didn't start");
    expect(t?.body).toBe("Your branch can't be fast-forwarded.");
  });
});

describe("restart", () => {
  it("installs the build after you confirm", async () => {
    update = { ...base(), phase: "built" };
    await mount();
    await click("Restart to update");
    expect(await screen.findByText("Restart to update?")).toBeTruthy();
    expect(screen.getByText(/Hivemind closes, installs the new version and opens again\./)).toBeTruthy();
    await click("Restart now");
    expect(fake.updatePosts()).toEqual([{ mode: "install", pull: false, keep_claude: false }]);
  });

  it("names the workspaces where Claude is working", async () => {
    update = { ...base(), phase: "built", busy: ["Hivemind", "Demo"] };
    await mount();
    await click("Restart to update");
    expect(await screen.findByText(/Claude is working in: Hivemind, Demo\. A running turn stops/)).toBeTruthy();
  });

  it("restarts only when Python files changed", async () => {
    update = { ...base(), python_stale: true };
    await mount();
    await click("Restart");
    expect(await screen.findByText("Restart Hivemind?")).toBeTruthy();
    expect(screen.getByText(/Python files changed since this window started\. Restart to load them\./)).toBeTruthy();
    await click("Restart now");
    expect(fake.updatePosts()).toEqual([{ mode: "restart", pull: false, keep_claude: false }]);
  });

  it("only acts from the palette command when a build is ready", async () => {
    const cmd = buildCommands().find((c) => c.id === "app.restart-update")!;
    await act(async () => void cmd.run());
    await settle();
    expect(useDialogs.getState().confirm).toBeNull();
    update = { ...base(), phase: "built" };
    await act(async () => void cmd.run());
    await settle();
    expect(useDialogs.getState().confirm?.title).toBe("Restart to update?");
  });
});

describe("update log", () => {
  it("shows the log after a failed build and builds again on Try again", async () => {
    update = { ...base(), phase: "failed", mode: "build", exit_code: 1, log: "error: tauri build failed" };
    await mount();
    await click("Update failed");
    expect(await screen.findByText(/tauri build failed/)).toBeTruthy();
    await click("Try again");
    expect(fake.updatePosts()).toEqual([{ mode: "build", pull: false, keep_claude: false }]);
  });

  it("repeats a failed restart through the restart dialog", async () => {
    update = { ...base(), phase: "failed", mode: "restart", exit_code: 1, log: "Hivemind Desktop didn't close." };
    await mount();
    await click("Update failed");
    await click("Try again");
    expect(await screen.findByText("Restart Hivemind?")).toBeTruthy();
  });

  it("shows the log while building", async () => {
    update = { ...base(), running: true, phase: "building", log: "compiling..." };
    await mount();
    await click("Building");
    expect(await screen.findByText(/compiling/)).toBeTruthy();
  });
});
