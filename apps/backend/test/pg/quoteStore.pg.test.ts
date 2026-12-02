import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../../src/db/db.js";
import { PgQuoteStore } from "../../src/engine/pgQuoteStore.js";
import type { ExecutableLeg, Quote } from "../../src/domain/types.js";
import { freshDb } from "./_db.js";

let db: Db;
beforeAll(async () => { db = await freshDb(); });
afterAll(async () => { await db.end(); });

const leg = { id: "l", entity: "BTC", productId: "BTC", rail: "jupiter-swap", assetClass: "crypto", side: "long", weight: 1, sources: [], notionalUsd: 50 } as ExecutableLeg;
const quote = { legId: "l", rail: "jupiter-swap", productId: "BTC", side: "long", notionalUsd: 50, expectedPrice: 60744.5, expectedSize: 0.00082, feeUsd: 0.02, slippageBps: 0.4, sponsored: false, quotedAt: 1, expiresAt: 2, venueData: { size: 0.00082, worstPx: 60750, mid: 60744 } } as Quote;
const basket = { id: "b1", notionalUsd: 50, legs: [] } as any;

describe("PgQuoteStore", () => {
  it("round-trips legs and quotes (Map) for the owner", async () => {
    const s = new PgQuoteStore(db, { ttlMs: 60_000 });
    const { approvalId, expiresAt } = await s.put("alice", basket, [leg], new Map([["l", quote]]));
    expect(expiresAt).toBeGreaterThan(Date.now());
    const a = await s.take("alice", approvalId);
    expect(a!.legs).toEqual([leg]);
    expect(a!.quotes.get("l")).toEqual(quote);
    expect(a!.basket.id).toBe("b1");
  });

  it("other user → undefined (and doesn't consume); single use; expired → undefined", async () => {
    const s = new PgQuoteStore(db, { ttlMs: 60_000 });
    const { approvalId } = await s.put("alice", basket, [leg], new Map());
    expect(await s.take("bob", approvalId)).toBeUndefined();
    expect(await s.take("alice", approvalId)).toBeDefined();
    expect(await s.take("alice", approvalId)).toBeUndefined();
    const short = new PgQuoteStore(db, { ttlMs: -1000 });
    const { approvalId: old } = await short.put("alice", basket, [], new Map());
    expect(await s.take("alice", old)).toBeUndefined();
    expect(await s.take("alice", "not-a-uuid")).toBeUndefined();
  });

  it("10 concurrent takes of one approval → exactly one wins (multi-instance safety)", async () => {
    const s = new PgQuoteStore(db, { ttlMs: 60_000 });
    const { approvalId } = await s.put("alice", basket, [leg], new Map([["l", quote]]));
    const others = Array.from({ length: 10 }, () => new PgQuoteStore(db, { ttlMs: 60_000 }));
    const got = await Promise.all(others.map((o) => o.take("alice", approvalId)));
    expect(got.filter(Boolean)).toHaveLength(1);
  });
});
