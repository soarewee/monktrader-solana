import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../../src/db/db.js";
import { PgTermsStore, TERMS_VERSION, hasAcceptedCurrent } from "../../src/onboarding/terms.js";
import { freshDb } from "./_db.js";

let db: Db;
beforeAll(async () => { db = await freshDb(); });
afterAll(async () => { await db.end(); });

describe("PgTermsStore", () => {
  it("keeps every accepted version and reports the latest", async () => {
    const s = new PgTermsStore(db);
    expect(await s.latest("alice")).toBeNull();
    await s.accept("alice", "2020-01-01", 1);
    expect(await hasAcceptedCurrent(s, "alice")).toBe(false);
    await s.accept("alice", TERMS_VERSION, 2);
    await s.accept("alice", TERMS_VERSION, 3); // accepting twice keeps the first time
    expect(await s.latest("alice")).toEqual({ version: TERMS_VERSION, acceptedAt: 2 });
    expect(await hasAcceptedCurrent(s, "alice")).toBe(true);
    expect((await db`SELECT count(*)::int AS n FROM terms_acceptances WHERE user_id = 'alice'`)[0]!.n).toBe(2);
  });
});
