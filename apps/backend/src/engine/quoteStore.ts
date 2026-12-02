import { randomUUID } from "node:crypto";
import type { Basket, ExecutableLeg, Quote } from "../domain/types.js";

export interface Approved {
  userId: string;
  basket: Basket;
  legs: ExecutableLeg[];
  quotes: Map<string, Quote>;
  expiresAt: number;
}

export interface ApprovalStore {
  put(userId: string, basket: Basket, legs: ExecutableLeg[], quotes: Map<string, Quote>): Promise<{ approvalId: string; expiresAt: number }>;
  /** Single use; another user's id behaves exactly like an unknown id. */
  take(userId: string, approvalId: string): Promise<Approved | undefined>;
}

/**
 * "Approve basket once": the user approves a quoted basket; the server executes it at most once,
 * within the TTL, for that user only. In-memory (single instance) — move to Redis when scaling out.
 */
export class QuoteStore implements ApprovalStore {
  private readonly items = new Map<string, Approved>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(opts: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = opts.ttlMs ?? 60_000;
    this.now = opts.now ?? Date.now;
  }

  async put(userId: string, basket: Basket, legs: ExecutableLeg[], quotes: Map<string, Quote>): Promise<{ approvalId: string; expiresAt: number }> {
    this.sweep();
    const approvalId = randomUUID();
    const expiresAt = this.now() + this.ttlMs;
    this.items.set(approvalId, { userId, basket, legs, quotes, expiresAt });
    return { approvalId, expiresAt };
  }

  /** Single use: removes the approval. Another user's id behaves exactly like an unknown id. */
  async take(userId: string, approvalId: string): Promise<Approved | undefined> {
    const a = this.items.get(approvalId);
    if (!a || a.userId !== userId) return undefined;
    this.items.delete(approvalId);
    return a.expiresAt > this.now() ? a : undefined;
  }

  private sweep() {
    const t = this.now();
    for (const [k, v] of this.items) if (v.expiresAt <= t) this.items.delete(k);
  }
}
