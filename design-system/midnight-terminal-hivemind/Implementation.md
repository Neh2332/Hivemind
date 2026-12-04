# Implementation

How to build Hivemind UI with this system in any web-based stack (React, Svelte, plain HTML, Electron or Tauri front ends). Native shells follow the same values.

## 1. CSS variables

Every token becomes a custom property with the same name. Paste this once at the app root (it mirrors `tokens.json`; if the two ever disagree, `tokens.json` wins):

```css
:root {
  /* grounds */
  --bg-000:#060708; --bg-050:#0a0b0d; --bg-100:#0f1012; --bg-150:#141518;
  --bg-200:#17181b; --bg-250:#1c1d20; --bg-300:#1e1f22; --bg-350:#222327;
  /* lines and fills */
  --line-subtle:rgba(255,255,255,.05); --line:rgba(255,255,255,.07); --line-strong:rgba(255,255,255,.10);
  --fill-ghost:rgba(255,255,255,.07);
  /* ink */
  --ink-strong:#f5f5f5; --ink:#ececec; --ink-soft:#c9cacd; --ink-muted:#93959a; --ink-dim:#8a8c91; --ink-faint:#6e7075; --ink-ghost:#3d3f43;
  /* accent and signals */
  --accent:#facc15; --accent-ink:#060708; --accent-soft:rgba(250,204,21,.12); --accent-tint:rgba(250,204,21,.09);
  --accent-line:rgba(250,204,21,.35); --accent-pale:#fef08a;
  --danger:#f87171; --danger-ink:#fca5a5; --danger-soft:rgba(248,113,113,.14); --invert:#ececec;
  /* type */
  --font-display:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
  --font-sans:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
  --font-mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  /* spacing */
  --space-1:4px; --space-2:8px; --space-3:12px; --space-4:16px; --space-5:20px; --space-6:24px; --space-7:28px; --space-9:36px; --space-10:40px;
  /* radius */
  --radius-xs:7px; --radius-sm:12px; --radius-md:14px; --radius-lg:18px; --radius-xl:22px; --radius-2xl:26px; --radius-pill:999px;
  /* shadows */
  --edge:inset 0 0 0 1px rgba(255,255,255,.07);
  --edge-accent:inset 0 0 0 1px rgba(250,204,21,.35);
  --edge-danger:inset 0 0 0 1px rgba(248,113,113,.30);
  --nav-marker:inset 2px 0 0 #facc15;
  --overlay:0 40px 120px rgba(0,0,0,.7);
  --accent-glow:0 20px 60px rgba(250,204,21,.18);
  /* sizes */
  --sidebar-width:232px; --content-max:1360px; --control-sm:30px; --control-md:34px; --control-lg:40px;
  --nav-item:36px; --row:46px; --command-bar:62px; --icon:16px;
}
```

## 2. Base styles

```css
html, body { margin:0; background:var(--bg-000); color:var(--ink);
  font-family:var(--font-sans); font-size:14px; line-height:1.5; -webkit-font-smoothing:antialiased; }
*, *::before, *::after { box-sizing:border-box; }
button { font:inherit; color:inherit; background:none; border:0; padding:0; cursor:pointer; text-align:left; }
:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
@keyframes hm-pulse { 0%,100% { opacity:1 } 50% { opacity:.35 } }
.hm-pulse { animation:hm-pulse 1.6s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) { .hm-pulse { animation:none; } }
```

## 3. The app shell

```html
<div class="hm-app">            <!-- display:flex; flex-wrap:wrap; min-height:100vh -->
  <aside class="hm-sidebar">…</aside>   <!-- flex:0 1 var(--sidebar-width); min-width:200px; background:var(--bg-050); box-shadow:inset -1px 0 0 rgba(255,255,255,.06) -->
  <main class="hm-main">                <!-- flex:999 1 560px; min-width:0; padding:28px 36px 40px; display:flex; flex-direction:column; gap:24px; max-width:var(--content-max) -->
    <header class="hm-page-head">       <!-- flex row, wrap, align-items:flex-end, gap 14px 24px -->
      <div><h1 class="hm-title">Agents</h1><p class="hm-sub">5 in this workspace</p></div>
      <span style="flex:1"></span>
      <button class="hm-btn hm-btn--ghost">Compare</button>
      <button class="hm-btn hm-btn--primary">New agent</button>
    </header>
    …
  </main>
</div>
```

```css
.hm-title { margin:0; font:400 44px/1.05 var(--font-display); letter-spacing:-.02em; }
.hm-sub   { margin:2px 0 0; color:var(--ink-muted); }
.hm-card  { background:var(--bg-100); border-radius:var(--radius-xl); box-shadow:var(--edge); padding:var(--space-5); }
.hm-card--selected  { box-shadow:var(--edge-accent); }
.hm-card--attention { background:var(--accent-tint); box-shadow:var(--edge-accent); }
.hm-card--failure   { box-shadow:var(--edge-danger); }
.hm-card--outline   { background:transparent; box-shadow:inset 0 0 0 1.5px var(--line-strong); }
.hm-btn { display:inline-flex; align-items:center; gap:8px; height:var(--control-lg); padding:0 20px;
  border-radius:var(--radius-pill); font-weight:500; }
.hm-btn--primary  { background:var(--accent); color:var(--accent-ink); }
.hm-btn--ghost    { background:var(--fill-ghost); color:var(--ink); }
.hm-btn--invert   { background:var(--invert); color:var(--bg-000); }
.hm-btn--sm { height:var(--control-md); padding:0 14px; font-size:13px; }
.hm-seg { display:flex; gap:4px; padding:4px; border-radius:var(--radius-pill); background:var(--bg-100); }
.hm-seg > button { height:var(--control-md); padding:0 14px; border-radius:var(--radius-pill); font-size:13px; color:var(--ink-soft); }
.hm-seg > button[aria-selected="true"] { background:var(--bg-250); color:var(--ink); font-weight:500; }
.hm-mono { font-family:var(--font-mono); font-size:12.5px; }
```

## 4. Rules for new UI

1. Start from the page anatomy (title, subtitle, actions; then filter; then content). Never invent a new header.
2. A new surface is a `.hm-card`. A new list is rows inside one card with `line-subtle` dividers, not a stack of cards — unless each item has actions, then cards.
3. Use exactly one yellow primary button per view region. Everything else is ghost or inverted.
4. New status? Map it to the status table in the README. Do not add colours.
5. New icon? 16px, 24 viewBox, stroke 1.8, round joins; add it to the Iconography table.
6. Copy follows the Content fundamentals: sentence case, verbs on buttons, middle-dot meta lines.
7. Check contrast: text on any ground ≥ 4.5:1 (only `ink-faint` hints are exempt).
8. Keep the terminal untouched: Hivemind chrome frames it; it never paints over terminal output.
