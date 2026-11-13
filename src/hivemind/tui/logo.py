from __future__ import annotations

import os
from collections import Counter

from rich.style import Style
from rich.text import Text

from hivemind.tui.logo_data import GRIDS, PALETTE

WORDMARK = "HIVEMIND"
TAGLINE = "a team of Claude agents you can see"
QUADRANTS = " ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█"
LUMA = {".": 0.1, "k": 0.05, "w": 1.0, "y": 0.75}


def best_size(max_cols: int, max_rows: int) -> int | None:
    fits = [c for c in GRIDS if c <= max_cols and (c + 1) // 2 <= max_rows]
    return max(fits) if fits else None


def color_allowed(plain: bool = False, theme: str = "") -> bool:
    return not plain and not os.environ.get("NO_COLOR") and theme != "monochrome"


def _cell(sub: list[str]) -> tuple[str, str | None, str | None]:
    counts = Counter(sub)
    if len(counts) == 1:
        only = sub[0]
        return (" ", None, None) if only == "." else ("█", only, None)
    two = [c for c, _ in counts.most_common(2)]
    if "." in counts and "." not in two and counts["."] >= 2:
        two = [two[0], "."]
    fg, bg = (two[1], two[0]) if two[0] == "." else (two[0], two[1])
    mask = 0
    for i, c in enumerate(sub):
        pick = c if c in (fg, bg) else min((fg, bg), key=lambda k: abs(LUMA[k] - LUMA[c]))
        if pick == fg:
            mask |= 1 << i
    return QUADRANTS[mask], fg, (None if bg == "." else bg)


def logo_text(max_cols: int, max_rows: int, plain: bool = False, theme: str = "") -> Text:
    size = best_size(max_cols, max_rows)
    if size is None or not color_allowed(plain, theme):
        return Text(WORDMARK, style="bold")
    grid = GRIDS[size]
    out = Text(no_wrap=True, overflow="crop")
    styles: dict[tuple, Style] = {}
    height = len(grid)
    for y in range(0, height, 2):
        top = grid[y]
        bottom = grid[y + 1] if y + 1 < height else "." * len(top)
        for x in range(0, len(top), 2):
            sub = [top[x], top[x + 1] if x + 1 < len(top) else ".", bottom[x], bottom[x + 1] if x + 1 < len(bottom) else "."]
            ch, fg, bg = _cell(sub)
            if fg is None:
                out.append(ch)
                continue
            key = (fg, bg)
            style = styles.get(key)
            if style is None:
                style = styles[key] = Style(color=PALETTE.get(fg, "#000000"), bgcolor=PALETTE.get(bg) if bg else None)
            out.append(ch, style)
        if y + 2 < height:
            out.append("\n")
    return out
