import type { Db } from "../../db/db.js";
import type { LegResult } from "../executor.js";
import type { Ledger, PaperPosition } from "./ledger.js";

/** Per-user paper ledger in Postgres (survives restarts, shared across instances). */
export class PgPaperLedger implements Ledger {
  constructor(private readonly db: Db, private readonly userId: string) {}

  async record(basketId: string, results: LegResult[]): Promise<PaperPosition[]> {
    const added: PaperPosition[] = results
      .filter((r) => r.fill?.mode === "paper" && r.fill.status === "filled")
      .map(({ leg, fill, venue: filledOn }) => ({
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
      })),
    )}`;
    return added;
  }

  async all(): Promise<PaperPosition[]> {
    const rows = await this.db`SELECT * FROM paper_positions WHERE user_id = ${this.userId} ORDER BY id`;
    return rows.map((r) => ({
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
    }));
  }
}
