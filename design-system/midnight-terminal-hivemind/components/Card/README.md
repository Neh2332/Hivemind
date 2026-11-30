# Card
The base surface of Hivemind: every panel, list and detail lives in one.

- **Default:** `bg-100`, `radius-xl` (22px), `edge` inset shadow, padding `space-5` (18–22px).
- **Selected:** `edge-accent` (and `bg-200` when it is a list item).
- **Attention:** `accent-tint` fill + `edge-accent` — approvals, conflicts, highlighted tiles.
- **Failure:** `edge-danger` — a failed order or failing customer.
- **Outline placeholder:** transparent, `inset 0 0 0 1.5px line-strong` — New agent, Add a customer.

Never a CSS border, never a drop shadow. Smaller cards inside a page use `radius-lg` (18px).
