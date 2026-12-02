import { describe, expect, it } from "vitest";
import { assertLocalTestDb } from "./pg/_db.js";

describe("pg test helper guard", () => {
  it("refuses to wipe a non-local database", () => {
    expect(() => assertLocalTestDb("postgres://u:p@postgres.railway.internal:5432/railway")).toThrow(/local/);
    expect(() => assertLocalTestDb("postgres://postgres:test@localhost:55432/test")).not.toThrow();
    expect(() => assertLocalTestDb("postgres://postgres:test@127.0.0.1:55432/test")).not.toThrow();
  });
});
