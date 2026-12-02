import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Db } from "../../../db/db.js";

/** AES-256-GCM with a base64 32-byte key; output `iv.tag.ciphertext` (base64). */
export function encryptSecret(plain: string, keyB64: string): string {
  const key = Buffer.from(keyB64, "base64");
  if (key.length !== 32) throw new Error("encryption key must be 32 bytes (base64)");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString("base64")).join(".");
}

export function decryptSecret(enc: string, keyB64: string): string {
  const [iv, tag, ct] = enc.split(".").map((p) => Buffer.from(p, "base64"));
  if (!iv || !tag || !ct) throw new Error("malformed secret");
  const d = createDecipheriv("aes-256-gcm", Buffer.from(keyB64, "base64"), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}

export type PolymarketStage = "sign_session" | "sign_approvals" | "ready";

/** One user's Polymarket account: their Deposit Wallet and our trade-only session key (encrypted at rest). */
export interface PolymarketAccount {
  userId: string;
  owner: string;
  depositWallet: string;
  sessionAddress: string;
  sessionKeyEnc: string;
  validUntil: number | null;
  /** validUntil embedded in the session batch handed out for signing (set by state(), used by submitSignature). */
  pendingValidUntil?: number;
  stage: PolymarketStage;
}

export interface PolymarketAccounts {
  get(userId: string): Promise<PolymarketAccount | undefined>;
  put(a: PolymarketAccount): Promise<void>;
}

export class MemoryPolymarketAccounts implements PolymarketAccounts {
  private readonly m = new Map<string, PolymarketAccount>();
  async get(userId: string) {
    return this.m.get(userId);
  }
  async put(a: PolymarketAccount) {
    this.m.set(a.userId, { ...a });
  }
}

export class PgPolymarketAccounts implements PolymarketAccounts {
  constructor(private readonly db: Db) {}
  async get(userId: string) {
    const [r] = await this.db`SELECT * FROM polymarket_accounts WHERE user_id = ${userId}`;
    if (!r) return undefined;
    return {
      userId: r.user_id, owner: r.owner, depositWallet: r.deposit_wallet, sessionAddress: r.session_address,
      sessionKeyEnc: r.session_key_enc, validUntil: r.valid_until == null ? null : Number(r.valid_until),
      ...(r.pending_valid_until != null ? { pendingValidUntil: Number(r.pending_valid_until) } : {}), stage: r.stage,
    } as PolymarketAccount;
  }
  async put(a: PolymarketAccount) {
    await this.db`
      INSERT INTO polymarket_accounts (user_id, owner, deposit_wallet, session_address, session_key_enc, valid_until, pending_valid_until, stage, updated_at)
      VALUES (${a.userId}, ${a.owner}, ${a.depositWallet}, ${a.sessionAddress}, ${a.sessionKeyEnc}, ${a.validUntil}, ${a.pendingValidUntil ?? null}, ${a.stage}, now())
      ON CONFLICT (user_id) DO UPDATE SET owner = EXCLUDED.owner, deposit_wallet = EXCLUDED.deposit_wallet,
        session_address = EXCLUDED.session_address, session_key_enc = EXCLUDED.session_key_enc,
        valid_until = EXCLUDED.valid_until, pending_valid_until = EXCLUDED.pending_valid_until, stage = EXCLUDED.stage, updated_at = now()`;
  }
}
