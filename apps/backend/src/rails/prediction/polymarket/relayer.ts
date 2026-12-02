import { randomUUID } from "node:crypto";
import { builderHeaders, type BuilderCreds } from "./auth.js";
import { POLYMARKET } from "./constants.js";
import type { PolymarketRelayerApi } from "./onboarding.js";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Polymarket relayer over HTTP with Builder API key auth (docs: trading/wallets-auth, trading/session-keys). */
export class PolymarketRelayer implements PolymarketRelayerApi {
  constructor(
    private readonly creds: BuilderCreds,
    private readonly opts: { fetch?: Fetch; nowSec?: () => number; sleep?: (ms: number) => Promise<void>; pollMs?: number; timeoutMs?: number } = {},
  ) {}

  private get f(): Fetch {
    return this.opts.fetch ?? fetch;
  }
  private now() {
    return (this.opts.nowSec ?? (() => Date.now() / 1000))();
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown, extra: Record<string, string> = {}): Promise<T> {
    const json = body === undefined ? "" : JSON.stringify(body);
    const res = await this.f(`${POLYMARKET.relayer}${path}`, {
      method,
      headers: { ...builderHeaders(this.creds, method, path.split("?")[0]!, json, this.now()), ...(json ? { "content-type": "application/json" } : {}), ...extra },
      ...(json ? { body: json } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`polymarket relayer ${method} ${path} → ${res.status}: ${text.slice(0, 200)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }

  async deployWallet(owner: string) {
    const r = await this.call<{ transactionID?: string; transactionId?: string }>("POST", "/submit", { type: "WALLET-CREATE", from: owner, to: POLYMARKET.depositWalletFactory, metadata: "Deploy Deposit Wallet" });
    return { transactionId: (r.transactionID ?? r.transactionId)! };
  }

  async waitConfirmed(transactionId: string) {
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const deadline = Date.now() + (this.opts.timeoutMs ?? 120_000);
    for (;;) {
      const r = await this.call<{ state?: string; proxyAddress?: string; error_msg?: string }[] | { state?: string; proxyAddress?: string; error_msg?: string }>(
        "GET", `/transaction?id=${encodeURIComponent(transactionId)}`,
      );
      const tx = Array.isArray(r) ? r[0] : r;
      if (tx?.state === "STATE_CONFIRMED") return { proxyAddress: tx.proxyAddress };
      if (tx?.state === "STATE_FAILED" || tx?.state === "STATE_INVALID") throw new Error(`relayer tx ${transactionId} ${tx.state}: ${tx.error_msg ?? ""}`);
      if (Date.now() > deadline) throw new Error(`relayer tx ${transactionId} not confirmed in time`);
      await sleep(this.opts.pollMs ?? 2_000);
    }
  }

  async walletNonce(owner: string) {
    const r = await this.call<{ nonce: string }>("GET", `/v1/account/transactions/params?address=${owner}&type=WALLET`);
    return String(r.nonce);
  }

  async authorizeSession(body: Record<string, unknown>) {
    const r = await this.call<{ transactionId?: string; transactionID?: string }>("POST", "/v1/session-signers/authorizations", body, { "Idempotency-Key": randomUUID() });
    const id = (r.transactionId ?? r.transactionID)!;
    await this.waitConfirmed(id);
    return { transactionId: id };
  }

  async submitBatch(body: Record<string, unknown>) {
    const r = await this.call<{ transactionID?: string; transactionId?: string }>("POST", "/submit", body);
    const id = (r.transactionID ?? r.transactionId)!;
    await this.waitConfirmed(id);
    return { transactionId: id };
  }
}
