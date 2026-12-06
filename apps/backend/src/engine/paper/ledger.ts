import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { LegTerms, VenueId, Rail, Side } from "../../domain/types.js";
import type { LegResult } from "../executor.js";

export interface PaperPosition {
  basketId: string;
  legId: string;
  rail: Rail;
  productId: string;
  outcome?: "yes" | "no";
  /** The venue the leg filled on (category routers). */
  venue?: VenueId;
  side: Side;
  size: number;
  entryPrice: number;
  feesUsd: number;
  openedAt: number;
  /** Loop legs: exposure over own money (size·entry is the whole exposure, size·entry/leverage what the user put in). */
  leverage?: number;
  /** lp/loop legs: yearly rate the user's own money earns (+) or pays (−) on top of the price move. */
  carryApy?: number;
}

/** A practice position after its take was stopped: sold at `exitPrice`, result fixed. */
export interface ClosedPaperPosition extends PaperPosition {
  exitPrice: number;
  closedAt: number;
  /** Net of the entry fees, like the running PnL. */
  pnlUsd: number;
}

const YEAR_MS = 365 * 24 * 3_600_000;

/** What the user put into the position: size·entry, or its share of it for a loop. */
export const ownMoneyUsd = (p: Pick<PaperPosition, "size" | "entryPrice" | "leverage">): number => (p.size * p.entryPrice) / (p.leverage ?? 1);

/** Pool fees earned (lp) or loan interest net of deposit yield (loop) since the position opened, at its carry rate. */
export const accruedCarryUsd = (p: Pick<PaperPosition, "size" | "entryPrice" | "leverage" | "carryApy" | "openedAt">, at: number): number =>
  p.carryApy ? (ownMoneyUsd(p) * p.carryApy * Math.max(0, at - p.openedAt)) / YEAR_MS : 0;

/**
 * PnL net of entry fees at price `mark`, as of `at`. Long: (mark − entry)·size; short: (entry − mark)·size; plus any
 * carry. A loop can't lose more than the money put in: the lender sells the collateral before that.
 */
export function positionPnl(p: PaperPosition, mark: number, at: number): number {
  const gross = (p.side === "long" ? mark - p.entryPrice : p.entryPrice - mark) * p.size;
  const pnl = gross + accruedCarryUsd(p, at) - p.feesUsd;
  return p.leverage ? Math.max(pnl, -ownMoneyUsd(p) - p.feesUsd) : pnl;
}

export const realizedPnl = (p: PaperPosition, exitPrice: number, at = p.openedAt): number => positionPnl(p, exitPrice, at);

/** The position fields a quote's lp/loop terms fix. */
export const termsFields = (t: LegTerms | undefined): Pick<PaperPosition, "leverage" | "carryApy"> =>
  t ? { ...(t.leverage ? { leverage: t.leverage } : {}), carryApy: t.carryApy } : {};

export interface Ledger {
  record(basketId: string, results: LegResult[]): Promise<PaperPosition[]>;
  /** Open positions only. */
  all(): Promise<PaperPosition[]>;
  /**
   * Stops a basket: every open position in it is closed at the price given for it and leaves `all()`.
   * Returns what was closed (empty when the basket has nothing open, e.g. a second press).
   */
  close(basketId: string, exitPrice: (p: PaperPosition) => number, at: number): Promise<ClosedPaperPosition[]>;
  closed(): Promise<ClosedPaperPosition[]>;
}

type Stored = PaperPosition & Partial<Pick<ClosedPaperPosition, "exitPrice" | "closedAt" | "pnlUsd">>;
const isClosed = (p: Stored): p is ClosedPaperPosition => p.closedAt !== undefined;

/** Append-only JSON ledger of paper fills. Single-process dev store (Postgres in production). */
export class PaperLedger implements Ledger {
  constructor(private readonly path = "data/paper/ledger.json") {}

  private async read(): Promise<Stored[]> {
    try {
      return JSON.parse(await readFile(this.path, "utf8")) as Stored[];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  }

  private async write(next: Stored[]): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp-${process.pid}`;
    await writeFile(tmp, JSON.stringify(next, null, 2));
    await rename(tmp, this.path); // atomic replace
  }

  async all(): Promise<PaperPosition[]> {
    return (await this.read()).filter((p) => !isClosed(p));
  }

  async closed(): Promise<ClosedPaperPosition[]> {
    return (await this.read()).filter(isClosed);
  }

  async close(basketId: string, exitPrice: (p: PaperPosition) => number, at: number): Promise<ClosedPaperPosition[]> {
    const done: ClosedPaperPosition[] = [];
    const next = (await this.read()).map((p) => {
      if (p.basketId !== basketId || isClosed(p)) return p;
      const px = exitPrice(p);
      const closed = { ...p, exitPrice: px, closedAt: at, pnlUsd: realizedPnl(p, px, at) };
      done.push(closed);
      return closed;
    });
    if (done.length > 0) await this.write(next);
    return done;
  }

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
    if (added.length === 0) return added;
    await this.write([...(await this.read()), ...added]);
    return added;
  }
}
