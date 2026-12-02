import { randomUUID } from "node:crypto";
import type { Db } from "../db/db.js";

export interface InFlight {
  signature: string;
  minCredit: number;
  until: number;
}

/** Per-user rebalance lock + in-flight transfer record. Postgres in production, memory for dev/tests. */
export interface RebalanceState {
  /** Returns a holder token when acquired, null when another holder has it. */
  tryLock(userId: string): Promise<string | null>;
  /** Only frees the lock if `token` still holds it (a stale takeover must not be undone by the old holder). */
  unlock(userId: string, token: string): Promise<void>;
  stillHolds(userId: string, token: string): Promise<boolean>;
  getInFlight(userId: string): Promise<InFlight | undefined>;
  setInFlight(userId: string, f: InFlight): Promise<void>;
  clearInFlight(userId: string): Promise<void>;
}

export class MemoryRebalanceState implements RebalanceState {
  private readonly locks = new Map<string, string>();
  private readonly inflight = new Map<string, InFlight>();
  async tryLock(u: string) {
    if (this.locks.has(u)) return null;
    const token = randomUUID();
    this.locks.set(u, token);
    return token;
  }
  async unlock(u: string, token: string) {
    if (this.locks.get(u) === token) this.locks.delete(u);
  }
  async stillHolds(u: string, token: string) {
    return this.locks.get(u) === token;
  }
  async getInFlight(u: string) {
    return this.inflight.get(u);
  }
  async setInFlight(u: string, f: InFlight) {
    this.inflight.set(u, f);
  }
  async clearInFlight(u: string) {
    this.inflight.delete(u);
  }
}

/** Locks older than this are treated as abandoned (holder crashed mid-rebalance). */
const STALE = "10 minutes";

export class PgRebalanceState implements RebalanceState {
  constructor(private readonly db: Db) {}

  /** Atomic across instances: insert, or take over only a stale lock. A returned row = acquired. */
  async tryLock(userId: string): Promise<string | null> {
    const token = randomUUID();
    const rows = await this.db`
      INSERT INTO rebalance_locks (user_id, holder, locked_at) VALUES (${userId}, ${token}, now())
      ON CONFLICT (user_id) DO UPDATE SET holder = EXCLUDED.holder, locked_at = now()
        WHERE rebalance_locks.locked_at < now() - ${STALE}::interval
      RETURNING holder`;
    return rows.length === 1 ? token : null;
  }

  async unlock(userId: string, token: string): Promise<void> {
    await this.db`DELETE FROM rebalance_locks WHERE user_id = ${userId} AND holder = ${token}`;
  }

  async stillHolds(userId: string, token: string): Promise<boolean> {
    const rows = await this.db`SELECT 1 FROM rebalance_locks WHERE user_id = ${userId} AND holder = ${token}`;
    return rows.length === 1;
  }

  async getInFlight(userId: string): Promise<InFlight | undefined> {
    const r = (await this.db`SELECT signature, min_credit, until_ms FROM rebalance_inflight WHERE user_id = ${userId}`)[0];
    return r ? { signature: r.signature, minCredit: Number(r.min_credit), until: Number(r.until_ms) } : undefined;
  }

  async setInFlight(userId: string, f: InFlight): Promise<void> {
    await this.db`
      INSERT INTO rebalance_inflight (user_id, signature, min_credit, until_ms) VALUES (${userId}, ${f.signature}, ${f.minCredit}, ${f.until})
      ON CONFLICT (user_id) DO UPDATE SET signature = EXCLUDED.signature, min_credit = EXCLUDED.min_credit, until_ms = EXCLUDED.until_ms`;
  }

  async clearInFlight(userId: string): Promise<void> {
    await this.db`DELETE FROM rebalance_inflight WHERE user_id = ${userId}`;
  }
}
