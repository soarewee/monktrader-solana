import { encodeFunctionData, maxUint256, parseAbi } from "viem";
import type { Db } from "../../../db/db.js";
import { limitlessHeaders, type LimitlessToken } from "./auth.js";

const API = "https://api.limitless.exchange";
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Limitless partner API (scoped HMAC token). EOA sub-accounts: the user's own wallet signs orders; we post them with
 * `onBehalfOf`. Creating sub-accounts needs the `account_creation` scope (partner application).
 */
export class LimitlessPartnerClient {
  constructor(private readonly token: LimitlessToken, private readonly opts: { fetch?: Fetch; now?: () => Date } = {}) {}

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown, extra: Record<string, string> = {}): Promise<T> {
    const json = body === undefined ? "" : JSON.stringify(body);
    const iso = (this.opts.now ?? (() => new Date()))().toISOString();
    const res = await (this.opts.fetch ?? fetch)(`${API}${path}`, {
      method,
      headers: { ...limitlessHeaders(this.token, method, path, json, iso), ...(json ? { "content-type": "application/json" } : {}), ...extra },
      ...(json ? { body: json } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`limitless ${method} ${path} → ${res.status}: ${text.slice(0, 200)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }

  async signingMessage(): Promise<string> {
    const res = await (this.opts.fetch ?? fetch)(`${API}/auth/signing-message`);
    if (!res.ok) throw new Error(`limitless signing-message → ${res.status}`);
    return res.text();
  }

  /** Registers the user's EOA as our sub-account; the user signed `message` with personal_sign in the app. */
  async createSubAccount(eoa: string, message: string, signature: string): Promise<{ profileId: number }> {
    const r = await this.call<{ profileId?: number; id?: number }>("POST", "/profiles/partner-accounts", { displayName: `monk-${eoa.slice(2, 10).toLowerCase()}` }, {
      "x-account": eoa,
      "x-signing-message": `0x${Buffer.from(message, "utf8").toString("hex")}`,
      "x-signature": signature,
    });
    const profileId = r.profileId ?? r.id;
    if (profileId == null) throw new Error("limitless did not return a profileId");
    return { profileId };
  }

  postOrder(body: Record<string, unknown>) {
    return this.call<{ order?: { id?: string }; execution?: Record<string, unknown> }>("POST", "/orders", body);
  }
}

/** One-time approvals the user sends from their own wallet on Base (USDC to exchange + fee module, positions to exchange). */
export function limitlessApprovalTxs(c: { usdc: string; ctf: string; exchange: string; feeModule?: string | null }) {
  const erc20 = parseAbi(["function approve(address spender, uint256 amount)"]);
  const erc1155 = parseAbi(["function setApprovalForAll(address operator, bool approved)"]);
  const tx = (to: string, data: string) => ({ chainId: 8453, to, value: "0", data });
  return [
    tx(c.usdc, encodeFunctionData({ abi: erc20, functionName: "approve", args: [c.exchange as `0x${string}`, maxUint256] })),
    ...(c.feeModule ? [tx(c.usdc, encodeFunctionData({ abi: erc20, functionName: "approve", args: [c.feeModule as `0x${string}`, maxUint256] }))] : []),
    tx(c.ctf, encodeFunctionData({ abi: erc1155, functionName: "setApprovalForAll", args: [c.exchange as `0x${string}`, true] })),
  ];
}

export interface LimitlessAccount {
  userId: string;
  eoa: string;
  profileId: number;
}
export interface LimitlessAccounts {
  get(userId: string): Promise<LimitlessAccount | undefined>;
  put(a: LimitlessAccount): Promise<void>;
}
export class MemoryLimitlessAccounts implements LimitlessAccounts {
  private readonly m = new Map<string, LimitlessAccount>();
  async get(u: string) {
    return this.m.get(u);
  }
  async put(a: LimitlessAccount) {
    this.m.set(a.userId, a);
  }
}
export class PgLimitlessAccounts implements LimitlessAccounts {
  constructor(private readonly db: Db) {}
  async get(userId: string) {
    const [r] = await this.db`SELECT * FROM limitless_accounts WHERE user_id = ${userId}`;
    return r ? { userId: r.user_id, eoa: r.eoa, profileId: Number(r.profile_id) } : undefined;
  }
  async put(a: LimitlessAccount) {
    await this.db`INSERT INTO limitless_accounts (user_id, eoa, profile_id) VALUES (${a.userId}, ${a.eoa}, ${a.profileId})
      ON CONFLICT (user_id) DO UPDATE SET eoa = EXCLUDED.eoa, profile_id = EXCLUDED.profile_id`;
  }
}
