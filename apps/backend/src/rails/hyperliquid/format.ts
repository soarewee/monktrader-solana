import type { HlLevel } from "./markets.js";

const stripZeros = (s: string) => (s.includes(".") ? s.replace(/\.?0+$/, "") : s);

/**
 * HL price rules: ≤5 significant figures, ≤(6 perp | 8 spot) − szDecimals decimals,
 * integer prices always allowed. Rounds to nearest; callers add slippage buffers.
 */
export function formatPx(px: number, szDecimals: number, kind: "perp" | "spot"): string {
  if (!Number.isFinite(px) || px <= 0) throw new Error(`invalid price ${px}`);
  const maxDecimals = Math.max(0, (kind === "perp" ? 6 : 8) - szDecimals);
  const sig = Number(px.toPrecision(5));
  // ≥ 1e5: 5 sig figs can't represent every integer, but integers are always valid.
  if (sig >= 100_000) return String(Math.round(px));
  // Round half-up at the decimal cap using a small epsilon against binary float error.
  const f = 10 ** maxDecimals;
  const capped = Math.round(sig * f + 1e-9) / f;
  return stripZeros(capped.toFixed(maxDecimals));
}

/** Floors size to szDecimals. Returns "0" when the size is below one lot. */
export function formatSz(sz: number, szDecimals: number): string {
  if (!Number.isFinite(sz) || sz < 0) throw new Error(`invalid size ${sz}`);
  const f = 10 ** szDecimals;
  return stripZeros((Math.floor(sz * f + 1e-9) / f).toFixed(szDecimals));
}

/** Consumes levels in order until `size` is filled (or the book runs out). */
export function walkBook(levels: HlLevel[], size: number): { avgPx: number; worstPx: number; filled: number } {
  let filled = 0;
  let cost = 0;
  let worstPx = levels[0]?.px ?? 0;
  for (const l of levels) {
    if (filled >= size) break;
    const take = Math.min(l.sz, size - filled);
    filled += take;
    cost += take * l.px;
    worstPx = l.px;
  }
  return { avgPx: filled > 0 ? cost / filled : 0, worstPx, filled };
}
