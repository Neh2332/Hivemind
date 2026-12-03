import { type ChatItem, type ChatSnapshot, type ChatState, EMPTY_STATE } from "@/chat/types";
import { chat2000 } from "@/test/fixtures/chat2000";

const TITLE_MAX = 80;
const SESSION = "3c6d66d1-531d-4b1e-8117-a9001c12c568";
const KNOWN_REQUESTS = new Set(["preview-ask", "preview-question"]);
const MODELS = new Set(["opus", "sonnet", "haiku"]);
const MODES = new Set(["default", "acceptEdits", "plan", "auto", "bypassPermissions"]);
const ANSWER =
  "Two tests fail in parse.test.ts. The parser drops the last line when the input has no trailing newline, so the token count is one short.\n\n```ts\nconst lines = input.split(\"\\n\");\nif (lines.at(-1) === \"\") lines.pop();\n```\n\n- Fix the split in src/lib/parse.ts.\n- Re-run npm test.";

const fresh = (): ChatState => ({
  ...EMPTY_STATE,
  connected: true,
  model: "opus",
  answered_model: "claude-opus-4-7",
  session_id: SESSION,
  chat_id: "preview0chat",
  title: "Preview chat (sample data)",
  slash_commands: ["compact", "review"],
});

let current = fresh();
let queued = 0;

export function resetFakeChat(): void {
  current = fresh();
  queued = 0;
}

const reply = (body: unknown, status = 200) => ({ status, body });
const fail = (status: number, detail: string) => reply({ detail }, status);
const text = (v: unknown) => (typeof v === "string" ? v : "");

export function parseBody(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function chatRoute(name: string, body: Record<string, unknown>, raw: unknown, query: URLSearchParams): { status: number; body: unknown } {
  if (name === "attachments") {
    const file = (query.get("name") ?? "").trim();
    const size = raw instanceof Blob ? raw.size : 0;
    if (!file) return fail(422, "The file needs a name.");
    if (!size) return fail(422, "That file is empty.");
    return reply({ name: `20261203-120000-${file}`, path: `.hivemind/attachments/20261203-120000-${file}`, size, image: /\.(png|jpe?g|gif|webp)$/i.test(file) });
  }
  if (name === "earlier") return reply({ items: [] });
  if (name === "send") {
    if (!text(body.text)) return fail(422, "Type a message first.");
    if (body.mode === "queue" && current.state !== "idle") current.queued = [...current.queued, { id: `queued-${++queued}`, text: text(body.text) }];
    else current.state = "running";
  } else if (name === "model") {
    if (!MODELS.has(text(body.model))) return fail(422, "Unknown model.");
    current.model = text(body.model);
  } else if (name === "permission-mode") {
    if (!MODES.has(text(body.mode))) return fail(422, "Unknown mode.");
    current.mode = text(body.mode);
  } else if (name === "unqueue") {
    if (!current.queued.some((q) => q.id === body.id)) return fail(404, "No such queued message.");
    current.queued = current.queued.filter((q) => q.id !== body.id);
  } else if (name === "respond") {
    if (!KNOWN_REQUESTS.has(text(body.request_id))) return fail(404, "This request is unknown or already answered.");
  } else if (name === "rename") {
    const title = text(body.title).trim();
    if (title.length < 1 || title.length > TITLE_MAX) return fail(422, `The title must be 1 to ${TITLE_MAX} characters.`);
    current.title = title;
  } else if (name === "resume") {
    if (!/^[0-9a-fA-F-]{8,64}$/.test(text(body.session_id))) return fail(422, "Not a session id.");
    current = { ...fresh(), session_id: text(body.session_id), chat_id: null };
  } else if (name === "new") {
    current = fresh();
  } else if (name === "interrupt") {
    current.state = "idle";
  } else if (!["restart", "retry", "billing-dismiss"].includes(name)) {
    return fail(404, "Not Found");
  }
  return reply(structuredClone(current));
}

const stamp = (ms: number) => new Date(Date.parse("2026-12-03T12:00:00Z") + ms).toISOString();

export function previewSnapshot(): ChatSnapshot {
  const items = chat2000().slice(0, 20);
  return { epoch: "preview", seq: 1, items, order: items.map((i) => i.id), state: structuredClone(current) };
}

export function playChat(emit: (msg: object) => void): () => void {
  const timers: ReturnType<typeof setTimeout>[] = [];
  let seq = 1;
  let at = 0;
  const later = (ms: number, run: () => void) => {
    at += ms;
    timers.push(setTimeout(run, at));
  };
  const event = (body: object) => emit({ t: "event", seq: ++seq, ...body });
  const upsert = (item: ChatItem) => event({ type: "upsert", item });

  emit({ t: "snapshot", ...previewSnapshot() });
  emit({ t: "synced" });

  later(60, () => {
    event({ type: "state", state: { state: "running" } });
    upsert({ id: "preview-user", kind: "user", ts: stamp(0), text: "Run the tests and tell me what fails." });
  });
  later(60, () => upsert({ id: "preview-answer", kind: "assistant", ts: stamp(1000), model: "claude-opus-4-7", text: "", streaming: true }));
  ANSWER.split(/(?<= )/).forEach((chunk) => later(25, () => event({ type: "delta", id: "preview-answer", text: chunk })));
  later(40, () => upsert({ id: "preview-answer", kind: "assistant", ts: stamp(1000), model: "claude-opus-4-7", text: ANSWER, streaming: false }));
  later(40, () => upsert({ id: "preview-ask", kind: "request", ts: stamp(2000), request: { kind: "ask", rid: "preview-ask", tool_use_id: "toolu_preview", tool: "Bash", detail: "npm test", reason: "Claude Code is asking for permission.", state: "pending" } }));
  later(40, () =>
    upsert({
      id: "preview-question",
      kind: "request",
      ts: stamp(3000),
      request: {
        kind: "question",
        rid: "preview-question",
        questions: [{ question: "Which test runner should I use?", header: "Runner", multiSelect: false, options: [{ label: "vitest", description: "Already in the project" }, { label: "jest" }] }],
        state: "pending",
      },
    }),
  );
  later(40, () => event({ type: "state", state: { state: "waiting" } }));

  return () => timers.forEach(clearTimeout);
}
