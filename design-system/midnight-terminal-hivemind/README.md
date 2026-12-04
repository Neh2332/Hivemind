# Midnight Terminal Hivemind

A calm, near-black workspace for running a team of Claude Code agents, with one yellow that only ever means "this is alive" or "this needs you."

Midnight Terminal Hivemind is the design system behind **Hivemind**, a desktop coding harness: a real terminal running Claude Code sits at the centre, and around it are the screens that manage agents, plans, reviews, GitHub, the Gelato Connect integration and the app's setup. This README is the source of truth. Read it top to bottom before building anything; then use `tokens.json` for exact values and the component cards for markup.

Further sections in this system:

- **Screens** — every screen in the app, its layout and what lives on it.
- **Ghostty terminal** — how the embedded terminal looks and is configured, including a ready-to-paste Ghostty theme.
- **Implementation** — CSS variables, the app shell, and the rules for writing new UI.
- **Apply with Claude Code** — the prompt to hand Claude Code so it restyles an existing Hivemind codebase.

---

## 1. Principles

1. **The terminal is the product.** Every screen either *is* the terminal or exists to unblock it. The terminal panel is the largest surface on Home and never shares its space with decoration.
2. **One colour, one meaning.** Yellow (`accent`, #facc15) marks only three things: something is running, something needs you, or something is the primary action. If everything is yellow, nothing is. Everything else is greyscale.
3. **Calm, not empty.** Near-black grounds, soft edges, generous padding, serif headlines. Density lives inside cards; the page around them breathes.
4. **Edges, not borders.** Cards are defined by a 1px inset shadow (`edge`), never a CSS border and never a drop shadow. Elevation is expressed by stepping the background (`bg-000 → bg-100 → bg-200`).
5. **Keyboard first, mouse friendly.** Every action has a shortcut shown in the UI (⌘K, 1–6, J/K, A/D), and every target is at least 44px tall or wide where it is clicked often.
6. **Agents speak plainly.** Copy is short, specific and in sentence case. It names the agent, the file and the command.

## 2. Content fundamentals

- **Voice.** Direct, quiet, specific. "test-runner would like to migrate staging", not "Action required!". No exclamation marks, no emoji.
- **Case.** Sentence case for everything: buttons ("Hand to an agent"), titles ("Run & preview"), menu items. Agent names stay lowercase-kebab as typed (`api-worker`) except **Manager**, the lead agent, which is capitalised.
- **Status words.** Exactly these, everywhere: **Working**, **Waiting** (or **Needs you** in compact pills), **Done**, **Queued**, **Paused**. In the terminal-style surfaces they may appear as `RUN` / `WAIT` / `DONE` / `IDLE`.
- **Numbers.** Real counts only, never decoration. Money as `$5.10`, tokens as `184k`, ratios as `7/9`, percentages without decimals.
- **Meta lines.** `thing · thing · thing` with a middle dot and spaces: `Sonnet · feat/auth-v2-redis`.
- **Code in copy.** Paths, branches, commands and env keys are always in the mono face: `pnpm db:migrate --env staging`.
- **Buttons are verbs.** Approve, Deny, Merge, Review, Open, Pause, Resume, Spawn in new worktree, Fix mapping & retry.

## 3. Colour

The palette is one theme, **Midnight**. It is dark only by design; a light theme is not part of this system.

### Grounds (darkest to lightest)

| Token | Hex | Use |
| --- | --- | --- |
| `bg-000` | #060708 | App ground behind everything |
| `bg-050` | #0a0b0d | Sidebar |
| `bg-100` | #0f1012 | Cards and panels (terminal, lists, details) |
| `bg-150` | #141518 | Wells in chrome: logo search button, account card |
| `bg-200` | #17181b | Selected row, inputs, code wells, prompt box |
| `bg-250` | #1c1d20 | The ON segment of a segmented control; active nav item |
| `bg-300` | #1e1f22 | Neutral chips, idle avatars |
| `bg-350` | #222327 | Highlighted row inside an overlay |

Rule: a surface is always exactly one step lighter than what it sits on. A card (`bg-100`) on the ground (`bg-000`); a selected row (`bg-200`) inside the card; the ON segment (`bg-250`) inside a track (`bg-100` or `bg-000`).

### Ink

| Token | Hex | Contrast on `bg-100` | Use |
| --- | --- | --- | --- |
| `ink-strong` | #f5f5f5 | 17.5:1 | Active labels, user input |
| `ink` | #ececec | 16.1:1 | Default text |
| `ink-soft` | #c9cacd | 11.6:1 | Secondary text, inactive segments |
| `ink-muted` | #93959a | 6.4:1 | Meta, captions, timestamps |
| `ink-dim` | #8a8c91 | 5.7:1 | Muted text in the manager chat only |
| `ink-faint` | #6e7075 | 3.8:1 — **fails AA** | Keyboard hints and group labels only |
| `ink-ghost` | #3d3f43 | decoration | Elbows, rails, empty rings, idle dots |

`ink-faint` is kept exactly as built but flagged: never use it for anything a person has to read to act. When in doubt, use `ink-muted`.

### Accent and signals

| Token | Value | Use |
| --- | --- | --- |
| `accent` | #facc15 | Primary buttons, running/attention dots, progress, logo, focus ring, active marker |
| `accent-ink` | #060708 | Text on yellow (13.2:1) |
| `accent-soft` | rgba(250,204,21,.12) | Pill behind yellow text (Running, Live, Connected) |
| `accent-tint` | rgba(250,204,21,.09) | Attention card fill (approvals, conflict banner) |
| `accent-line` | rgba(250,204,21,.35) | Edge of selected / attention cards |
| `accent-pale` | #fef08a | Added lines in diffs |
| `danger` / `danger-ink` / `danger-soft` | #f87171 / #fca5a5 / rgba(248,113,113,.14) | Failures only: failed checks, 422s, type errors |
| `fill-ghost` | rgba(255,255,255,.07) | Secondary buttons |
| `invert` | #ececec | Tertiary inverted buttons |

**Status mapping** (the most important rule in the system):

| State | Dot | Label | Avatar |
| --- | --- | --- | --- |
| Working / running | `accent` | `ink-muted` text "Working" or `accent` on `accent-soft` pill | `accent` fill, `accent-ink` initials |
| Waiting / needs you | `accent` + pulse | `accent` text **bold**, or solid `accent` pill with `accent-ink` text | `accent` fill |
| Done | `ink-ghost` | `ink-muted` | `bg-300` fill, `ink-muted` initials |
| Queued | hollow ring `ink-ghost` | `ink-muted` | `bg-300` |
| Paused | `ink-ghost` | `ink-muted` | `bg-300` |
| Failed | `danger` | `danger-ink` | — |

Waiting and Working share a hue; they are told apart by weight (bold), by fill (solid pill vs tint) and by the pulse — never by hue alone.

## 4. Typography

Four families, all from Google Fonts (no local files):

- **Inter semibold** (`display`) — page titles, stat numbers, card titles, the wordmark. Weight 600, tight tracking (−0.02em) on page titles and hero numbers. (Instrument Serif until 2026-12-02.)
- **Instrument Serif** (`serif`, `--font-serif`) — the chat session title only (`title-serif`, weight 400). `--font-display` stays Inter.
- **Inter** (`sans`) — all UI text.
- **JetBrains Mono** (`mono`) — the terminal, diffs, paths, SHAs, branches, env keys, keyboard chips.

Load them with one link:

```html
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Serif&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap">
```

| Style | Family | Size / line height | Weight | Where |
| --- | --- | --- | --- | --- |
| `display-xl` | serif | 56 / 1 | 400 | Plan percentage |
| `display-lg` | serif | 44 / 1.05 | 400 | Every page title |
| `stat` | serif | 40 / 1 (36–44) | 400 | Stat tiles |
| `display-md` | serif | 34 / 1.1 | 400 | Detail titles |
| `display-sm` | serif | 26 / 1.1 | 400 | Card titles, wordmark (24) |
| `body` | Inter | 14 / 1.5 | 400 | Default |
| `body-strong` | Inter | 14 / 1.5 | 600 | Names in cards |
| `nav` | Inter | 13.5 / 1.4 | 400 (500 active) | Sidebar, rows |
| `control` | Inter | 13 | 500 | Buttons, segments |
| `caption` | Inter | 12.5 / 1.45 | 400 | Meta under names |
| `micro` | Inter | 11.5 | 500–600 | Group labels, badges, hints |
| `terminal` | mono | 12.5 / 1.75 | 400 (500 tool names) | Terminal and diffs |
| `code-sm` | mono | 12 / 1.6 | 400 | Paths, SHAs, branches |

Rules: serif never below 24px; never bold the serif; never use mono for prose except inside the terminal; titles are one line where possible.

## 5. Layout and spacing

**The app shell.** A two-column flex row that wraps: the sidebar (`sidebar-width` 232px, min 200px, `bg-050`, 1px `line` on its right) and the main column (`flex: 999 1 560px`). The main column has padding `space-7` top (28px), `space-9` sides (36px), `space-10` bottom (40px), a max content width of `content-max` 1360px, and a vertical gap of `space-6` (24px) between sections. On narrow windows the sidebar stacks on top; nothing is sticky and nothing uses 100vh except the app root.

**Page anatomy** (every screen):

1. A header row: serif `display-lg` title, an `ink-muted` one-line subtitle under it, a flexible spacer, then page actions on the right (ghost buttons first, the yellow primary last).
2. Optional filter row: a segmented control.
3. Content: either one full-width card, or a two-column split — a list (`flex: 1 1 260–300px; max-width 300–360px`) and a detail card (`flex: 999 1 520–560px`) — or a responsive grid `repeat(auto-fit, minmax(min(220–300px,100%),1fr))` with 14–16px gaps.

**Spacing scale:** 4, 8, 12, 16, 20, 24, 28, 36, 40. Cards pad 18–22px (use `space-5`). Rows pad 0 12–14px. Button rows gap 8px. Columns gap 20–24px.

**Radius scale:** 7 (key chips), 12 (nav, rows), 14 (agent rows, inputs, wells), 18 (small cards, banners), 22 (cards and panels), 26 (dialogs), 999 (every button, pill and track). Nested radii shrink inward: a 22px card holds 14px wells holds 7px chips.

### Chat tokens

Added for the manager chat. Values are in `tokens.json`; `midnight.css` mirrors them.

| Group | Tokens |
| --- | --- |
| Grounds | `bg-panel`, `bg-surface`, `bg-raised`, `bg-well`, `bg-track`, `bg-bubble`, `bg-indicator`, `bg-avatar` |
| Lines and fills | `line-hair`, `fill-hover`, `scroll-thumb` |
| Ink | `ink-body`, `ink-user`, `ink-max`, `ink-quiet`, `ink-avatar`, `ink-placeholder`. `ink-dim` (#8a8c91) is the chat's muted text and never sits on `bg-avatar` (4.43:1) |
| Accent and diff | `accent-text`, `accent-wash`, `danger-tint`, `added-ink`, `added-line`, `added-soft`, `removed-line`, `removed-soft` |
| Type | `title-serif`, `prose`, `bubble`, `composer`, `label`, `label-strong`, `small`, `fine`, `body-sm`, `avatar`, `code-xs`, `code-md`, `diff` |
| Spacing | `space-0-75`, `space-1-5`, `space-2-5`, `space-2-75`, `space-3-5`, `space-4-5`, `space-5-5`, `space-6-5`, `space-8`, `space-20` |
| Radius | `radius-code`, `radius-card`, `radius-bubble`, `radius-composer` |
| Shadow | `edge-hair`, `edge-ring`, `edge-approval`, `edge-focus`, `halo` |
| Size | `session-panel`, `chat-column`, `control-xl`, `avatar-live`, `avatar-tab`, `avatar-tool`, `avatar-turn`, `avatar-row`, `dot`, `ring-hole`, `badge` |
| Motion | `ease-spring`, `dur-hover`, `dur-focus`, `dur-slide`, `dur-expand`, `dur-block`, `dur-breathe`, `dur-shimmer-text` |

The global `.hm-hex` class clips any element to the avatar hexagon.

## 6. Components (overview)

Each component has a card with a live preview and its own guidelines. The full set:

- **Button** — primary (yellow), ghost (`fill-ghost`), inverted (`invert`), disabled. All pills, 30/34/40px tall.
- **Status pill** — Working, Needs you, Done, Queued, Failed, Live.
- **Segmented control** — the pill track used for every filter and tab.
- **Card** — the base surface: `bg-100`, `radius-xl`, `edge`; variants: selected (`edge-accent`), attention (`accent-tint` + `accent-line`), failure (`edge-danger`), outlined placeholder (`line-strong`, transparent).
- **Stat tile** — label, serif number, caption, optional progress bar.
- **Switch** — 44×26 track, yellow when on, with `role="switch"`.
- **Agent row** — avatar, name, task, status.
- **Plan step** — round checkbox (done / in progress / waiting / to do), text, owner, note pill.
- **Sidebar** — wordmark, notifications, the logo search button, grouped items with line icons, account card.
- **Logo search button** — the yellow hexagon with a magnifier; opens the command bar.
- **Command bar** — the bottom-docked yellow search for anything.
- **Terminal panel** — the Ghostty / Claude Code panel.
- **Approval card** — the permission prompt as a card, with Approve / Deny.
- **Diff hunk** — header with Accept / Reject, mono lines with + and −.

## 7. Iconography

Line icons only, drawn inline as SVG: 16px box, `viewBox="0 0 24 24"`, `stroke="currentColor"`, `stroke-width="1.8"`, round caps and joins, no fills. They take their colour from the text they sit with. Icon-only buttons always carry `aria-label`; decorative icons carry `aria-hidden="true"`. Never emoji. The sidebar set:

| Item | Shape |
| --- | --- |
| Home | house: `M3 11l9-7 9 7v9H15v-6H9v6H3z` |
| Inbox | tray: `M3 13l3-8h12l3 8v6H3z` + `M3 13h5l1 3h6l1-3h5` |
| Review | split with plus and minus: `M12 3v18` `M4 9h5M6.5 6.5v5` `M15 15h5` |
| Agents | two people |
| Plans | checklist with three lines |
| Tasks | rounded square with a tick |
| Workspace | folder: `M3 6.5h6l2 2h10V19H3z` |
| Run & preview | play triangle: `M7 5l12 7-12 7z` |
| GitHub | branch: three circles joined |
| History | clock |
| Gelato Connect | box: `M3 7.5l9-4.5 9 4.5v9L12 21l-9-4.5z` + `M3 7.5l9 4.5 9-4.5M12 12v9` |
| Context | book |
| Usage | three bars: `M5 20V11M12 20V4M19 20v-7` |
| Environment | key |
| Settings | two sliders |
| Notifications | bell |
| Search | magnifier, stroke 2.6 inside the logo |

**The logo** is a yellow hexagon (`clip-path: polygon(25% 4%, 75% 4%, 100% 50%, 75% 96%, 25% 96%, 0% 50%)`) holding a black magnifier — the logo is also the search button. The wordmark is "hivemind" in lowercase Instrument Serif. No other logo file exists; draw it from these rules.

## 8. Interaction

- **Hover:** rows and ghost buttons lighten one ground step (`rgba(255,255,255,0.04–0.05)` overlay).
- **Selected:** `bg-200` (in lists) or `bg-250` (segments, nav) plus the `nav-marker` 2px yellow left edge, or `edge-accent` on a card.
- **Focus:** a 2px `accent` outline, 2px offset, on every focusable element (`:focus-visible`).
- **Pulse:** only on Waiting dots and the terminal's "✻ Working…" line: opacity 1 → .35 → 1 over 1.6s. Disabled under `prefers-reduced-motion`.
- **Overlays:** dim the app with `rgba(3,3,4,0.55–0.62)` and a 6–10px backdrop blur; the dialog uses `radius-2xl` and the `overlay` shadow.
- **Shortcuts shown in the UI:** ⌘K search, 1–6 open a command-bar result, Tab switch scope, ⌘⏎ ask Manager, J/K move, A approve, D deny, R reply, esc close.

## 9. Accessibility

- Text meets 4.5:1 on its ground except `ink-faint` (flagged above).
- States differ in weight, fill or shape, not just colour; yellow states also carry words.
- Real `<button>`, `<a href>`, `<input>` with `<label>` (visually hidden where the design has no visible label). Switches use `role="switch"` and `aria-checked`; segmented controls use `role="tablist"` / `role="tab"` / `aria-selected`; the active nav item uses `aria-current="page"`.
- Hit targets are ≥44px for rows and primary actions; 30–34px pills appear only inside cards next to larger targets.

## 10. Do and don't

- **Do** keep yellow to under 5% of any screen's area (the command bar input is the one exception, by design).
- **Do** let the terminal be the biggest thing on Home.
- **Do** use the inset `edge` for every card.
- **Don't** add gradients, glows or drop shadows to cards; the only glow is `accent-glow` under the command bar.
- **Don't** introduce a second accent colour. Red appears only for failures.
- **Don't** use the serif for buttons, labels or anything under 24px.
- **Don't** put words on coloured blocks except inside buttons and pills.
