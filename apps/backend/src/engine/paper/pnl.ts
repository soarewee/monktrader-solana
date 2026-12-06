import type { PaperPosition } from "./ledger.js";

export interface MarkedRow extends PaperPosition {
  mark: number;
  pnlUsd: number;
  /** When the mark was read from the venue (ms). Older than a few seconds means the venue failed and this is its last price. */
  markAt?: number;
}

export interface MarkResult {
  rows: MarkedRow[];
  totalPnlUsd: number;
  unmarked: { legId: string; error: string }[];
}

/** PnL net of entry fees. Long: (mark − entry)·size; short: (entry − mark)·size. */
export async function markToMarket(
  positions: PaperPosition[],
  mark: (p: PaperPosition) => Promise<number | { price: number; at: number }>,
): Promise<MarkResult> {
  const unmarked: MarkResult["unmarked"] = [];
  const rows = await Promise.all(
    positions.map(async (p): Promise<MarkedRow> => {
      try {
        const got = await mark(p);
        const m = typeof got === "number" ? got : got.price;
        const gross = (p.side === "long" ? m - p.entryPrice : p.entryPrice - m) * p.size;
        return { ...p, mark: m, pnlUsd: gross - p.feesUsd, ...(typeof got === "number" ? {} : { markAt: got.at }) };
      } catch (e) {
        unmarked.push({ legId: p.legId, error: e instanceof Error ? e.message : String(e) });
        return { ...p, mark: NaN, pnlUsd: NaN };
      }
    }),
  );
  const totalPnlUsd = rows.reduce((s, r) => (Number.isFinite(r.pnlUsd) ? s + r.pnlUsd : s), 0);
  return { rows, totalPnlUsd, unmarked };
}
