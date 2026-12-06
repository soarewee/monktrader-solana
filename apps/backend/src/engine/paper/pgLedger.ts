import type { Db } from "../../db/db.js";
import type { LegResult } from "../executor.js";
import { type ClosedPaperPosition, type Ledger, type PaperPosition, realizedPnl, termsFields } from "./ledger.js";

/** Per-user paper ledger in Postgres (survives restarts, shared across instances). */
export class PgPaperLedger implements Ledger {
  constructor(private readonly db: Db, private readonly userId: string) {}

  async record(basketId: string, results: LegResult[]): Promise<PaperPosition[]> {
    const added: PaperPosition[] = results
      .filter((r) => r.fill?.mode === "paper" && r.fill.status === "filled")
      .map(({ leg, fill, quote, venue: filledOn }) => ({
        basketId,
        legId: leg.id,
        rail: leg.rail,
        productId: leg.productId,
        ...(leg.outcome ? { outcome: leg.outcome } : {}),
        ...((filledOn ?? leg.venue) ? { venue: filledOn ?? leg.venue } : {}),
        side: leg.side,
        size: fill!.filledSize,
        entryPrice: fill!.avgPrice,
        feesUsd: fill!.feeUsd,
        openedAt: fill!.at,
        ...termsFields(quote?.terms),
      }));
    if (!added.length) return added;
    await this.db`INSERT INTO paper_positions ${this.db(
      added.map((p) => ({
        user_id: this.userId,
        basket_id: p.basketId,
        leg_id: p.legId,
        rail: p.rail,
        product_id: p.productId,
        outcome: p.outcome ?? null,
        venue: p.venue ?? null,
        side: p.side,
        size: p.size,
        entry_price: p.entryPrice,
        fees_usd: p.feesUsd,
        opened_at: p.openedAt,
        leverage: p.leverage ?? null,
        carry_apy: p.carryApy ?? null,
      })),
    )}`;
    return added;
  }

  async all(): Promise<PaperPosition[]> {
    const rows = await this.db`SELECT * FROM paper_positions WHERE user_id = ${this.userId} AND closed_at IS NULL ORDER BY id`;
    return rows.map(toPosition);
  }

  async closed(): Promise<ClosedPaperPosition[]> {
    const rows = await this.db`SELECT * FROM paper_positions WHERE user_id = ${this.userId} AND closed_at IS NOT NULL ORDER BY closed_at, id`;
    return rows.map(toClosed);
  }

  async close(basketId: string, exitPrice: (p: PaperPosition) => number, at: number): Promise<ClosedPaperPosition[]> {
    return this.db.begin(async (tx) => {
      // Locked, so two presses can't both close the same rows.
      const open = await tx`SELECT * FROM paper_positions WHERE user_id = ${this.userId} AND basket_id = ${basketId} AND closed_at IS NULL ORDER BY id FOR UPDATE`;
      const done: ClosedPaperPosition[] = [];
      for (const r of open) {
        const p = toPosition(r);
        const px = exitPrice(p);
        const pnlUsd = realizedPnl(p, px, at);
        await tx`UPDATE paper_positions SET closed_at = ${at}, exit_price = ${px}, realized_pnl_usd = ${pnlUsd} WHERE id = ${r.id}`;
        done.push({ ...p, exitPrice: px, closedAt: at, pnlUsd });
      }
      return done;
    }) as Promise<ClosedPaperPosition[]>;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toPosition(r: any): PaperPosition {
  return {
      basketId: r.basket_id,
      legId: r.leg_id,
      rail: r.rail,
      productId: r.product_id,
      ...(r.outcome ? { outcome: r.outcome } : {}),
      ...(r.venue ? { venue: r.venue } : {}),
      side: r.side,
      size: Number(r.size),
      entryPrice: Number(r.entry_price),
      feesUsd: Number(r.fees_usd),
      openedAt: Number(r.opened_at),
      ...(r.leverage != null ? { leverage: Number(r.leverage) } : {}),
      ...(r.carry_apy != null ? { carryApy: Number(r.carry_apy) } : {}),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const toClosed = (r: any): ClosedPaperPosition => ({ ...toPosition(r), exitPrice: Number(r.exit_price), closedAt: Number(r.closed_at), pnlUsd: Number(r.realized_pnl_usd) });
