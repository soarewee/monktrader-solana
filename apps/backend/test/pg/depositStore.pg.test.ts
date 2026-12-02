import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../../src/db/db.js";
import { PgDepositStore } from "../../src/onboarding/depositStore.js";
import { freshDb } from "./_db.js";

let db: Db;
beforeAll(async () => { db = await freshDb(); });
afterAll(async () => { await db.end(); });

describe("PgDepositStore", () => {
  it("claim is atomic across instances: 10 concurrent claims → exactly one", async () => {
    const got = await Promise.all(Array.from({ length: 10 }, () => new PgDepositStore(db).claim("alice")));
    expect(got.filter(Boolean)).toHaveLength(1);
  });
  it("records the signature, reports pending, and clears", async () => {
    const s = new PgDepositStore(db);
    expect(await s.pending("bob")).toBe(false);
    expect(await s.claim("bob")).toBe(true);
    await s.setSignature("bob", "SIG");
    expect(await s.pending("bob")).toBe(true);
    await s.clear("bob");
    expect(await s.pending("bob")).toBe(false);
    expect(await s.claim("bob")).toBe(true);
  });
});
