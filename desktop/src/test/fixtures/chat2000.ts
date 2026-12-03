import type { ChatItem, ChatToolInfo } from "@/chat/types";

const TURNS = 100;
const START = Date.parse("2026-12-01T09:00:00Z");

function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FILES = ["src/app/main.ts", "src/lib/parse.ts", "src/views/Home.tsx", "tests/parse.test.ts", "src/store.ts", "docs/notes.md"];
const COMMANDS = ["npm test", "npx tsc --noEmit", "git status --short", "rg TODO src", "npm run build"];
const ASKS = ["Why does the parser drop the last line?", "Add a retry to the fetch helper.", "Rename the store selector and fix the callers.", "Explain the failing test in parse.test.ts.", "Split the Home view into two components."];
const WORDS = "the parser reads each line then returns a list of tokens and the caller checks the length before it writes the result to the store".split(" ");

const sentence = (rand: () => number, n: number) =>
  Array.from({ length: n }, () => WORDS[Math.floor(rand() * WORDS.length)])
    .join(" ")
    .replace(/^./, (c) => c.toUpperCase())
    .concat(".");

const code = (rand: () => number) =>
  ["```ts", `export function step${Math.floor(rand() * 90)}(input: string[]): number {`, "  let total = 0;", "  for (const line of input) total += line.length;", "  return total;", "}", "```"].join("\n");

function answer(rand: () => number): string {
  const parts = [sentence(rand, 12 + Math.floor(rand() * 20))];
  if (rand() < 0.6) parts.push(code(rand));
  parts.push(`- ${sentence(rand, 6)}\n- ${sentence(rand, 7)}`);
  if (rand() < 0.5) parts.push(sentence(rand, 18));
  return parts.join("\n\n");
}

export function chat2000(seed = 25): ChatItem[] {
  const rand = seeded(seed);
  const out: ChatItem[] = [];
  const push = (item: Omit<ChatItem, "id" | "ts">) => {
    const n = out.length;
    out.push({ id: `item-${String(n).padStart(4, "0")}`, ts: new Date(START + n * 4000).toISOString(), ...item });
  };
  const pick = <T,>(list: T[]): T => list[Math.floor(rand() * list.length)];
  const tool = (info: ChatToolInfo) => push({ kind: "tool", tool: info });
  const read = () => {
    const path = pick(FILES);
    tool({ name: "Read", detail: path, input: { file_path: path }, status: "done", output: sentence(rand, 30) });
  };
  const bash = () => {
    const command = pick(COMMANDS);
    tool({ name: "Bash", detail: command, command, status: rand() < 0.1 ? "error" : "done", output: `${sentence(rand, 25)}\n${sentence(rand, 25)}` });
  };
  const edit = () => {
    const path = pick(FILES);
    const hunks = [{ old_start: 10, old_lines: 3, new_start: 10, new_lines: 4, lines: [" const a = 1;", `-const b = ${Math.floor(rand() * 9)};`, "+const b = 2;", "+const c = 3;", " return a;"] }];
    tool({ name: "Edit", detail: path, path, hunks, input: { file_path: path, old_string: "const b", new_string: "const b" }, status: "done", output: `The file ${path} has been updated successfully.` });
  };
  const turn = (closing: "turn" | "notice") => {
    push({ kind: "user", text: pick(ASKS) });
    read();
    bash();
    push({ kind: "assistant", model: "claude-opus-4-7", text: answer(rand) });
    push({ kind: "assistant", model: "claude-opus-4-7", text: answer(rand) });
    read();
    push({ kind: "assistant", model: "claude-opus-4-7", text: answer(rand) });
    edit();
    push({ kind: "assistant", model: "claude-opus-4-7", text: answer(rand) });
    if (closing === "turn") push({ kind: "turn", meta: { duration_ms: 20000 + Math.floor(rand() * 90000), input_tokens: 4000 + Math.floor(rand() * 9000), output_tokens: 600 + Math.floor(rand() * 2000), cost_usd: 0.05 + rand() / 2 } });
    else push({ kind: "notice", level: "info", text: "Claude reconnected and resumed the session." });
  };
  for (let i = 0; i < TURNS; i++) {
    turn("turn");
    turn("notice");
  }
  return out;
}
