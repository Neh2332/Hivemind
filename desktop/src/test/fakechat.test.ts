import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeFetch, installFakeApi } from "@/dev/fakeApi";
import { resetFakeChat } from "@/dev/fakeChat";

const BASE = "http://127.0.0.1:1/api/ws/demo/chat";

let uninstall: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  uninstall = installFakeApi();
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  vi.useRealTimers();
});

const post = async (name: string, body: unknown = {}, query = "") => {
  const res = await fakeFetch(`${BASE}/${name}${query}`, { method: "POST", body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("fake chat socket", () => {
  it("sends a snapshot and synced, then a streamed answer, an approval and a question", async () => {
    const got: Record<string, unknown>[] = [];
    const w = new WebSocket("ws://127.0.0.1:1/api/chat/demo?token=x");
    w.onmessage = (ev) => got.push(JSON.parse(ev.data));
    await vi.advanceTimersByTimeAsync(10);
    expect(got).toEqual([]);

    w.send(JSON.stringify({ t: "subscribe" }));
    await vi.advanceTimersByTimeAsync(5000);

    expect(got[0]).toMatchObject({ t: "snapshot", epoch: "preview" });
    expect((got[0].order as string[]).length).toBeGreaterThan(0);
    expect((got[0].state as { title: string }).title).toContain("sample data");
    expect(got[1]).toEqual({ t: "synced" });

    const events = got.slice(2) as { t: string; seq: number; type: string; id?: string; text?: string; item?: { id: string; text?: string; streaming?: boolean; request?: { kind: string; state: string } } }[];
    expect(events.every((e) => e.t === "event")).toBe(true);
    const seqs = events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(seqs[0]).toBeGreaterThan(got[0].seq as number);

    const deltas = events.filter((e) => e.type === "delta");
    expect(deltas.length).toBeGreaterThan(5);
    const final = events.filter((e) => e.type === "upsert" && e.item?.id === "preview-answer" && e.item.streaming === false).at(-1);
    expect(deltas.map((d) => d.text).join("")).toBe(final?.item?.text);
    expect(events.findIndex((e) => e.type === "delta")).toBeLessThan(events.indexOf(final!));

    const requests = events.filter((e) => e.item?.request).map((e) => `${e.item?.request?.kind}:${e.item?.request?.state}`);
    expect(requests).toEqual(["ask:pending", "question:pending"]);
    expect(events.at(-1)).toMatchObject({ type: "state", state: { state: "waiting" } });
    w.close();
  });

  it("stops sending after close", async () => {
    const got: unknown[] = [];
    const w = new WebSocket("ws://127.0.0.1:1/api/chat/demo?token=x");
    w.onmessage = (ev) => got.push(JSON.parse(ev.data));
    await vi.advanceTimersByTimeAsync(10);
    w.send(JSON.stringify({ t: "subscribe" }));
    await vi.advanceTimersByTimeAsync(100);
    w.close();
    const seen = got.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(got.length).toBe(seen);
  });
});

describe("fake chat scenes", () => {
  const play = async (scene: string) => {
    uninstall?.();
    uninstall = installFakeApi({ scene });
    const got: Record<string, unknown>[] = [];
    const w = new WebSocket("ws://127.0.0.1:1/api/chat/demo?token=x");
    w.onmessage = (ev) => got.push(JSON.parse(ev.data));
    await vi.advanceTimersByTimeAsync(10);
    w.send(JSON.stringify({ t: "subscribe" }));
    await vi.advanceTimersByTimeAsync(5000);
    w.close();
    return { got, items: (got[0].items as { id: string; kind: string; tool?: { name: string; status: string } }[]) ?? [] };
  };

  it("scene=approval serves one approval tied to a tool", async () => {
    const { got, items } = await play("approval");
    expect(got.map((m) => m.t)).toEqual(["snapshot", "synced"]);
    const res = await fakeFetch("http://127.0.0.1:1/api/ws/demo/approvals");
    const approvals = (await res.json()) as { tool_use_id: string; session: string }[];
    expect(approvals).toHaveLength(1);
    expect(items.find((i) => i.id === approvals[0].tool_use_id)?.tool).toMatchObject({ name: "Bash", status: "running" });
    expect(approvals[0].session).toBe(((got[0].state as { session_id: string }).session_id).slice(0, 8));
  });

  it("scene=tools-error has one failed tool", async () => {
    const { items } = await play("tools-error");
    const tools = items.filter((i) => i.kind === "tool");
    expect(tools.map((t) => t.tool?.name)).toEqual(["Read", "Grep", "Bash"]);
    expect(tools.filter((t) => t.tool?.status === "error")).toHaveLength(1);
  });

  it("serves no approvals outside the approval scene", async () => {
    await play("long");
    const res = await fakeFetch("http://127.0.0.1:1/api/ws/demo/approvals");
    expect(await res.json()).toEqual([]);
  });
});

describe("fake chat routes", () => {
  beforeEach(() => resetFakeChat());

  it("answers the state routes with the public state", async () => {
    expect(await post("model", { model: "sonnet" })).toMatchObject({ status: 200, body: { model: "sonnet", connected: true } });
    expect(await post("permission-mode", { mode: "plan" })).toMatchObject({ status: 200, body: { mode: "plan" } });
    expect(await post("rename", { title: "  New name " })).toMatchObject({ status: 200, body: { title: "New name" } });
    expect(await post("send", { text: "hi", mode: "start" })).toMatchObject({ status: 200, body: { state: "running" } });
    expect(await post("interrupt")).toMatchObject({ status: 200, body: { state: "idle" } });
    for (const name of ["restart", "retry", "new", "billing-dismiss"]) expect(await post(name)).toMatchObject({ status: 200, body: { connected: true } });
    expect(await post("resume", { session_id: "11111111-2222-3333-4444-555555555555" })).toMatchObject({ status: 200, body: { session_id: "11111111-2222-3333-4444-555555555555" } });
  });

  it("refuses bad input like the server does", async () => {
    expect((await post("model", { model: "gpt" })).status).toBe(422);
    expect((await post("permission-mode", { mode: "yolo" })).status).toBe(422);
    expect((await post("rename", { title: " " })).status).toBe(422);
    expect((await post("send", { text: "" })).status).toBe(422);
    expect((await post("resume", { session_id: "nope" })).status).toBe(422);
    expect((await post("respond", { request_id: "gone" })).status).toBe(404);
    expect((await post("unqueue", { id: "gone" })).status).toBe(404);
    expect((await post("nothing")).status).toBe(404);
  });

  it("queues a message while busy and removes it on unqueue", async () => {
    await post("send", { text: "first", mode: "start" });
    const queued = await post("send", { text: "second", mode: "queue" });
    const [item] = queued.body.queued as { id: string; text: string }[];
    expect(item.text).toBe("second");
    expect((await post("unqueue", { id: item.id })).body.queued).toEqual([]);
  });

  it("accepts the preview request ids, earlier and attachments", async () => {
    expect((await post("respond", { request_id: "preview-ask", decision: "allow" })).status).toBe(200);
    expect(await post("earlier", { before: "item-0000", limit: 10 })).toMatchObject({ status: 200, body: { items: [] } });
    const res = await fakeFetch(`${BASE}/attachments?name=shot.png`, { method: "POST", body: new Blob(["x"]) });
    expect(await res.json()).toMatchObject({ size: 1, image: true, name: expect.stringContaining("shot.png") });
    const empty = await fakeFetch(`${BASE}/attachments?name=a.txt`, { method: "POST", body: new Blob([]) });
    expect(empty.status).toBe(422);
  });
});
