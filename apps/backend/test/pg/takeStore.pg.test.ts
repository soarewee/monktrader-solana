import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgTakeStore } from "../../src/api/takeStore.js";
import type { Db } from "../../src/db/db.js";
import { freshDb } from "./_db.js";

let db: Db;
beforeAll(async () => { db = await freshDb(); });
afterAll(async () => { await db.end(); });

describe("PgTakeStore", () => {
  it("keeps takes per user, lets the newer write win and remembers a delete", async () => {
    const s = new PgTakeStore(db);
    await s.put("alice", [{ id: "t1", updatedAt: 10, deleted: false, data: { title: "first", messages: [{ text: "hi" }] } }]);
    await s.put("alice", [{ id: "t1", updatedAt: 5, deleted: false, data: { title: "older" } }]);
    expect(await s.list("alice")).toEqual([{ id: "t1", updatedAt: 10, deleted: false, data: { title: "first", messages: [{ text: "hi" }] } }]);
    expect(await s.list("bob")).toEqual([]);
    await s.put("alice", [{ id: "t1", updatedAt: 11, deleted: true, data: null }]);
    expect(await s.list("alice")).toEqual([{ id: "t1", updatedAt: 11, deleted: true, data: null }]);
  });
});
