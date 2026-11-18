# Hive Glass design system

The design system for the Hivemind Desktop redesign: the chat-first Hive chat home screen and its sections (Workspaces, Tasks, Dev tools, GitHub, Settings). Build the desktop UI from these files so it matches the designs.

- Live design system with previews: https://claude.ai/artifact/5j5sp1RnUhsEUioopmf35N
- Interactive screen designs: https://claude.ai/artifact/28HNyw8S38BAnXv5eq7hQ2 (the D row)

## Files

| Path | What |
| --- | --- |
| `tokens.json` | Every token: colors per theme (`night`, `dusk`, `contrast`), type, spacing, radius, shadow, blur, duration, easing, layout, z-index. The source of truth. |
| `tokens.css` | `tokens.json` compiled to CSS custom properties, one block per theme (`[data-theme="..."]`), plus a class per type style. |
| `components.css` | The component classes (`hv-*`) the previews use. Every value comes from a token. |
| `components/*.md` | Guidelines per component: anatomy, sizes, states, what the code provides, rules. |
| `previews/*.html` | Each component on its own page. Open one in a browser to see the target. Switch themes by changing `data-theme` on `<html>`. |
| `icons/*.svg` | The icon set, `stroke="currentColor"`. |
| Logo | `desktop/public/logo.png` |

## Components

| Guidelines | Preview |
| --- | --- |
| [AppShell](components/AppShell.md) | [preview](previews/AppShell.html) |
| [ApprovalBox](components/ApprovalBox.md) | [preview](previews/ApprovalBox.html) |
| [Backdrop](components/Backdrop.md) | [preview](previews/Backdrop.html) |
| [BeeAvatar](components/BeeAvatar.md) | [preview](previews/BeeAvatar.html) |
| [Button](components/Button.md) | [preview](previews/Button.html) |
| [Card](components/Card.md) | [preview](previews/Card.html) |
| [ChatMessage](components/ChatMessage.md) | [preview](previews/ChatMessage.html) |
| [Chip](components/Chip.md) | [preview](previews/Chip.html) |
| [Composer](components/Composer.md) | [preview](previews/Composer.html) |
| [Drawer](components/Drawer.md) | [preview](previews/Drawer.html) |
| [EmptyChat](components/EmptyChat.md) | [preview](previews/EmptyChat.html) |
| [Glass](components/Glass.md) | [preview](previews/Glass.html) |
| [HivePanel](components/HivePanel.md) | [preview](previews/HivePanel.html) |
| [Icons](components/Icons.md) | [preview](previews/Icons.html) |
| [Kbd](components/Kbd.md) | [preview](previews/Kbd.html) |
| [Menu](components/Menu.md) | [preview](previews/Menu.html) |
| [Meter](components/Meter.md) | [preview](previews/Meter.html) |
| [MiniComposer](components/MiniComposer.md) | [preview](previews/MiniComposer.html) |
| [PageHeader](components/PageHeader.md) | [preview](previews/PageHeader.html) |
| [SectionRail](components/SectionRail.md) | [preview](previews/SectionRail.html) |
| [SegmentedControl](components/SegmentedControl.md) | [preview](previews/SegmentedControl.html) |
| [Sidebar](components/Sidebar.md) | [preview](previews/Sidebar.html) |
| [StatusLabel](components/StatusLabel.md) | [preview](previews/StatusLabel.html) |
| [Switch](components/Switch.md) | [preview](previews/Switch.html) |
| [Toast](components/Toast.md) | [preview](previews/Toast.html) |

## Brand book

Hive Glass is the look of Hivemind Desktop: a chat-first app where the user talks to a Manager and watches worker bees (AI agents) do the work. It is warm black, one honey accent, glass panels over a quiet honeycomb, and no code on screen. Hive chat is the home screen; Workspaces, Tasks, Dev tools, GitHub and Settings are sections reached from the rail, and each one copies Hive chat's layout.

## Principles

