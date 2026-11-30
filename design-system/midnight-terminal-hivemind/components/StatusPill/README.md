# StatusPill
Small rounded label that names an agent's or item's state, using the status mapping from the README.

## Variants
| State | Look |
| --- | --- |
| Working / Running / Live / Connected | `accent` text on `accent-soft` |
| Needs you / Waiting / Ready | solid `accent`, `accent-ink` text, weight 500–600 |
| Done / Queued / Draft / In review | `ink-muted` on `bg-300` |
| Failed / 422 | `danger-ink` on `danger-soft` |

12px text, padding 2–3px 10px, `radius-pill`. Optional 6px dot before the word for live states. Always a word, never colour alone.
