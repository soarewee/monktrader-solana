import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExecutableLeg, Fill } from "../src/domain/types.js";
import type { LegResult } from "../src/engine/executor.js";
import { PaperLedger, type PaperPosition } from "../src/engine/paper/ledger.js";
import { markToMarket } from "../src/engine/paper/pnl.js";

const leg = (id: string, o: Partial<ExecutableLeg> = {}): ExecutableLeg => ({
  id, entity: id, productId: id.toUpperCase(), rail: "jupiter-swap", assetClass: "crypto", side: "long", weight: 0.5, sources: [], notionalUsd: 50, ...o,
});
const fill = (legId: string, o: Partial<Fill> = {}): Fill => ({
  legId, rail: "jupiter-swap", mode: "paper", status: "filled", filledSize: 2, avgPrice: 25, feeUsd: 0.1, ref: `r-${legId}`, at: 1000, ...o,
});

const tmpLedger = () => new PaperLedger(join(mkdtempSync(join(tmpdir(), "ledger-")), "ledger.json"));

describe("PaperLedger", () => {
  it("records only filled paper results", async () => {
    const l = tmpLedger();
    const results: LegResult[] = [
      { leg: leg("a"), fill: fill("a") },
      { leg: leg("b"), error: "no route" },
      { leg: leg("c"), fill: fill("c", { status: "rejected" }) },
      { leg: leg("d"), fill: fill("d", { mode: "live" }) },
    ];
    const recorded = await l.record("basket-1", results);
    expect(recorded.map((p) => p.legId)).toEqual(["a"]);
    expect(recorded[0]).toMatchObject({ basketId: "basket-1", productId: "A", side: "long", size: 2, entryPrice: 25, feesUsd: 0.1, openedAt: 1000 });
  });

  it("persists across instances and appends", async () => {
    const l = tmpLedger();
    await l.record("b1", [{ leg: leg("a"), fill: fill("a") }]);
    await l.record("b2", [{ leg: leg("p", { rail: "jupiter-prediction", outcome: "no" }), fill: fill("p", { rail: "jupiter-prediction" }) }]);
    const reloaded = new PaperLedger((l as any).path);
    const all = await reloaded.all();
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ basketId: "b2", outcome: "no", rail: "jupiter-prediction" });
  });

  it("keeps the venue of a prediction-router leg so PnL can mark it on the right venue", async () => {
    const l = tmpLedger();
    await l.record("b3", [{ leg: leg("q", { rail: "prediction", venue: "limitless", outcome: "yes" }), fill: fill("q", { rail: "prediction" }) }]);
    expect((await new PaperLedger((l as any).path).all())[0]).toMatchObject({ rail: "prediction", venue: "limitless", outcome: "yes" });
  });

  it("empty ledger file returns []", async () => {
    expect(await tmpLedger().all()).toEqual([]);
  });
});

describe("markToMarket", () => {
  const pos = (o: Partial<PaperPosition>): PaperPosition => ({
    basketId: "b", legId: "x", rail: "jupiter-swap", productId: "X", side: "long", size: 2, entryPrice: 100, feesUsd: 1, openedAt: 0, ...o,
  });

  it("long and short PnL net of fees", async () => {
    const r = await markToMarket([pos({ legId: "l" }), pos({ legId: "s", side: "short" })], async () => 110);
    expect(r.rows[0]!.pnlUsd).toBeCloseTo(2 * 10 - 1, 10);
    expect(r.rows[1]!.pnlUsd).toBeCloseTo(2 * -10 - 1, 10);
    expect(r.totalPnlUsd).toBeCloseTo(19 - 21, 10);
  });

  it("a failed mark yields NaN, is excluded from the total, and is listed", async () => {
    const r = await markToMarket([pos({ legId: "ok" }), pos({ legId: "bad" })], async (p) => {
      if (p.legId === "bad") throw new Error("no price");
      return 101;
    });
    expect(Number.isNaN(r.rows[1]!.mark)).toBe(true);
    expect(r.totalPnlUsd).toBeCloseTo(2 * 1 - 1, 10);
    expect(r.unmarked).toEqual([{ legId: "bad", error: "no price" }]);
  });
});
