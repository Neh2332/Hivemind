# EmptyChat

What Hive chat shows before the first message: the mark, one question, a line of context and a few starters.

## Anatomy
- Hero tile (`.hv-mark-tile.is-hero`): 64px, `radius-20`, logo at 38 × 36, `shadow-mark` glow.
- Question: `display` style (30px, 500, −0.02em). The copy is "What should the hive work on?"
- Context: 14px `ink-muted`, max 460px. It says what other chats are doing.
- Starters (`.hv-suggest`): glass pills with no shadow, `radius-20`, 8 × 14 px, `ink-soft`, max row width 620px. Clicking one fills the composer; it does not send.

## Rules
- Three or four starters, each a real task phrased as an instruction, under about 40 characters.
- The whole block centers in the feed and enters with `.hv-in`.
