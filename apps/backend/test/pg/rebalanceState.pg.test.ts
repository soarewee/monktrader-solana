import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../../src/db/db.js";
import { PgRebalanceState } from "../../src/funding/rebalanceState.js";
import { freshDb } from "./_db.js";

let db: Db;
beforeAll(async () => { db = await freshDb(); });
afterAll(async () => { await db.end(); });

describe("PgRebalanceState", () => {
  it("10 concurrent tryLock across instances → exactly one wins; unlock frees it", async () => {
    const states = Array.from({ length: 10 }, () => new PgRebalanceState(db));
    const got = await Promise.all(states.map((s) => s.tryLock("alice")));
    const winners = got.filter(Boolean) as string[];
    expect(winners).toHaveLength(1);
    expect(await states[0]!.tryLock("bob")).toBeTruthy(); // other users independent
    await states[0]!.unlock("alice", winners[0]!);
    expect(await states[1]!.tryLock("alice")).toBeTruthy();
  });

  it("a stale lock (crashed holder > 10 min) can be taken over", async () => {
    const s = new PgRebalanceState(db);
    const first = await s.tryLock("carol");
    expect(first).toBeTruthy();
    expect(await s.tryLock("carol")).toBeNull();
    await db`UPDATE rebalance_locks SET locked_at = now() - interval '11 minutes' WHERE user_id = 'carol'`;
    const second = await s.tryLock("carol");
    expect(second).toBeTruthy();
    // the old holder lost it: ownership check fails and its unlock must not free the new holder's lock
    expect(await s.stillHolds("carol", first!)).toBe(false);
    expect(await s.stillHolds("carol", second!)).toBe(true);
    await s.unlock("carol", first!);
    expect(await s.tryLock("carol")).toBeNull();
  });

  it("in-flight record set/get/clear round-trips", async () => {
    const s = new PgRebalanceState(db);
    expect(await s.getInFlight("dave")).toBeUndefined();
    await s.setInFlight("dave", { signature: "SIG", minCredit: 4.751823, until: 1_800_000_000_000 });
    expect(await new PgRebalanceState(db).getInFlight("dave")).toEqual({ signature: "SIG", minCredit: 4.751823, until: 1_800_000_000_000 });
    await s.setInFlight("dave", { signature: "SIG2", minCredit: 1, until: 1 });
    expect((await s.getInFlight("dave"))!.signature).toBe("SIG2");
    await s.clearInFlight("dave");
    expect(await s.getInFlight("dave")).toBeUndefined();
  });
});
