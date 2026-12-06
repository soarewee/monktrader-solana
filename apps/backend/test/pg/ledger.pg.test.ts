import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, type Db } from "../../src/db/db.js";
import { PgPaperLedger } from "../../src/engine/paper/pgLedger.js";
import type { ExecutableLeg, Fill } from "../../src/domain/types.js";
import type { LegResult } from "../../src/engine/executor.js";
import { freshDb } from "./_db.js";

let db: Db;
beforeAll(async () => { db = await freshDb(); });
afterAll(async () => { await db.end(); });

const leg = (id: string, o: Partial<ExecutableLeg> = {}): ExecutableLeg => ({
  id, entity: id, productId: id.toUpperCase(), rail: "spot", assetClass: "crypto", side: "long", weight: 0.5, sources: [], notionalUsd: 50, ...o,
});
const fill = (legId: string, o: Partial<Fill> = {}): Fill => ({
  legId, rail: "spot", mode: "paper", status: "filled", filledSize: 0.00018, avgPrice: 60744.5, feeUsd: 0.0049, ref: "r", at: 1_700_000_000_123, ...o,
});

describe("migrations", () => {
  it("are idempotent (run on every boot)", async () => {
    await migrate(db);
    await migrate(db);
    const rows = await db`SELECT count(*)::int AS n FROM schema_migrations`;
    expect(rows[0]!.n).toBeGreaterThan(0);
  });
});

describe("PgPaperLedger", () => {
  it("records only filled paper results, keeping numeric precision", async () => {
    const l = new PgPaperLedger(db, "alice");
    const results: LegResult[] = [
      { leg: leg("a"), fill: fill("a") },
      { leg: leg("b"), error: "no route" },
      { leg: leg("c"), fill: fill("c", { status: "rejected" }) },
      { leg: leg("d"), fill: fill("d", { mode: "live" }) },
      { leg: leg("p", { rail: "prediction", outcome: "no", side: "long" }), fill: fill("p", { rail: "prediction", filledSize: 38.7597, avgPrice: 0.387 }) },
    ];
    const rec = await l.record("b1", results);
    expect(rec.map((p) => p.legId)).toEqual(["a", "p"]);
    const all = await l.all();
    expect(all[0]).toEqual({ basketId: "b1", legId: "a", rail: "spot", productId: "A", side: "long", size: 0.00018, entryPrice: 60744.5, feesUsd: 0.0049, openedAt: 1_700_000_000_123 });
    expect(all[1]).toMatchObject({ outcome: "no", size: 38.7597, entryPrice: 0.387 });
  });

  it("closing a basket fixes its result, takes it out of the open positions, and only once", async () => {
    const l = new PgPaperLedger(db, "closer");
    await l.record("stop-me", [{ leg: leg("a"), fill: fill("a", { filledSize: 2, avgPrice: 100, feeUsd: 1 }) }, { leg: leg("s", { side: "short" }), fill: fill("s", { filledSize: 2, avgPrice: 100, feeUsd: 1 }) }]);
    await l.record("keep-me", [{ leg: leg("k"), fill: fill("k") }]);
    const done = await l.close("stop-me", () => 110, 1_800_000_000_000);
    expect(done.map((p) => [p.legId, p.exitPrice, p.closedAt, p.pnlUsd])).toEqual([["a", 110, 1_800_000_000_000, 19], ["s", 110, 1_800_000_000_000, -21]]);
    expect((await l.all()).map((p) => p.basketId)).toEqual(["keep-me"]);
    expect(await l.closed()).toEqual(done);
    expect(await l.close("stop-me", () => 120, 1_800_000_000_001)).toEqual([]);
    expect(await new PgPaperLedger(db, "someone-else").close("keep-me", () => 1, 1)).toEqual([]);
  });

  it("isolates users and persists across client instances", async () => {
    await new PgPaperLedger(db, "bob").record("b2", [{ leg: leg("x"), fill: fill("x") }]);
    expect(await new PgPaperLedger(db, "bob").all()).toHaveLength(1);
    expect((await new PgPaperLedger(db, "alice").all()).map((p) => p.legId)).toEqual(["a", "p"]);
    expect(await new PgPaperLedger(db, "carol").all()).toEqual([]);
  });
});
