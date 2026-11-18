# ApprovalBox

The honey box that asks the user before a bee or the app does something risky.

## Variants
- Inline (`.hv-approval`): inside a bee row, indented 64px, `radius-12`, `honey-faint` fill, `honey-line-strong` border, 12 × 14 px. The question, then three answers in a row: Yes (`.hv-cta.hv-btn-sm`), "Yes, don't ask again" and "No, find another way" (`.hv-btn.hv-btn-sm`).
- Card (`.hv-approval.is-card`): in section pages for push, merge, branch switch and removals. `radius-16`, `honey-wash`, `blur-approval`, the question then Yes and No on one row. `role="alertdialog"`.

## Copy
The question starts with "Allow? " in `honey` 600, then a plain sentence naming the exact action and target: "Push 2 commits from main to origin." Commands and paths go in mono.

## Rules
- Push, merge, branch switches, reading secrets, network calls outside localhost and changes to Hivemind or Claude settings always ask, whatever the saved rules say.
- "Yes, don't ask again" saves a rule the user can remove in Settings › Approvals. It never appears for the always-ask actions above.
- One approval at a time per bee. The row stays open until it is answered.
- The bee's status shows ◆ Needs you and the rail badge counts it.
