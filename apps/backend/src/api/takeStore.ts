import type { Db } from "../db/db.js";

/**
 * A user's takes (chat, proposal, amount, draft or active), kept on the account so they are the same on every
 * device. The web app used to keep them only in the browser, so a take made on a phone was a bare list of positions
 * on a laptop (decision 2026-12-06). The backend does not read `data`; it is the web app's own record.
 *
 * Two devices can edit the same take. The newer `updatedAt` wins, whole take at a time. A deleted take stays as a
 * row with `deleted` so the other devices drop it too.
 */
export interface StoredTake {
  id: string;
  updatedAt: number;
  deleted: boolean;
  data: unknown;
}

export interface TakeStore {
  list(userId: string): Promise<StoredTake[]>;
  /** Writes each take unless the stored one is as new or newer. */
  put(userId: string, takes: StoredTake[]): Promise<void>;
}

export const MAX_TAKES_PER_PUT = 50;
export const MAX_TAKE_BYTES = 400_000;

/** What a client may send: a short id, a time, and a JSON object of bounded size. null when it is not that. */
export function parseStoredTake(raw: unknown): StoredTake | null {
  const t = raw as Partial<StoredTake> | null;
  if (!t || typeof t.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(t.id)) return null;
  if (typeof t.updatedAt !== "number" || !Number.isFinite(t.updatedAt) || t.updatedAt < 0) return null;
  const deleted = t.deleted === true;
  if (!deleted && (typeof t.data !== "object" || t.data === null || Array.isArray(t.data))) return null;
  if (JSON.stringify(t.data ?? null).length > MAX_TAKE_BYTES) return null;
  return { id: t.id, updatedAt: Math.floor(t.updatedAt), deleted, data: deleted ? null : t.data };
}

export class MemoryTakeStore implements TakeStore {
  private readonly rows = new Map<string, Map<string, StoredTake>>();
  async list(userId: string) {
    return [...(this.rows.get(userId)?.values() ?? [])];
  }
  async put(userId: string, takes: StoredTake[]) {
    const mine = this.rows.get(userId) ?? new Map<string, StoredTake>();
    for (const t of takes) if (!((mine.get(t.id)?.updatedAt ?? -1) >= t.updatedAt)) mine.set(t.id, t);
    this.rows.set(userId, mine);
  }
}

export class PgTakeStore implements TakeStore {
  constructor(private readonly db: Db) {}
  async list(userId: string) {
    const rows = await this.db`SELECT id, updated_at, deleted, data FROM user_takes WHERE user_id = ${userId}`;
    return rows.map((r) => ({
      id: r.id as string,
      updatedAt: Number(r.updated_at),
      deleted: r.deleted as boolean,
      data: typeof r.data === "string" ? JSON.parse(r.data) : r.data,
    }));
  }
  async put(userId: string, takes: StoredTake[]) {
    for (const t of takes) {
      await this.db`INSERT INTO user_takes (user_id, id, updated_at, deleted, data)
        VALUES (${userId}, ${t.id}, ${t.updatedAt}, ${t.deleted}, ${JSON.stringify(t.data ?? null)}::jsonb)
        ON CONFLICT (user_id, id) DO UPDATE SET updated_at = EXCLUDED.updated_at, deleted = EXCLUDED.deleted, data = EXCLUDED.data
        WHERE user_takes.updated_at < EXCLUDED.updated_at`;
    }
  }
}
