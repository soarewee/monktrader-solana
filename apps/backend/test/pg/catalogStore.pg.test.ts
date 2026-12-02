import { afterAll } from "vitest";
import type { Db } from "../../src/db/db.js";
import { PgCatalogStore } from "../../src/catalog/store.js";
import { catalogStoreContract } from "../catalogStore.contract.js";
import { freshDb } from "./_db.js";

let db: Db | undefined;
catalogStoreContract("postgres", async () => {
  db ??= await freshDb();
  await db`TRUNCATE catalog_products, catalog_markets`;
  return new PgCatalogStore(db);
});
afterAll(async () => db?.end());

import { describe, expect, it } from "vitest";
import { pgCatalogLock } from "../../src/catalog/sync.js";

describe("pgCatalogLock", () => {
  it("lets one holder in at a time and frees on release", async () => {
    db ??= await freshDb();
    const lock = pgCatalogLock(db);
    const first = await lock();
    expect(first).toBeTypeOf("function");
    expect(await lock()).toBeNull();
    await first!();
    const again = await lock();
    expect(again).toBeTypeOf("function");
    await again!();
  });
});