- Chat first. The user asks in plain words and sees the result as panels, counts and states. Code lives in the editor, never in the chat or the sections.
- Honey means you. `honey` marks what needs the user or belongs to the user: the main button, the active section, their own messages, approvals, the "Needs you" state. Nothing else is honey.
- One material. Every surface is glass (`glass`, `blur-glass`, `line`, `shadow-glass`) floating over the Backdrop with a 12px gutter.
- Quiet until it matters. Text steps down from `ink` to `ink-faint`; motion is slow and soft; only things that need the user pulse.
- Bees are named by their job. A bee's title is what it is doing ("Front-end: reload button"), never an agent id.
- The user is always one click from home. The rail logo and the live pill in every section header go to Hive chat.

## Content and voice

- Plain, short, active sentences. Sentence case everywhere: "Needs your approval", "Ask a bee to fix".
- Address the user as "you". The app speaks as "the hive" or "the Manager"; bees are "the Front-end bee", "a Test Engineer bee".
- Buttons are verbs naming the result: "Approve and mark done", "Merge into main", "Hand to the hive", "Switch to it". Never "OK", "Submit" or "Click here".
- Approvals start with "Allow? " and name the exact action and target: "Allow? Push 2 commits from main to origin."
- Subtitles state counts as a sentence joined with " · ": "3 open · 1 with a failing check".
- Toasts are past tense: "Pushed 2 commits to origin/main."
- Changes are counts, not code: "4 files · +186 −12".
- No emoji, no exclamation marks, no "Oops". Use straight quotes.
- Paths, branches, ports, timers and commands are set in mono; everything else is sans.

## Color

The palette is a warm near-black ground, five steps of warm off-white text, one honey accent with a ladder of transparent tints, and four signal colors.

| Role | Tokens | Rule |
| --- | --- | --- |
| Ground | `bg`, `bg-raised`, `bg-input` | `bg` behind everything. `bg-raised` only for solid discs inside rings. |
| Glass | `glass`, `glass-solid` | `glass` for every panel; `glass-solid` for tooltips. |
| Lines | `line`, `line-soft`, `line-control`, `line-selected` | Panel edge, inner dividers, button outlines, selected rows. |
| Fills | `fill-subtle`, `fill-hover`, `fill-selected`, `fill-row-hover`, `track`, `track-ring` | Chips and tracks, hover, selection, row hover, switches, rings. |
| Text | `ink`, `ink-chat`, `ink-soft`, `ink-muted`, `ink-faint` | Titles, the Manager's words, secondary labels, descriptions, timestamps and paths. |
| Accent | `honey`, `honey-hover`, `on-honey` | Main buttons, active states, "Needs you". Text on honey is always `on-honey`. |
| Honey tints | `honey-faint` 7%, `honey-wash` 8%, `honey-soft` 10%, `honey-tint` 14%, `honey-tint-strong` 16% | Grounds for approvals, logo tiles, the user bubble, active rail link, working hexes. |
| Honey lines | `honey-line` 22%, `honey-line-strong` 30%, `honey-focus` 35%, `honey-select` 45% | Bubble and tile borders, approval borders, composer focus, selected cards. |
| Atmosphere | `honey-glow`, `amber`, `amber-glow`, `comb`, `shade`, `fade`, `shimmer` | Backdrop orbs, honeycomb, vignette, composer fade, the shimmer highlight. |
| Signals | `ok`, `ok-soft`, `fail`, `fail-line`, `info`, `info-line`, `merged`, `idle`, `hex-idle` | Done and passing, failing, docs labels, merged PRs, idle bees. |

Rules:
- Body text is `ink` or `ink-chat` on `bg` or `glass`. `ink-muted` and `ink-faint` are for supporting text only and both stay above 4.5:1 on `bg` and `glass` in every theme.
- Never put `ink` text on a honey fill; use `on-honey`.
- Never use `ok` or `fail` without the symbol and the word (✓ Done, ✗ 1 check failing). They are a green and an orange and are not told apart by hue alone.
- Never add a gradient to a surface. The only gradients are the orbs, the vignette, the composer fade and the shimmer.

