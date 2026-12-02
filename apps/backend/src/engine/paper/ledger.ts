import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { VenueId, Rail, Side } from "../../domain/types.js";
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
}

export interface Ledger {
  record(basketId: string, results: LegResult[]): Promise<PaperPosition[]>;
  all(): Promise<PaperPosition[]>;
}

/** Append-only JSON ledger of paper fills. Single-process dev store (Postgres in production). */
export class PaperLedger implements Ledger {
  constructor(private readonly path = "data/paper/ledger.json") {}

  async all(): Promise<PaperPosition[]> {
    try {
      return JSON.parse(await readFile(this.path, "utf8")) as PaperPosition[];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  }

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
    if (added.length === 0) return added;
    const next = [...(await this.all()), ...added];
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp-${process.pid}`;
    await writeFile(tmp, JSON.stringify(next, null, 2));
    await rename(tmp, this.path); // atomic replace
    return added;
  }
}
