import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellAlerts } from "@/components/shell/ShellAlerts";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { queryClient, useAutoApprove } from "@/lib/queries";
import { LiveStream, setStream } from "@/lib/stream";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { SecurityView } from "@/views/SecurityView";
import { FIXTURES } from "./fixtures";

const RULE = { id: "0123456789abcdef", tool: "Bash", detail: "git status", length: 10 };

class FakeApi extends ApiClient {
  calls: string[] = [];
  bodies: unknown[] = [];
  security: unknown[] | null = null;
  rules: unknown[] = [];
  auto: { on: boolean; until: number } | "fail" = { on: false, until: 0 };
  deleteStatus = 200;
  autoPostError: ApiError | null = null;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.calls.push(`${method} ${path}`);
    this.bodies.push(body);
    if (path === "/api/approvals/auto") {
      if (method === "POST" && this.autoPostError) throw this.autoPostError;
      if (this.auto === "fail") throw new ApiError(500, "down");
      return structuredClone(this.auto) as T;
    }
    if (method === "DELETE" && this.deleteStatus === 404) throw new ApiError(404, "That rule is no longer saved.");
    if (method !== "GET") return { ok: true, message: "done" } as T;
    if (path.endsWith("/approvals/always")) return { rules: structuredClone(this.rules) } as T;
    if (path.endsWith("/security") && this.security) return structuredClone(this.security) as T;
    for (const [re, value] of FIXTURES) if (re.test(path.split("?")[0])) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;
const settle = (ms = 60) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
const wrap = (node: React.ReactNode) => <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>;
const toastTitles = () => useToasts.getState().toasts.map((t) => t.title);

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  setStream(new LiveStream(fake));
  useApp.setState({ slug: "demo", view: "security" });
  useToasts.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useDialogs.setState({ confirm: null });
  vi.useRealTimers();
});

describe("SecurityView", () => {
  it("answers a finding by its id", async () => {
    render(wrap(<SecurityView />));
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Allow" }));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(fake.calls.some((c) => c.startsWith("POST ") && c.endsWith("/security/20260101T000000Z-0123456789abcdef"))).toBe(true);
  });

  it("shows both sections when nothing is flagged", async () => {
    fake.security = [];
    render(wrap(<SecurityView />));
    await settle();
    expect(screen.getByText("Nothing flagged")).toBeTruthy();
    expect(screen.getByText("Always allowed")).toBeTruthy();
    expect(screen.getByText("Nothing is always allowed in this workspace.")).toBeTruthy();
    expect(screen.getByText("Auto-approve")).toBeTruthy();
    expect(screen.getByText("● Off")).toBeTruthy();
  });

  it("asks before removing a rule and deletes it by id", async () => {
    fake.rules = [RULE];
    render(wrap(<SecurityView />));
    await settle();
    expect(screen.getByText("Bash · git status")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await settle(10);
    const req = useDialogs.getState().confirm!;
    expect(req.body).toBe("Stop always allowing this? Hivemind asks again next time.");
    expect(fake.calls.some((c) => c.startsWith("DELETE"))).toBe(false);
    await act(async () => req.resolve("ok"));
    await settle();
    expect(fake.calls).toContain(`DELETE /api/ws/demo/approvals/always/${RULE.id}`);
  });

  it("does not delete when the confirm is cancelled", async () => {
    fake.rules = [RULE];
    render(wrap(<SecurityView />));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await settle(10);
    await act(async () => useDialogs.getState().confirm!.resolve(null));
    await settle();
    expect(fake.calls.some((c) => c.startsWith("DELETE"))).toBe(false);
  });

  it("shows a toast and refreshes when the rule is already gone", async () => {
    fake.rules = [RULE];
    fake.deleteStatus = 404;
    render(wrap(<SecurityView />));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await settle(10);
    fake.rules = [];
    await act(async () => useDialogs.getState().confirm!.resolve("ok"));
    await settle();
    expect(toastTitles()).toContain("That rule is no longer saved.");
    expect(screen.getByText("Nothing is always allowed in this workspace.")).toBeTruthy();
  });

  it("warns, defaults to one hour and refuses bad hours before posting", async () => {
    render(wrap(<SecurityView />));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Turn on…" }));
    await settle(10);
    expect(screen.getByText(/every workspace/)).toBeTruthy();
    expect(screen.getByText(/pushes/)).toBeTruthy();
    const input = screen.getByLabelText(/Hours/) as HTMLInputElement;
    expect(input.value).toBe("1");
    for (const bad of ["abc", "100", "0.1", "", "Infinity"]) {
      fireEvent.change(input, { target: { value: bad } });
      fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
      await settle(10);
      expect(screen.getByRole("alert").textContent).toContain("0.25 to 72");
    }
    expect(fake.calls.some((c) => c.startsWith("POST /api/approvals/auto"))).toBe(false);
    fireEvent.change(input, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await settle();
    const at = fake.calls.indexOf("POST /api/approvals/auto");
    expect(at).toBeGreaterThan(-1);
    expect(fake.bodies[at]).toEqual({ on: true, hours: 2 });
    expect(screen.queryByLabelText(/Hours/)).toBeNull();
  });

  it("shows the server's 422 text in the dialog", async () => {
    fake.autoPostError = new ApiError(422, "Input should be less than or equal to 72");
    render(wrap(<SecurityView />));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Turn on…" }));
    await settle(10);
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Input should be less than or equal to 72");
  });

  it("shows the state from the server and turns it off", async () => {
    fake.auto = { on: true, until: Date.now() / 1000 + 3600 };
    render(wrap(<SecurityView />));
    await settle();
    expect(screen.getByText(/⚠ On until/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await settle();
    const at = fake.calls.indexOf("POST /api/approvals/auto");
    expect(fake.bodies[at]).toEqual({ on: false });
  });

  it("says the status is unknown when the fetch fails", async () => {
    fake.auto = "fail";
    render(wrap(<SecurityView />));
    await settle();
    expect(screen.getByText("? Status unknown")).toBeTruthy();
  });
});

describe("auto-approve chip", () => {
  it("shows the word and symbol while on and opens Security", async () => {
    useApp.setState({ view: "home" });
    fake.auto = { on: true, until: Date.now() / 1000 + 3600 };
    render(wrap(<ShellAlerts />));
    await settle(80);
    const chip = await screen.findByRole("button", { name: /Auto-approve on/ });
    fireEvent.click(chip);
    expect(useApp.getState().view).toBe("security");
  });

  it("shows nothing while off", async () => {
    render(wrap(<ShellAlerts />));
    await settle(80);
    expect(screen.queryByText(/Auto-approve/)).toBeNull();
  });

  it("says the status is unknown when the fetch fails", async () => {
    fake.auto = "fail";
    render(wrap(<ShellAlerts />));
    await settle(80);
    expect(screen.getByText("Auto-approve unknown")).toBeTruthy();
  });
});

describe("useAutoApprove", () => {
  it("refetches once the window ends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    fake.auto = { on: true, until: Date.now() / 1000 + 10 };
    renderHook(() => useAutoApprove(), { wrapper: ({ children }) => wrap(children) });
    const gets = () => fake.calls.filter((c) => c === "GET /api/approvals/auto").length;
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
    expect(gets()).toBe(1);
    await act(async () => void (await vi.advanceTimersByTimeAsync(5000)));
    expect(gets()).toBe(1);
    fake.auto = { on: false, until: 0 };
    await act(async () => void (await vi.advanceTimersByTimeAsync(6500)));
    expect(gets()).toBe(2);
  });
});
