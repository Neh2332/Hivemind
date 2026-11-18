# PageHeader

The top of every section page: the title, one line saying what is going on, and a live pill back to Hive chat.

## Anatomy
- `.hv-header`: padding 22 / 28 / 14, items 12px apart.
- Title: `h1`, `page-title` style (22px, 500, −0.02em).
- Subtitle: `.hv-sub` (`meta` style, `ink-muted`). It states counts as a sentence: "3 open · 1 with a failing check".
- Live pill (`.hv-live-pill`): 34px, `radius-11`, `line-control` border, a pulsing `honey` dot (`.hv-dot.hv-pulse`) and "N bees working · N needs you". It links to Hive chat.

## Rules
- Every section has the live pill, so the way home is always one click away, beside the rail logo.
- In Hive chat the header shows the chat title in `chat-title` style (15px 600) instead of a page title.
- The subtitle changes with the view and never repeats the title.
