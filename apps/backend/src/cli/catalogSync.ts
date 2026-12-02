/**
 * One catalog sync, outside the server: `npm run catalog:sync` (uses DATABASE_URL; without it, an in-memory dry run that
 * only prints the counts).
 */
import { existsSync } from "node:fs";
import { MemoryCatalogStore, PgCatalogStore } from "../catalog/store.js";
import { CatalogSyncer, defaultSources, pgCatalogLock } from "../catalog/sync.js";
import { loadEnv } from "../config/env.js";
import { connectDb, migrate } from "../db/db.js";

for (const f of [".env"]) if (existsSync(f)) process.loadEnvFile(f);
const env = loadEnv();
const db = env.DATABASE_URL ? connectDb(env.DATABASE_URL) : undefined;
if (db) await migrate(db);
const store = db ? new PgCatalogStore(db) : new MemoryCatalogStore();
const syncer = new CatalogSyncer({
  store,
  sources: () => defaultSources({ dexes: env.HL_ALLOWED_DEXES, jupiterApiKey: env.JUPITER_API_KEY, opinionApiKey: env.OPINION_API_KEY }),
  ...(db ? { lock: pgCatalogLock(db) } : {}),
  log: (m) => console.log(m),
});
const out = await syncer.run();
console.log(JSON.stringify(out, null, 2));
console.log(JSON.stringify(await store.counts(), null, 2));
await db?.end();
if (out.status === "done" && out.report.sources.some((s) => !s.ok)) process.exitCode = 1;
