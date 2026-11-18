# Chip

Small rounded labels for facts about a thing: branch, counts, labels, paths and composer options.

## Variants
| Class | Use |
| --- | --- |
| `.hv-chip` | Facts: branch, "3 bees", "2 tasks". 24px, 12px radius, `fill-subtle`, `line-selected` border, `caption` type in `ink-soft`. |
| `.hv-chip-honey` | Something that needs the user: "1 needs you". |
| `.hv-chip-fail`, `.hv-chip-info` | Issue labels: bug, docs. Feature labels stay plain. |
| `.hv-tag` | A tiny honey tag next to a name: "Current". |
| `.hv-path` | A file path or branch in mono 11.5px, `radius-8`. |
| `.hv-removable` | A composer option that is on, with a × button. `.is-target` is the honey "To <bee>" chip. |

## Rules
- Chips are facts, not buttons. When a chip does something, it is a `.hv-removable` with an explicit button inside.
- Every colored chip also carries a word. Color never carries the meaning alone.
