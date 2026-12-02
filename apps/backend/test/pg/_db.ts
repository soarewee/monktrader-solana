import { connectDb, migrate, type Db } from "../../src/db/db.js";

/** freshDb() drops the public schema — never allow it against anything but a local test database. */
export function assertLocalTestDb(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) throw new Error(`PG_TEST_URL must point at a local test database, got ${host}`);
}

export async function freshDb(): Promise<Db> {
  const url = process.env.PG_TEST_URL;
  if (!url) throw new Error("PG_TEST_URL not set");
  assertLocalTestDb(url);
  const db = connectDb(url);
  await db`DROP SCHEMA public CASCADE`;
  await db`CREATE SCHEMA public`;
  await migrate(db);
  return db;
}
