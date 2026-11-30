# ApprovalCard
Attention card that asks the person to approve something an agent wants to do.

`accent-tint` fill, `edge-accent`, `radius-xl`, padding 18–20px, gap 12–14px. Content: bold one-line ask ("test-runner would like to migrate staging"), the exact command in mono 12.5px `ink-muted` (or in a `bg-200` well inside Inbox), then actions: primary Approve and a ghost secondary (Deny, Not now, View session). Inside the terminal the same request is shown as Claude Code's own permission prompt (`Bash command · Do you want to proceed? · ❯ 1. Yes`), outlined in `accent`.
