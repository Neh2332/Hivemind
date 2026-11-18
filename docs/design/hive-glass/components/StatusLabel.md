# StatusLabel

How Hivemind says what state something is in: a symbol and a word, colored by meaning.

## Set
| State | Text | Color token |
| --- | --- | --- |
| Working | ● Working | `ink` |
| Needs you | ◆ Needs you | `honey` |
| Queued | ○ Queued | `ink-muted` |
| Paused | ‖ Paused | `ink-muted` |
| Done, passing, running | ✓ Done | `ok` |
| Stopped | ■ Stopped | `ink-muted` |
| Failing | ✗ 1 check failing | `fail` |
| Merged | Merged | `merged` |

Dots (`.hv-dot`, 7px): `honey` live (with `.hv-pulse`), `ok` running, `idle` stopped.

## Rules
- Never color alone. The symbol and the word are always there; color is the third cue. `ok` and `fail` are a green and an orange, so the symbol is what tells them apart for color-blind users.
- Use `caption` type (12px). In lists, status sits at the right edge above a mono timer.
- Only "Needs you" is honey.
