import { randomUUID } from "node:crypto";
import { getBase64Encoder, getTransactionDecoder } from "@solana/kit";
import type { PreparedTx } from "../domain/types.js";
import type { SolanaTxSigner } from "../rails/RailAdapter.js";
import { assertPacificaMessageSafe } from "./messageGuard.js";
import { assertSolanaTxSafe } from "./solanaGuard.js";

/**
 * The user signs every live order in their own wallet, in the browser. The server holds no key that can sign for a
 * user: when a rail needs a signature, the request waits here until the browser fetches it, signs it and posts it back.
 *
 *   POST /v1/baskets/execute → { sessionId, status: "signing" }
 *   GET  /v1/signing/:id     → { status, requests: [{ id, kind, transaction | message }], result? }
 *   POST /v1/signing/:id     → { signatures: [{ id, signedTransaction | signature }], declined?: [id] }
 *
 * Every transaction and message still passes the same pre-sign checks the server key used to apply (fee payer is the
 * user, allowlisted programs only, no bare transfers, Pacifica market orders only), so a bad build from a venue API
 * is refused before the user is ever asked.
 */

export type SignKind = "transaction" | "message";

export interface SignRequest {
  id: string;
  kind: SignKind;
  /** base64 wire transaction (kind "transaction"). */
  transaction?: string;
  /** UTF-8 message text (kind "message", Pacifica orders). */
  message?: string;
}

interface Pending extends SignRequest {
  resolve: (signed: string) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export type SessionStatus = "running" | "done" | "failed";

export class SigningSession {
  readonly id = randomUUID();
  status: SessionStatus = "running";
  result: unknown;
  error?: string;
  finishedAt?: number;
  private readonly pending = new Map<string, Pending>();
  private readonly waiters: (() => void)[] = [];

  constructor(readonly userId: string, readonly owner: string, private readonly timeoutMs: number) {}

  /** Requests the browser has not answered yet, oldest first. */
  requests(): SignRequest[] {
    return [...this.pending.values()].map(({ id, kind, transaction, message }) => ({ id, kind, ...(transaction ? { transaction } : {}), ...(message ? { message } : {}) }));
  }

  /** Resolves when the session asks for its first signature or finishes, whichever comes first. */
  settledOrAsking(): Promise<void> {
    if (this.status !== "running" || this.pending.size) return Promise.resolve();
    return new Promise((r) => this.waiters.push(r));
  }

  ask(kind: SignKind, payload: string): Promise<string> {
    if (this.status !== "running") return Promise.reject(new Error("signing session is closed"));
    const id = randomUUID();
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("not signed in time; nothing was sent for this order"));
      }, this.timeoutMs);
      this.pending.set(id, { id, kind, ...(kind === "transaction" ? { transaction: payload } : { message: payload }), resolve, reject, timer });
      this.wake();
    });
  }

  /** False when the request is unknown (already answered, timed out) or the signed bytes are not what was asked. */
  answer(id: string, signed: string): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    if (p.kind === "transaction" && !sameMessage(p.transaction!, signed)) return false;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.resolve(signed);
    return true;
  }

  decline(id: string): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.reject(new Error("declined in the wallet; nothing was sent for this order"));
    return true;
  }

  finish(result: unknown): void {
    this.status = "done";
    this.result = result;
    this.close();
  }

  fail(error: string): void {
    this.status = "failed";
    this.error = error;
    this.close();
  }

  private close(): void {
    this.finishedAt = Date.now();
    for (const id of [...this.pending.keys()]) this.decline(id);
    this.wake();
  }

  private wake(): void {
    for (const w of this.waiters.splice(0)) w();
  }
}

/** The browser may only add signatures: the signed transaction must carry exactly the message we asked it to sign. */
function sameMessage(unsigned: string, signed: string): boolean {
  try {
    const decode = (b64: string) => getTransactionDecoder().decode(getBase64Encoder().encode(b64)).messageBytes;
    const a = decode(unsigned);
    const b = decode(signed);
    return a.length === b.length && a.every((x, i) => x === b[i]);
  } catch {
    return false;
  }
}

/** Sessions live in this process (the API runs as one instance) and are dropped a few minutes after they finish. */
export class SigningSessions {
  private readonly byId = new Map<string, SigningSession>();

  constructor(private readonly opts: { timeoutMs?: number; keepMs?: number } = {}) {}

  create(userId: string, owner: string): SigningSession {
    this.sweep();
    const s = new SigningSession(userId, owner, this.opts.timeoutMs ?? 120_000);
    this.byId.set(s.id, s);
    return s;
  }

  /** Only the user who started a session can see or answer it. */
  get(id: string, userId: string): SigningSession | undefined {
    const s = this.byId.get(id);
    return s && s.userId === userId ? s : undefined;
  }

  private sweep(): void {
    const keep = this.opts.keepMs ?? 10 * 60_000;
    for (const [id, s] of this.byId) if (s.finishedAt && Date.now() - s.finishedAt > keep) this.byId.delete(id);
  }
}

/** A Solana signer whose every signature comes from the user's browser through a SigningSession. */
export class BrowserSolanaSigner implements SolanaTxSigner {
  readonly kind = "solana" as const;
  readonly address: string;

  constructor(private readonly session: SigningSession, private readonly allowedPrograms: readonly string[]) {
    this.address = session.owner;
  }

  async signBase64(txBase64: string): Promise<string> {
    assertSolanaTxSafe(txBase64, { owner: this.address, allowedPrograms: this.allowedPrograms });
    return this.session.ask("transaction", txBase64);
  }

  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    const text = new TextDecoder().decode(message);
    assertPacificaMessageSafe(text);
    return new Uint8Array(Buffer.from(await this.session.ask("message", text), "base64"));
  }

  async sign(prepared: PreparedTx): Promise<unknown> {
    const p = prepared.payload as { transaction?: string };
    if (!p?.transaction) throw new Error("payload has no transaction");
    return this.signBase64(p.transaction);
  }
}
