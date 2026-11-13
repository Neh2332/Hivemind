import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FinishWatcher } from "@/components/FinishWatcher";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";

const played = vi.hoisted(() => vi.fn());
vi.mock("@/lib/chime", () => ({ playApproval: vi.fn(), playPromptFinished: played, unlockAudio: vi.fn() }));

let stops: { ts: string; type: string }[] = [];

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(_method: string, path: string): Promise<T> {
    if (path.includes("/events")) return structuredClone(stops) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

beforeAll(() => setApi(new FakeApi()));
beforeEach(() => {
  played.mockClear();
  stops = [{ ts: "2026-01-01T00:00:00Z", type: "stop" }];
  useApp.setState({ slug: "demo", finishChime: true });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
}

function mount() {
  return render(
    <QueryClientProvider client={queryClient}>
      <FinishWatcher />
    </QueryClientProvider>,
  );
}

describe("prompt finished sound", () => {
  it("stays quiet for the stop event that already existed", async () => {
    mount();
    await settle();
    expect(played).not.toHaveBeenCalled();
  });

  it("plays once when a newer stop event arrives", async () => {
    mount();
    await settle();
    stops = [{ ts: "2026-01-01T00:05:00Z", type: "stop" }];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["events", "demo"] });
    });
    await settle();
    expect(played).toHaveBeenCalledTimes(1);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["events", "demo"] });
    });
    await settle();
    expect(played).toHaveBeenCalledTimes(1);
  });

  it("plays for the first stop event in a workspace that had none", async () => {
    stops = [];
    mount();
    await settle();
    stops = [{ ts: "2026-01-01T00:05:00Z", type: "stop" }];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["events", "demo"] });
    });
    await settle();
    expect(played).toHaveBeenCalledTimes(1);
  });

  it("stays silent when the sound is off", async () => {
    useApp.setState({ finishChime: false });
    mount();
    await settle();
    stops = [{ ts: "2026-01-01T00:05:00Z", type: "stop" }];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["events", "demo"] });
    });
    await settle();
    expect(played).not.toHaveBeenCalled();
  });

  it("does not play when switching workspaces", async () => {
    mount();
    await settle();
    stops = [{ ts: "2026-02-02T00:00:00Z", type: "stop" }];
    await act(async () => {
      useApp.setState({ slug: "other" });
    });
    await settle();
    expect(played).not.toHaveBeenCalled();
  });
});