## Theme system

Three themes ship, picked in Settings › Appearance. Every color token has a value in each.

| Theme id | Name | What changes |
| --- | --- | --- |
| `night` | Honey night (default) | The look in the designs: `#0c0b0a` ground, 58% glass, a faint honeycomb and orbs. |
| `dusk` | Honey dusk | A lifted brown-grey ground (`#1c1915`), slightly lighter glass and text so it reads in a bright room. Same honey. |
| `contrast` | High contrast | Pure black, nearly opaque glass, white text, a brighter honey (`#ffe066`), lines at 50 to 75% white so every edge meets 3:1, and no honeycomb, orbs or vignette. Text pairs reach 7:1. |

How a theme is applied:
- Set `data-theme="night" | "dusk" | "contrast"` on the root element. Every token is a CSS custom property, so nothing else changes.
- Accent: the user can pick Honey `#ffd21f` (default), Amber `#f5b800` or Wax `#ffc857`. Swap `--honey` and `--honey-hover` on the root (Amber hover `#ffc61a`, Wax hover `#ffd47a`); the honey tints are written with the default honey and stay as they are. `on-honey` stays `#121110` for all three.
- Glass blur: the Settings slider (0 to 40 px) writes `--blur-glass` on the root. At 0 the glass still keeps its fill and border.
- Reduce motion: honor `prefers-reduced-motion` and the Reduce motion switch by setting `data-motion="reduce"` on the root. Both stop the orbs, pulses, shimmer, enter animations and lift.
- A new theme must define every color token, keep `honey` as the only accent, and check every text pair at 4.5:1 (7:1 for a high-contrast theme).

## Typography

Two families from Google Fonts: IBM Plex Sans (400, 500, 600, 700) for everything, IBM Plex Mono (400, 500) for paths, branches, timers, ports and counts. The fallback stacks are in `type.families`.

| Style | Size / line | Weight | Use |
| --- | --- | --- | --- |
| `display` | 30 / 1.2, −0.02em | 500 | The empty-chat question only |
| `page-title` | 22 / 1.25, −0.02em | 500 | Section page titles |
| `drawer-title` | 18 / 1.3 | 600 | Drawer titles |
| `chat-title` | 15 / 1.35 | 600 | The open chat's title, sidebar heads |
| `composer` | 15.5 / 1.55 | 400 | Typing in the main composer |
| `message`, `bubble` | 15 / 1.6 and 1.55 | 400 | Chat text |
| `thinking` | 14.5 / 1.4 | 400 | Shimmer lines, the mini composer |
| `row-title` | 14.5 / 1.35 | 600 | Bee titles, card titles |
| `body` | 13.5 / 1.45 | 400, 500 for labels | Rows, menu items, switches |
| `label`, `section-label` | 13 | 500, 600 | Buttons and segments; group labels in `ink-soft` |
| `cta` | 13.5 | 600 | Honey buttons |
| `meta` | 12.5 | 400 | Subtitles, tool buttons |
| `caption` | 12 | 400 | Descriptions, status words |
| `mono-meta`, `mono-path` | 12, 11.5 | 400 | Timers and counts; paths and branches |
| `hex-initials` | 10.5 (9.5, 11, 7.5) | 600 | Initials in a hex |
| `badge` | 9.5 | 700 | Rail badges |

Rules: titles are tracked −0.02em at 22px and up and −0.01em at 15px; nothing else is tracked. No all-caps labels. No italics.

## Space and layout

- Spacing steps are the exact pixel values the screens use: 2, 4, 6, 8, 10, 12, 14, 16, 18, 22, 28, 36 and 130 (`space-*`).
- The shell: rail 64px, sidebar 236px (252px in Hive chat), drawer 336px, all glass, 12px from the window and from each other. The main column has no glass; its content sits 28px from its sides.
- The chat feed and composer are at most 800px wide and centered. Section content is at most 900px. The Ask the hive bar is at most 760px.
- Scroll areas keep 130px of bottom padding so the floating composer never covers the last item.
- Breakpoints: drawer hides under 1180px, sidebar under 960px, rail under 640px.

