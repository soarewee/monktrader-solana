import type { Db } from "../db/db.js";

/**
 * Durable "onboarding deposit was sent" marker per user. Blocks a second $10 deposit while Hyperliquid
 * hasn't registered the account yet (role still "missing" for a while after Circle completes).
 * Expires after PENDING_MS so a transfer that never landed can't strand the user forever.
 */
export interface DepositStore {
  /** Atomically claims the right to send the onboarding deposit. False if already pending. */
  claim(userId: string): Promise<boolean>;
  setSignature(userId: string, signature: string): Promise<void>;
  pending(userId: string): Promise<boolean>;
  clear(userId: string): Promise<void>;
}

export const PENDING_MS = 30 * 60_000;

export class MemoryDepositStore implements DepositStore {
  private readonly m = new Map<string, { at: number; signature?: string }>();
  constructor(private readonly now: () => number = Date.now) {}
  async claim(u: string) {
    if (await this.pending(u)) return false;
    this.m.set(u, { at: this.now() });
    return true;
  }
  async setSignature(u: string, signature: string) {
    const e = this.m.get(u);
    if (e) e.signature = signature;
  }
  async pending(u: string) {
    const e = this.m.get(u);
    return !!e && this.now() - e.at < PENDING_MS;
  }
  async clear(u: string) {
    this.m.delete(u);
  }
}

export class PgDepositStore implements DepositStore {
  constructor(private readonly db: Db) {}
  async claim(userId: string): Promise<boolean> {
    const rows = await this.db`
      INSERT INTO onboarding_deposits (user_id, claimed_at) VALUES (${userId}, now())
      ON CONFLICT (user_id) DO UPDATE SET claimed_at = now(), signature = NULL
        WHERE onboarding_deposits.claimed_at < now() - ${`${PENDING_MS / 60_000} minutes`}::interval
      RETURNING user_id`;
    return rows.length === 1;
  }
  async setSignature(userId: string, signature: string): Promise<void> {
    await this.db`UPDATE onboarding_deposits SET signature = ${signature} WHERE user_id = ${userId}`;
  }
  async pending(userId: string): Promise<boolean> {
    const rows = await this.db`SELECT 1 FROM onboarding_deposits
      WHERE user_id = ${userId} AND claimed_at >= now() - ${`${PENDING_MS / 60_000} minutes`}::interval`;
    return rows.length === 1;
  }
  async clear(userId: string): Promise<void> {
    await this.db`DELETE FROM onboarding_deposits WHERE user_id = ${userId}`;
  }
}
