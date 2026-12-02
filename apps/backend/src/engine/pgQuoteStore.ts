import { randomUUID } from "node:crypto";
import type { Db } from "../db/db.js";
import type { Basket, ExecutableLeg, Quote } from "../domain/types.js";
import type { ApprovalStore, Approved } from "./quoteStore.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Postgres approvals: consumption is one atomic DELETE … RETURNING, so exactly one instance can take an id. */
export class PgQuoteStore implements ApprovalStore {
  private readonly ttlMs: number;

  constructor(private readonly db: Db, opts: { ttlMs?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? 60_000;
  }

  async put(userId: string, basket: Basket, legs: ExecutableLeg[], quotes: Map<string, Quote>) {
    const approvalId = randomUUID();
    const expiresAt = Date.now() + this.ttlMs;
    const payload = { basket, legs, quotes: [...quotes.entries()] };
    await this.db`INSERT INTO approvals (id, user_id, payload, expires_at)
      VALUES (${approvalId}, ${userId}, ${this.db.json(payload as never)}, ${new Date(expiresAt)})`;
    // Opportunistic cleanup of expired approvals.
    await this.db`DELETE FROM approvals WHERE expires_at < now() - interval '1 hour'`;
    return { approvalId, expiresAt };
  }

  async take(userId: string, approvalId: string): Promise<Approved | undefined> {
    if (!UUID.test(approvalId)) return undefined;
    const rows = await this.db`DELETE FROM approvals
      WHERE id = ${approvalId} AND user_id = ${userId}
      RETURNING payload, expires_at`;
    const r = rows[0];
    if (!r || new Date(r.expires_at).getTime() <= Date.now()) return undefined;
    const p = r.payload as { basket: Basket; legs: ExecutableLeg[]; quotes: [string, Quote][] };
    return { userId, basket: p.basket, legs: p.legs, quotes: new Map(p.quotes), expiresAt: new Date(r.expires_at).getTime() };
  }
}
