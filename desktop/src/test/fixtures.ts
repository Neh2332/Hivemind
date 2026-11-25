const now = new Date().toISOString();

const agent = (id: string, name: string, kind: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  status,
  kind,
  variant: "",
  task: 1,
  activity: "editing src/app.py",
  last_ts: Date.now() / 1000,
  recent: ["reading a", "editing b", "running tests"],
  runs_today: { chat: 1, work: 2, deep: 0 },
  color: "yellow",
  running: status === "working",
  paused: false,
  worker: false,
  model: "",
  description: "Front-end Developer: add dark mode",
  agent_type: "general-purpose",
  ...extra,
});

const task = (id: number, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task number ${id}`,
  status,
  kind: "dev",
  assignee: "dev",
  branch: id === 2 ? "hivemind/0002-x" : "",
  created: now,
  plan_review: status === "plan_review" ? "PASS" : "",
  review: status === "in_review" ? "PASS" : "",
  verdict: status === "in_review" ? "PASS" : "",
  plan_approved: false,
  needs_you: id === 3 ? ["- manager: ! needs you: pick a color"] : [],
  last_status: status,
  ...extra,
});

const commit = (sha: string, subject: string) => ({
  sha: sha.padEnd(40, "0"),
  short: sha.slice(0, 7),
  author: "Me",
  email: "me@example.com",
  date: now,
  relative: "2 hours ago",
  refs: sha === "aaaaaaa" ? "HEAD -> main, origin/main, tag: v1.0" : "",
  subject,
  body: `${subject}\n\nLonger body`,
  parents: ["bbbbbbb"],
});

const pull = {
  number: 7,
  title: "Dark mode",
  state: "open",
  draft: false,
  author: "me",
  head: "feature/dark",
  base: "main",
  created: now,
  updated: now,
  url: "https://github.com/me/app/pull/7",
  review_decision: "review_required",
  additions: 3,
  deletions: 1,
  changed_files: 1,
  labels: ["ui"],
  checks: { passed: 1, failed: 0, pending: 1, total: 2 },
  cross_repo: false,
  head_owner: "me",
};

const diff = "diff --git a/src/app.py b/src/app.py\n--- a/src/app.py\n+++ b/src/app.py\n@@ -1,2 +1,2 @@\n context\n-old\n+new";

const tool = (id: string, label: string, state: string, extra: Record<string, unknown> = {}) => ({
  id,
  label,
  purpose: `${label} purpose`,
  state,
  version: state === "ready" ? "1.0.0" : "",
  detail: "",
  installable: false,
  toggle: false,
  enabled: null,
  ...extra,
});

export const TOOLKIT = {
  tools: [
    tool("git", "Git", "ready", { installable: true }),
    tool("claude", "Claude Code", "ready"),
    tool("uv", "uv / uvx", "ready", { installable: true }),
    tool("node", "Node / npx", "ready", { installable: true }),
    tool("gh", "GitHub CLI", "needs sign-in", { installable: true, detail: "gh is not signed in" }),
    tool("serena", "Serena", "ready", { toggle: true, enabled: true }),
    tool("context7", "Context7", "ready", { toggle: true, enabled: true }),
    tool("playwright", "Playwright", "off", { toggle: true, enabled: false }),
    tool("ponytail", "Ponytail", "ready", { installable: true }),
    tool("beads", "Beads", "missing", { installable: true, toggle: true, enabled: true }),
    tool("bmad", "BMAD", "missing", { installable: true, toggle: true, enabled: true }),
  ],
  restart_needed: true,
  summary: { ready: 7, missing: 2 },
};

const issue = (id: string, title: string, status: string, priority: number | null, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  status,
  priority,
  type: "task",
  labels: [],
  assignee: "",
  description: "",
  blocked_by: [],
  ...extra,
});

export const BEADS = {
  available: true,
  initialized: true,
  error: null,
  ready: [issue("bd-1", "Validate email field", "open", 1)],
  issues: [
    issue("bd-1", "Validate email field", "open", 1),
    issue("bd-2", "Add login form", "in_progress", 2, { type: "feature" }),
    issue("bd-3", "Hook up the API", "blocked", 2, { blocked_by: ["bd-2"] }),
    issue("bd-4", "Set up the project", "closed", 0, { type: "chore" }),
  ],
  counts: { open: 1, in_progress: 1, blocked: 1, closed: 1, total: 4 },
};

export const AUTOPILOT = {
  on: false,
  state: "off",
  breaker: "closed",
  loops: 0,
  max_loops: 25,
  hour: "2026111215",
  sent_this_hour: 0,
  max_per_hour: 30,
  no_progress: 0,
  same_error: 0,
  last_error: "",
  missing_status: 0,
  last_status: "",
  last_reason: "",
  last_stop_ts: "",
  baseline: { tree: "", closed: 0 },
  started: null,
  updated: now,
  history: [],
  terminal: true,
};

export const INSTALL_TERMINAL = {
  id: "t-install",
  workspace: "demo",
  kind: "command",
  title: "Install Beads",
  argv: ["cmd", "/c", "npm install -g @beads/bd"],
  rows: 24,
  cols: 80,
  created: Date.now() / 1000,
  alive: true,
  exit_code: null,
  error: "",
  remote_control: false,
};

const comment = (id: string, ts: string, extra: Record<string, unknown> = {}) => ({
  id,
  author: "user",
  ts: `2026-11-13T08:0${ts}:00Z`,
  target: "code",
  path: "",
  line: null,
  side: "",
  line_text: "",
  body: `Comment ${id}`,
  state: "posted",
  in_reply_to: "",
  review: "",
  resolved_by: "",
  outdated: false,
  ...extra,
});

const onLine = (line: number, side: string, line_text: string) => ({ path: "src/app.py", line, side, line_text });

export const COMMENTS = {
  task: 1,
  comments: [
    comment("c1", "1", { body: "Please add a test for the empty case." }),
    comment("c2", "2", { ...onLine(2, "new", "new"), body: "This crashes on an empty list.", review: "r7" }),
    comment("c3", "3", { ...onLine(2, "new", "new"), author: "claude", body: "Fixed with a guard.", in_reply_to: "c2" }),
    comment("c4", "4", { ...onLine(9, "new", "gone"), body: "This line moved away.", review: "r7", outdated: true }),
    comment("c5", "5", { body: "Old general remark that is settled.", state: "resolved", resolved_by: "claude" }),
    comment("c6", "6", { ...onLine(2, "old", "old"), body: "Why was this removed?", state: "pending" }),
  ],
  reviews: [{ id: "r7", ts: "2026-11-13T08:04:30Z", event: "request_changes", target: "code", body: "Two problems.", comments: ["c2", "c4"] }],
  pending: 1,
  open: 3,
  resolved: 1,
};

const planRow = (source: string, name: string, title: string, age: number, extra: Record<string, unknown> = {}) => ({
  source,
  name,
  title,
  heading: true,
  path: source === "task" ? `C:/demo/.hivemind/plans/${name}.md` : `C:/Users/me/.claude/plans/${name}.md`,
  display_path: source === "task" ? `.hivemind/plans/${name}.md` : `~/.claude/plans/${name}.md`,
  modified: Date.now() / 1000 - age,
  size: 120,
  agent: false,
  task: null,
  task_missing: false,
  ...extra,
});

export const PLAN_LIST = {
  plans: [
    planRow("task", "0007-login-flow", "Login flow plan", 60, { task: { id: 7, title: "Login flow", status: "in_progress", plan_review: "PASS", plan_approved: true } }),
    planRow("claude", "steady-dazzling-nova", "Claude plan: caching", 3600),
    planRow("task", "0003-old", "Old plan", 86400 * 3, { heading: false, task_missing: true }),
  ],
  truncated: false,
  claude: { folders: ["~/.claude/plans"], partial: false },
};

export const PLAN_DETAIL = { ...PLAN_LIST.plans[0], markdown: "# Login flow plan\n\nStep one", truncated: false };

export const SYNC = {
  available: true,
  is_repo: true,
  branch: "main",
  detached: false,
  head: "a1b2c3d",
  no_commits: false,
  upstream: "origin/main",
  upstream_gone: false,
  upstream_branch: "main",
  remote: "origin",
  remotes: ["origin"],
  push_remote: "origin",
  push_ref: "main",
  push_blocked: "",
  ahead: 2,
  behind: 0,
  outgoing: [commit("1111111", "Add dark mode"), commit("2222222", "Fix toggle")],
  incoming: [],
  fetched: new Date(Date.now() - 5 * 60_000).toISOString(),
  error: "",
};

export const REPO_META = {
  labels: [
    { name: "bug", color: "d73a4a", description: "Something isn't working" },
    { name: "ui", color: "1d76db", description: "User interface" },
  ],
  assignable: ["me", "rev", "friend"],
  merge_methods: ["squash", "rebase"],
  default_method: "rebase",
  delete_branch_on_merge: true,
  error: "",
};

export const CHECKS = [
  { name: "build", workflow: "CI", state: "SUCCESS", bucket: "pass", link: "https://github.com/me/app/actions/runs/1", description: "" },
  { name: "test", workflow: "CI", state: "IN_PROGRESS", bucket: "pending", link: "", description: "" },
];

export const GELATO_ROW = tool("gelato", "Gelato", "ready", { toggle: true, enabled: true, optional: true, version: "1.12.0" });
export const TOOLKIT_GELATO = { ...TOOLKIT, tools: [...TOOLKIT.tools, GELATO_ROW] };
export const TOOLKIT_GELATO_OFF = { ...TOOLKIT, tools: [...TOOLKIT.tools, { ...GELATO_ROW, state: "off", enabled: false }] };
const gNow = Date.now();
const gIso = (msAgo: number) => new Date(gNow - msAgo).toISOString();
const MIN = 60_000;
const ACME = { code: "ABC", name: "Acme Print" };

const gSection = (id: string, title: string, skill: string, command: string, count: number | null, more = false, status = "ok") => ({ id, title, skill, command, status, count, more });

const gArea = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  written_at: "",
  request_id: "",
  facility: null,
  error: "",
  pending: null,
  sections: [],
  ...extra,
});

export const GELATO_AREAS = [
  gArea("orders", "Orders and print jobs", {
    written_at: gIso(8 * MIN),
    request_id: "r-000000000001",
    facility: ACME,
    sections: [gSection("orders", "Orders", "gcw-orders", "search-orders", 50, true), gSection("print-jobs", "Print jobs", "gcw-print-jobs", "search-print-jobs", 12)],
  }),
  gArea("setup", "Workflows and setup", {
    written_at: gIso(120 * MIN),
    request_id: "r-000000000002",
    facility: ACME,
    sections: [gSection("workflows", "Workflows", "gcw-workflows", "list-workflows", 4)],
  }),
  gArea("inventory", "Inventory and procurement", { pending: { request_id: "r-000000000003", sent_at: (gNow - MIN) / 1000 } }),
  gArea("quotes", "Quotes and shipping", { pending: { request_id: "r-000000000004", sent_at: (gNow - 20 * MIN) / 1000 } }),
];

const gDraft = (id: string, title: string, state: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  skill: "gcw-orders",
  command: "update-order",
  tier: "commit",
  facility: ACME,
  created_at: gIso(5 * MIN),
  state,
  problem: "",
  decided_at: "",
  finished_at: "",
  changed: false,
  ours: false,
  sent: false,
  ...extra,
});

export const GELATO_DRAFTS = [
  gDraft("d-0001", "Raise order 1042 to express", "pending"),
  gDraft("d-0002", "Cancel print job 77", "confirmed", { tier: "delete", command: "cancel-print-job", decided_at: gIso(MIN), ours: true, sent: true }),
  gDraft("d-0003", "Rename workflow Flyers", "done", { decided_at: gIso(30 * MIN), finished_at: gIso(25 * MIN) }),
];

export const GELATO_SESSION = {
  written_at: gIso(5 * MIN),
  sessions: [{ tier: "read-only", facility: ACME, expires_at: new Date(gNow + 42 * MIN).toISOString(), purpose: "Hivemind refresh", delete_command: "" }],
  error: "",
};

export const GELATO_STATION = {
  v: 1,
  on: true,
  terminal: true,
  gate: "",
  plugin: { installed: true, version: "1.12.0", enabled: "on", problem: "" },
  session: GELATO_SESSION,
  areas: GELATO_AREAS,
  drafts: GELATO_DRAFTS,
  orphans: [{ id: "d-0099", status: "done", finished_at: gIso(3 * MIN) }],
};

export const GELATO_AREA = {
  ...GELATO_AREAS[0],
  sections: [
    { ...gSection("orders", "Orders", "gcw-orders", "search-orders", 2, true), columns: ["id", "status", "customer"], rows: [["1042", "printing", "Bloom Cafe"], ["1043", "shipped", "Harbor Books"]], truncated: false, note: "" },
    { ...gSection("print-jobs", "Print jobs", "gcw-print-jobs", "search-print-jobs", 1), columns: ["id", "state"], rows: [["77", "queued"]], truncated: false, note: "" },
  ],
};

export const GELATO_DRAFT = {
  row: GELATO_DRAFTS[0],
  sha: "a".repeat(64),
  summary: "Sets the shipping method of order 1042 to express.",
  args: { "order-id": "1042", priority: 2 },
  body: { shipping: { method: "express" }, notes: ["rush"] },
  before: { shipping: { method: "standard" }, notes: [] },
  decision: null,
  outcome: null,
};

const gPlugin = (name: string, version: string, extra: Record<string, unknown> = {}) => ({
  key: `${name}@gelato-connect`,
  name,
  marketplace: "gelato-connect",
  version,
  installed_at: gIso(7 * 24 * 60 * MIN),
  updated_at: gIso(24 * 60 * MIN),
  enabled: "on",
  present: true,
  ...extra,
});

export const GELATO_SKILLS = {
  plugins: [gPlugin("gelato-connect-apis", "1.12.0"), gPlugin("gelato-connect-setup", "1.0.3")],
  skills: [
    {
      plugin: "gelato-connect-apis",
      name: "gcw-orders",
      description: "Search, read and update Gelato Connect orders.",
      area: "orders",
      ops: [
        { command: "search-orders", tier: "query", summary: "Search orders" },
        { command: "update-order", tier: "commit", summary: "Update an order" },
      ],
    },
  ],
  update: { installed: { apis: "1.12.0" }, latest: { apis: "1.12.0" }, checked_at: gIso(60 * MIN), available: [], restart: false },
  catalog: { version: "1.12.0", checked_at: gIso(60 * MIN), operations: 240 },
  problem: "",
};

export const HOSTILE = "<script>alert(1)</script> [click](javascript:alert(1)) **bold** <img src=x onerror=alert(1)> https://evil.example/x";
export const HOSTILE_LONG = `${HOSTILE} ${"z".repeat(600)}`;

export const GELATO_HOSTILE_STATION = {
  ...GELATO_STATION,
  session: {
    ...GELATO_SESSION,
    sessions: [
      { ...GELATO_SESSION.sessions[0], facility: { code: "javascript:alert(1)", name: HOSTILE }, purpose: HOSTILE },
      { ...GELATO_SESSION.sessions[0], facility: null },
    ],
  },
  areas: [
    { ...GELATO_AREAS[0], title: HOSTILE_LONG, facility: { code: "X", name: HOSTILE }, sections: [gSection("x", HOSTILE, "gcw-orders", "search-orders", 3)] },
    gArea("setup", "Workflows and setup", { error: HOSTILE }),
    GELATO_AREAS[2],
    GELATO_AREAS[3],
  ],
  drafts: [gDraft("d-0666", HOSTILE_LONG, "pending", { skill: HOSTILE, facility: { code: "Y", name: HOSTILE } })],
  orphans: [{ id: "javascript:alert(1)", status: HOSTILE, finished_at: gIso(MIN) }],
};

export const GELATO_EMPTY_STATION = {
  ...GELATO_STATION,
  session: { written_at: "", sessions: [], error: "" },
  areas: GELATO_AREAS.map((a) => gArea(a.id, a.title)),
  drafts: [],
  orphans: [],
};

export const GELATO_SIGNEDOUT_STATION = { ...GELATO_STATION, session: { written_at: gIso(5 * MIN), sessions: [], error: "" } };

export const GELATO_NOTINSTALLED_STATION = {
  ...GELATO_EMPTY_STATION,
  plugin: { installed: false, version: "", enabled: "unset", problem: "" },
};

export const GELATO_NOTINSTALLED_SKILLS = {
  plugins: [],
  skills: [],
  update: { installed: {}, latest: {}, checked_at: "", available: [], restart: false },
  catalog: null,
  problem: "",
};

export const GELATO_SETS: Record<string, [RegExp, unknown][]> = {
  empty: [[/\/gelato$/, GELATO_EMPTY_STATION]],
  signedout: [[/\/gelato$/, GELATO_SIGNEDOUT_STATION]],
  hostile: [[/\/gelato$/, GELATO_HOSTILE_STATION]],
  off: [
    [/\/gelato$/, { v: 1, on: false }],
    [/\/toolkit$/, TOOLKIT_GELATO_OFF],
  ],
  notinstalled: [
    [/\/gelato$/, GELATO_NOTINSTALLED_STATION],
    [/\/gelato\/skills$/, GELATO_NOTINSTALLED_SKILLS],
  ],
};

export const FIXTURES: [RegExp, unknown][] = [
  [/\/gelato\/areas\/[a-z]+$/, GELATO_AREA],
  [/\/gelato\/drafts\/[A-Za-z0-9_-]+$/, GELATO_DRAFT],
  [/\/gelato\/skills$/, GELATO_SKILLS],
  [/\/gelato$/, GELATO_STATION],
  [/\/plans\/(task|claude)\/[A-Za-z0-9_-]+$/, PLAN_DETAIL],
  [/\/plans$/, PLAN_LIST],
  [/^\/api\/health/, { ok: true, version: "0.1.0" }],
  [/^\/api\/workspaces/, [{ slug: "demo", name: "Demo", path: "C:/demo", color: "yellow", icon: "◆", priority: "normal", paused: false, archived: false, created: now, ready: true, tasks: 4, active: 2, needs_you: 1 }]],
  [
    /\/overview$/,
    {
      workspace: { slug: "demo", name: "Demo", path: "C:/demo" },
      root: "C:/demo",
      branch: "main",
      manager_model: "opus",
      memory: "native",
      approve_plans: true,
      use_branches: false,
      paused: false,
      stopped: false,
      counts: { backlog: 1, planning: 0, plan_review: 1, in_progress: 1, in_review: 1, needs_approval: 0, changes_requested: 0, done: 0 },
      needs_you: ["task 3: pick a color"],
      approvals: 1,
      open_security: 1,
      agents: [agent("manager", "Manager", "manager", "idle"), agent("dev", "Developer", "team", "working"), agent("sub:x1", "Explorer", "subagent", "working")],
      team_errors: [],
      task_errors: [],
      context_tokens: 120000,
      session_id: null,
    },
  ],
  [/\/agents$/, [agent("manager", "Manager", "manager", "idle"), agent("sub:x1", "Explorer", "subagent", "working")]],
  [/\/team$/, { team: { agents: [{ id: "dev", name: "Developer" }] }, errors: [] }],
  [
    /\/tasks\/\d+\/diff\/file/,
    { path: "src/app.py", diff },
  ],
  [/\/tasks\/\d+\/comments$/, COMMENTS],
  [/\/tasks\/\d+\/diff$/, { mode: "working", base: "HEAD", branch: "", files: [{ path: "src/app.py", added: 1, removed: 1 }], error: "" }],
  [
    /\/tasks\/\d+$/,
    {
      ...task(1, "in_review"),
      sections: { Goal: "Make it **dark**", "Acceptance criteria": "- toggle works" },
      log: ["- status: in_review", "- manager: ! needs you: pick a color"],
      path: "C:/demo/.hivemind/tasks/0001-x.md",
      markdown: "# Task",
      plan: "## Plan\n1. do it",
      plan_path: "x",
      events: [{ ts: now, type: "tool_use", agent: "dev", task: 1, tool: "Edit", detail: "a", text: "editing a", via: null }],
      messages: [{ ts: now, sender: "manager", recipient: "dev", task: 1, body: "Go", channel: "dev--manager", signed: true, flags: [] }],
    },
  ],
  [
    /\/tasks$/,
    {
      tasks: [task(1, "in_review"), task(2, "in_progress"), task(3, "backlog"), task(4, "plan_review")],
      columns: [
        { title: "Backlog", statuses: ["backlog"] },
        { title: "In progress", statuses: ["planning", "plan_review", "in_progress", "changes_requested"] },
        { title: "In review", statuses: ["in_review"] },
        { title: "Needs approval", statuses: ["needs_approval"] },
        { title: "Done", statuses: ["done"] },
      ],
      errors: [],
    },
  ],
  [/\/events/, [{ ts: now, type: "prompt", agent: "manager", task: null, tool: "", detail: "hi", text: "user: hi", via: null }]],
  [/\/channels$/, [{ name: "dev--manager", count: 1, messages: [{ ts: now, sender: "manager", recipient: "dev", task: 1, body: "Go", channel: "dev--manager", signed: true, flags: [] }] }]],
  [/\/approvals$/, [{ id: "20261109T000000-abcdef", ts: now, agent: "dev", tool: "Bash", detail: "git push", reason: "push needs approval", task: 1 }]],
  [/\/security$/, [{ id: "20260101T000000Z-0123456789abcdef", index: 0, ts: now, kind: "injection", source: ".hivemind/research/x.md", detail: "ignore previous", status: "open" }]],
  [
    /\/needs$/,
    {
      items: ["task 3: pick a color", "manager: which database?"],
      entries: [
        { text: "task 3: pick a color", task: 3, line: "- 2026-11-09T00:00:00Z manager: ! needs you: pick a color", kind: "log" },
        { text: "manager: which database?", task: null, line: "", kind: "attention" },
      ],
      approvals: [],
      security: 1,
    },
  ],
  [/\/memory/, [{ id: "m-1", title: "Decision", type: "decision", path: "x.md", task: 1, date: "2026-11-09", trust: "trusted", snippet: "", body: "We chose **X**." }]],
  [/\/terminals$/, []],
  [/\/shells\/[a-z0-9]+\/output$/, { text: "Metro waiting on http://localhost:8081\n", offset: 39, size: 39, start: 0, more: false, missing: false }],
  [
    /\/shells$/,
    [
      { id: "bmetro01", tool: "Bash", command: "npx react-native start", description: "Start Metro", title: "Start Metro", kind: "metro", label: "Metro bundler", session_id: "", cwd: "C:/demo", agent: "manager", task: null, started: Date.now() / 1000 - 30, stopped: null, stopped_by: null, ended: null, status: "running", pids: [11], processes: [{ pid: 11, name: "node.exe" }], has_output: true, size: 39, can_stop: true },
    ],
  ],
  [/\/watch\/notes/, { enabled: true, pending: 0, notes: [] }],
  [/^\/api\/accounts$/, { active: "default", home: "C:/Users/me/.claude", env_override: false, accounts: [{ name: "default", dir: "C:/Users/me/.claude", default: true, exists: true, email: "me@x.com", problems: [], usage: null }], running: [] }],
  [/^\/api\/app\/update$/, { phase: "idle", mode: "build", head: "d8e1be6", installed_commit: "d8e1be6", desktop_changes: 0, desktop_dirty: false, python_stale: false, remote: null, busy: [], whats_new: [], available: true, reason: "", running: false, started: null, finished: null, exit_code: null, log: "", log_path: "C:/Users/me/.hivemind/update.log" }],
  [
    /\/git\/status$/,
    {
      available: true,
      is_repo: true,
      branch: "main",
      detached: false,
      upstream: "origin/main",
      ahead: 1,
      behind: 0,
      no_commits: false,
      operation: "",
      error: "",
      changes: [{ path: "src/app.py", orig: "", index: "M", work: " ", staged: true, unstaged: false, untracked: false, conflicted: false }],
      remotes: [{ name: "origin", url: "https://github.com/me/app.git" }],
      last_message: "previous",
    },
  ],
  [/\/git\/sync$/, SYNC],
  [/\/git\/diff/, { path: "src/app.py", staged: true, diff }],
  [
    /\/git\/refs$/,
    {
      current: "main",
      detached: false,
      head: "a".repeat(40),
      branches: [
        { name: "main", remote: false, current: true, upstream: "origin/main", track: "[ahead 1]", date: "1 hour ago", subject: "init" },
        { name: "feature/dark", remote: false, current: false, upstream: "", track: "", date: "2 hours ago", subject: "dark" },
        { name: "origin/main", remote: true, current: false, upstream: "", track: "", date: "1 day ago", subject: "init" },
      ],
      tags: ["v1.0"],
      remotes: [{ name: "origin", url: "https://github.com/me/app.git" }],
      stashes: [{ ref: "stash@{0}", subject: "On main: wip" }],
      operation: "",
    },
  ],
  [/\/git\/history/, [commit("aaaaaaa", "Latest change"), commit("bbbbbbb", "Older change")]],
  [/\/git\/commits\/[0-9a-f]+\/diff/, { path: "src/app.py", diff }],
  [/\/git\/commits\/[0-9a-f]+$/, { ...commit("aaaaaaa", "Latest change"), files: [{ path: "src/app.py", added: 1, removed: 1, binary: false }] }],
  [/\/git\/compare\/diff/, { path: "src/app.py", diff }],
  [/\/git\/compare/, { error: "", ahead: 2, behind: 0, files: [{ path: "src/app.py", added: 1, removed: 1, binary: false }], commits: [commit("ccccccc", "Feature work")] }],
  [/\/git\/stash\/show/, { ref: "stash@{0}", diff }],
  [/\/files\/tree/, { path: "", entries: [{ name: "src", path: "src", dir: true }, { name: "README.md", path: "README.md", dir: false }] }],
  [
    /\/files\/read/,
    { path: "README.md", name: "README.md", kind: "markdown", size: 4, mtime_ns: "1731234567890123456", mime: "text/markdown", text: "# Hi", note: "", editable: true, writable: true, eol: "lf", bom: false, truncated: false },
  ],
  [/^\/api\/github\/account$/, { available: true, logged_in: true, user: "me", detail: "signed in as me" }],
  [/\/github\/repo\/meta$/, REPO_META],
  [/\/github\/repo$/, { repo: { name: "me/app", url: "https://github.com/me/app", default_branch: "main", visibility: "PRIVATE", description: "", permission: "ADMIN" }, error: "" }],
  [/\/github\/pulls\/\d+\/checks$/, { checks: CHECKS, error: "" }],
  [/\/github\/pulls\/\d+\/diff$/, { diff, files: [{ path: "src/app.py", added: 1, removed: 1, binary: false, shown: true }], total: 1 }],
  [
    /\/github\/pulls\/\d+$/,
    {
      ...pull,
      body: "Adds **dark mode**",
      mergeable: "mergeable",
      merge_state: "clean",
      merged_at: "",
      merged_by: "",
      comments: [{ author: "me", body: "LGTM", created: now }],
      reviews: [{ author: "rev", body: "Fix it", state: "changes_requested", created: now }],
      commits: [{ sha: "abc1234", subject: "dark mode", author: "me", date: now }],
      files: [{ path: "src/app.py", added: 1, removed: 1 }],
      review_requests: [],
      assignees: [],
      head_sha: "b".repeat(40),
    },
  ],
  [/\/github\/pulls/, { pulls: [pull], error: "" }],
  [/\/github\/runs$/, { available: true, runs: [{ id: 101, title: "Fix login", workflow: "CI", branch: "main", event: "push", state: "failed", created: now, url: "https://github.com/me/app/actions/runs/101", number: 7 }], error: "" }],
  [/\/notes\/[a-z0-9-]+$/, { id: "inbox", title: "Inbox", updated: Date.now() / 1000, preview: "first idea", size: 20, body: "- first idea about caching" }],
  [/\/notes$/, [{ id: "inbox", title: "Inbox", updated: Date.now() / 1000, preview: "first idea", size: 20 }, { id: "plan", title: "Launch plan", updated: Date.now() / 1000 - 60, preview: "ship it", size: 7 }]],
  [/\/chats$/, { chats: [{ id: "11111111-1111-1111-1111-111111111111", started: now, updated: Date.now() / 1000, first_prompt: "Fix the login page", tasks: [1], context_tokens: 1000, total_tokens: 2000 }], last: null, running: null }],
  [/\/toolkit\/ensure$/, { ...TOOLKIT, changes: ["Wrote .hivemind/mcp.json"], warnings: [] }],
  [/\/toolkit\/install\/[a-z0-9]+$/, INSTALL_TERMINAL],
  [/\/toolkit$/, TOOLKIT_GELATO],
  [/\/beads$/, BEADS],
  [/\/autopilot$/, AUTOPILOT],
  [/^\/api\/claude\/status$/, { cli: "C:/claude.exe", cli_found: true, hm: ["hm"], targets: [{ target: "claude", ok: true, detail: "Claude Code: registered" }] }],
];

export const gelatoResultSection = (id: string, title: string, columns: string[], rows: unknown[][], extra: Record<string, unknown> = {}) => ({
  ...gSection(id, title, `gcw-${id}`, `search-${id}`, rows.length),
  columns,
  rows,
  truncated: false,
  note: "",
  ...extra,
});

export const GELATO_AREA_EMPTY = {
  ...gArea("orders", "Orders and print jobs"),
  sections: [gelatoResultSection("orders", "Orders", [], [], { status: "missing", count: null }), gelatoResultSection("print-jobs", "Print jobs", [], [], { status: "missing", count: null })],
};

export const GELATO_AREA_HOSTILE = {
  ...GELATO_AREA,
  facility: { code: "javascript:alert(1)", name: HOSTILE },
  sections: [
    gelatoResultSection("orders", HOSTILE, [HOSTILE, "link"], [
      [HOSTILE, "javascript:alert(1)"],
      ["https://evil.example/x", null],
    ]),
    gelatoResultSection("print-jobs", "Print jobs", [], [], { status: "error", count: null, note: HOSTILE }),
  ],
};

GELATO_SETS.empty.push([/\/gelato\/areas\/[a-z]+$/, GELATO_AREA_EMPTY]);
GELATO_SETS.hostile.push([/\/gelato\/areas\/[a-z]+$/, GELATO_AREA_HOSTILE]);
