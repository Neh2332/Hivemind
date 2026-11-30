# Ghostty terminal

The terminal at the centre of Hivemind is **Ghostty**. It is either embedded in the app (preferred) or, until embedding is ready, a real Ghostty window themed to match. Either way it looks identical: the same palette, font and spacing as this system.

## How the terminal panel looks

- **Container:** a card — `bg-100`, `radius-xl` (22px), `edge` inset. No window chrome inside the app; the panel header is Hivemind's, not the terminal's.
- **Header (44–56px):** session tabs as pills (`bg-250` when on, `ink-muted` when off, a 6px status dot), the model name in `ink-muted`, and a ghost Pause button. A 1px `line` separates it from the output.
- **Output area:** padding 24px 28px; JetBrains Mono 12.5px, line height 1.75; background `bg-100`; output anchored to the bottom (newest line just above the prompt).
- **Claude Code marks** keep their meaning: `●` tool call (yellow; red when it failed), `⎿` result in `ink-muted` with the elbow in `ink-ghost`, `>` user prompt in `ink-muted`, `✻ Working…` in yellow with a pulse.
- **Prompt:** Claude Code's own prompt box, drawn by Claude Code itself inside the terminal. With the ANSI theme below it picks up these colours automatically.
- **Status line:** `? for shortcuts` · `⏵⏵ accept edits on` (yellow) · `NN% context left`, 11.5px.

## Ghostty theme: Midnight Terminal Hivemind

Save as `~/.config/ghostty/themes/midnight-terminal-hivemind` (or pass the same keys to an embedded libghostty surface):

```ini
# Midnight Terminal Hivemind — Ghostty theme
background = #0f1012
foreground = #ececec
cursor-color = #facc15
cursor-text = #060708
selection-background = #3a3412
selection-foreground = #f5f5f5

# ANSI 0–7
palette = 0=#17181b
palette = 1=#f87171
palette = 2=#fef08a
palette = 3=#facc15
palette = 4=#9fb0c4
palette = 5=#c4b3d4
palette = 6=#a3c2bf
palette = 7=#c9cacd
# ANSI 8–15 (bright)
palette = 8=#6e7075
palette = 9=#fca5a5
palette = 10=#fef9c3
palette = 11=#fde047
palette = 12=#bccad9
palette = 13=#d8cbe3
palette = 14=#c0d6d3
palette = 15=#f5f5f5
```

The hues for blue, magenta and cyan are deliberately desaturated so other CLIs stay readable while the screen still reads as greyscale plus yellow. Green maps to the pale yellow used for added diff lines.

## Ghostty config

Add to `~/.config/ghostty/config`:

```ini
theme = midnight-terminal-hivemind

font-family = JetBrains Mono
font-size = 13
adjust-cell-height = 20%

window-padding-x = 24
window-padding-y = 20
window-padding-balance = true
window-theme = dark
background-opacity = 1

cursor-style = bar
cursor-style-blink = true
mouse-hide-while-typing = true
copy-on-select = clipboard
link-url = true

# Claude Code: Shift+Enter inserts a newline instead of sending
keybind = shift+enter=text:\n
```

Ghostty's option names change between releases; if a key is rejected, run `ghostty +show-config --default --docs` and use the current name.

## Claude Code settings

- Run `/theme` in Claude Code and choose the **dark, ANSI colours only** theme so Claude Code draws with the palette above instead of its own colours.
- Keep `⏵⏵ accept edits` and other modes as you prefer; the status line colours come from the palette.

## Embedding Ghostty in Hivemind

Ghostty's engine is available as an embeddable library family, **libghostty**; its first part, `libghostty-vt` (parsing and terminal state, stable C ABI), reached 1.0 in November 2026. Rendering and input still belong to the host app. Pick by stack:

| Hivemind is built with | Use |
| --- | --- |
| Web tech (Electron, Tauri, a web UI) | A libghostty-vt-based web terminal (for example Restty, xterm.js-compatible, WebGPU) driven by a PTY (`node-pty` or the Tauri equivalent). Fallback: xterm.js + WebGL renderer with the same theme. |
| Native macOS (Swift / AppKit / SwiftUI) | libghostty embedded directly, the way the Ghostty app itself does. |
| Anything, short term | Run real Ghostty beside Hivemind with this theme, and let Hivemind read state from Claude Code hooks, git and `gh`. |

Whatever the stack, the embedded terminal must: use the theme above; render JetBrains Mono at 12.5–13px with ~1.75 line height; support mouse selection, clickable links and paths, scrollback, and Shift+Enter; resize with the panel; and run one PTY per agent session (the session tabs switch which PTY is shown).
