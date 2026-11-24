import { blend, contrastRatio } from "./opencode/color";
import type { HexColor } from "./opencode/types";

const WHITE: HexColor = "#ffffff";
const BLACK: HexColor = "#000000";

export function ensureContrast(fg: HexColor, bgs: HexColor[], min: number): HexColor {
  const worst = (c: HexColor) => Math.min(...bgs.map((bg) => contrastRatio(c, bg)));
  const target = bgs.length && contrastRatio(BLACK, bgs[0]) > contrastRatio(WHITE, bgs[0]) ? BLACK : WHITE;
  let best = fg;
  for (let step = 0; step <= 20; step++) {
    const c = step === 0 ? fg : blend(target, fg, step * 0.05);
    if (worst(c) >= min) return c;
    if (worst(c) > worst(best)) best = c;
  }
  return best;
}
