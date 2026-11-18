# ChatMessage

The pieces of the chat feed: the user's bubble, the Manager's and bees' messages, thinking lines and system dividers.

## Anatomy
- Feed (`.hv-feed`): max 800px (`chat-column`), centered, items 22px apart.
- User bubble (`.hv-bubble`): right-aligned, max 78% wide, `honey-soft` fill, `honey-line` border, `blur-bubble`, radius 18 / 18 / 6 / 18 (the tail corner is bottom-right), `bubble` type.
- Manager message (`.hv-msg`): a 30px logo tile (`.hv-mark-tile`, `honey-wash`, `honey-line`, `radius-10`), then a meta line ("Manager · Opus · High", `caption`, `ink-muted`) and the text in `message` type, `ink-chat`.
- A bee speaking uses its hex (`.hv-hex`, 28 × 32) instead of the logo tile.
- Sources: `.hv-path` chips under the text, mono 11.5px.
- Thinking (`.hv-thinking`): the logo tile pulsing and a `.hv-shim` line ending in an ellipsis character.
- System line (`.hv-sys`): centered 12px `ink-faint` text between two fading hairlines.

## Motion
New items enter with `.hv-in`: up 8px, from 99% scale and 3px blur, over `dur-enter`, `ease-out`.

## Rules
- Honey belongs to the user's own words and to things that need the user. Never tint the Manager's messages honey.
- Never show code blocks in the chat. Show paths as chips and changes as counts ("4 files · +186 −12"); the code lives in the editor.
- The meta line always names who spoke, the model and the effort.