## Shape

- Radii come from `radius-*` and follow size: 7 to 9px inside segments, 10px buttons, 11px nav rows and tracks, 12 to 13px rows and inline boxes, 14px toasts, 16px cards and menus, 18px panels, 20px the composer.
- The hexagon is the brand shape: pointy-top `clip-path: polygon(50% 0, 100% 25%, 100% 75%, 50% 100%, 0 75%, 0 25%)`. Use it for bee initials and workspace tiles, nothing else.
- Rings (conic gradients over `track-ring`) show progress for bees and pull requests.

## Depth, glass and light

- Depth comes from glass and blur, not from stacked shadows. Every glass surface has the same `shadow-glass`: a 1px white top highlight at 5% and a soft 18 / 50px drop.
- Honey light: honey buttons glow on hover (`shadow-honey-hover`), the active rail bar glows (`shadow-rail-active`), the empty-chat mark glows (`shadow-mark`), live dots pulse (`shadow-pulse`).
- The Backdrop (honeycomb at 4.5%, orbs, vignette) is always there behind the glass.

## Motion

- One easing for everything that moves: `ease-out` (cubic-bezier(0.2, 0.8, 0.2, 1)).
- Hover colors `dur-fast` (160ms). Switches, focus and popovers `dur-base` (200ms). Card lift `dur-lift` (220ms, 2px up). Bars `dur-bar` (300ms). Arrivals `dur-enter` (380ms: up 8px, from 99% scale and 3px blur). Ring color `dur-ring` (600ms).
- Loops: live-dot pulse `dur-pulse` (1.8s), shimmer on working text `dur-shimmer` (2.4s, linear), orbs `dur-orb-top` and `dur-orb-bottom` (18s and 22s, alternate).
- Only working and waiting things loop. A finished bee is still.
- All loops and entrances stop under reduced motion.

## Iconography

- A small custom line set on a 24px grid, `stroke="currentColor"`, round caps and joins, no fills. Stroke 1.7 at 20px in the rail, 1.8 at 13 to 16px, 2 to 2.4 for tiny marks. See the Icons component.
- Icons take their color from text: `ink-muted` idle, `ink` on hover, `honey` when active.
- States use text symbols, not icons: ● ◆ ○ ‖ ✓ ■ ✗.
- No emoji, no icon fonts, no filled or two-tone icons.

## Imagery and the logo

- The logo is the brain-with-bees mark in `assets/Logos/hivemind-logo.png`. It appears in the rail (28 × 26 with a honey glow), on the Manager's 30px tile (19 × 18), on the empty-chat 64px tile (38 × 36) and in the Ask the hive bar (19 × 18).
- Always show it on a dark ground or a `honey-wash` tile. Never recolor, outline or stretch it.
- There are no photos or illustrations in the interface. The honeycomb and orbs are the only decoration.

## Accessibility

- Focus is a solid 2px `honey` outline with a 2px offset on every focusable element; the composer shows focus on its whole box instead.
- Text pairs meet 4.5:1 in every theme; High contrast meets 7:1 and gives every edge a 3:1 line.
- Status always has a symbol and a word. Switches use `role="switch"`, segments `aria-pressed`, menus `menuitemradio`, approvals `alertdialog`, toasts `status`.
- Every rail link and icon button has an `aria-label`. Every keyboard shortcut has a clickable equivalent.

## Do and don't

- Do keep one honey button per view. Don't make a secondary action honey to draw attention.
- Do show what a bee is doing in one plain sentence. Don't show code, diffs or logs in the chat.
- Do put risky actions behind an approval box. Don't let a saved rule cover push, merge, branch switches, secrets, outside network calls or settings changes.
- Do reuse the shell in every section. Don't add a top bar or top tabs.
- Don't use blue-purple gradients, colored left-border cards, emoji or extra accent colors.
