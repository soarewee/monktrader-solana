import type { ExecutableLeg, Fill, Position, PreparedTx, Quote } from "../../domain/types.js";
import { HttpError, postJson } from "../../lib/http.js";
import { QuoteRejected, UnverifiedTokenError } from "../errors.js";
import { isSolanaTxSigner, type CloseResult, type RailAdapter, type Signer } from "../RailAdapter.js";
import type { JupiterClient } from "./client.js";
import { assertAssetClassMatchesTags, type TokenRegistry } from "./tokens.js";

const QUOTE_TTL_MS = 20_000;
const USDC_DECIMALS = 6;

interface OrderResponse {
  router?: string;
  requestId: string;
  inAmount: string;
  outAmount: string;
  priceImpact?: number;
  feeBps?: number;
  transaction?: string | null;
  errorCode?: number;
  errorMessage?: string;
}

interface ExecuteResponse {
  status: "Success" | "Failed";
  signature?: string;
  code?: number;
  error?: string;
  totalInputAmount?: string;
  totalOutputAmount?: string;
}

interface SwapVenueData {
  requestId: string;
  transaction: string | null;
  router?: string;
  errorCode?: number;
  errorMessage?: string;
  outDecimals: number;
}

export interface JupiterSwapOptions {
  client: JupiterClient;
  tokens: TokenRegistry;
  /** Taker wallet (Solana pubkey). /order needs it to build a transaction. */
  owner: string;
  /** Quote currency mint (USDC). */
  quoteMint: string;
  referral?: { account: string; feeBps: number };
  /** Solana RPC for positions (Helius). */
  rpcUrl?: string;
  /** e.g. "jupiterz,dflow,okx" in live mode so routes only use the policy-allowlisted Jupiter program. */
  excludeRouters?: string;
  /** Token balances (raw amounts) for an owner; defaults to Solana RPC getTokenAccountsByOwner (both token programs). */
  holdings?: (owner: string) => Promise<{ mint: string; raw: string }[]>;
  now?: () => number;
}

/** Jupiter Swap V2 (meta-aggregator). Long-only: buying the product with USDC. */
export class JupiterSwapAdapter implements RailAdapter {
  readonly rail = "jupiter-swap" as const;
  private readonly now: () => number;

  constructor(private readonly opts: JupiterSwapOptions) {
    this.now = opts.now ?? Date.now;
  }

  async quote(leg: ExecutableLeg): Promise<Quote> {
    if (leg.side !== "long") throw new QuoteRejected("jupiter-swap is long-only");
    const token = await this.opts.tokens.get(leg.productId);
    assertAssetClassMatchesTags(leg.assetClass, token.tags, token.symbol);
    const amount = Math.round(leg.notionalUsd * 10 ** USDC_DECIMALS);
    const r = await this.opts.client.get<OrderResponse>("/swap/v2/order", {
      inputMint: this.opts.quoteMint,
      outputMint: token.mint,
      amount,
      taker: this.opts.owner,
      referralAccount: this.opts.referral?.account,
      referralFee: this.opts.referral?.feeBps,
      excludeRouters: this.opts.excludeRouters,
    });
    const size = Number(r.outAmount) / 10 ** token.decimals;
    if (!(size > 0)) throw new QuoteRejected(`no route for ${token.symbol}: ${r.errorMessage ?? "zero output"}`);
    const quotedAt = this.now();
    const feeBps = r.feeBps ?? 0;
    const feeUsd = (leg.notionalUsd * feeBps) / 10_000;
    const venueData: SwapVenueData = {
      requestId: r.requestId,
      transaction: r.transaction ?? null,
      router: r.router,
      errorCode: r.errorCode,
      errorMessage: r.errorMessage,
      outDecimals: token.decimals,
    };
    return {
      legId: leg.id,
      rail: this.rail,
      productId: token.mint,
      side: "long",
      notionalUsd: leg.notionalUsd,
      // outAmount is net of fees. Quote convention: price excludes fees, fee reported separately,
      // so price·size + fee = notional and PnL does not double-count.
      expectedPrice: (leg.notionalUsd - feeUsd) / size,
      expectedSize: size,
      feeUsd,
      // priceImpact is in percentage points (-0.12 = -0.12%) and includes fees → strip the fee.
      slippageBps: Math.max(0, Math.abs(r.priceImpact ?? 0) * 100 - feeBps),
      sponsored: false,
      quotedAt,
      expiresAt: quotedAt + QUOTE_TTL_MS,
      venueData,
    };
  }

  async buildTx(leg: ExecutableLeg, quote: Quote): Promise<PreparedTx> {
    const v = quote.venueData as SwapVenueData;
    if (!v.transaction) {
      throw new QuoteRejected(`jupiter cannot build tx (${v.router ?? "?"} code ${v.errorCode ?? "?"}): ${v.errorMessage ?? "no transaction"}`);
    }
    return { legId: leg.id, rail: this.rail, signer: "solana", quote, payload: { transaction: v.transaction, requestId: v.requestId } };
  }

  async simulateFill(prepared: PreparedTx): Promise<Fill> {
    const q = prepared.quote;
    return {
      legId: prepared.legId,
      rail: this.rail,
      mode: "paper",
      status: "filled",
      filledSize: q.expectedSize,
      avgPrice: q.expectedPrice,
      feeUsd: q.feeUsd,
      ref: `paper-jup-${prepared.legId}-${q.quotedAt}`,
      at: this.now(),
    };
  }

  async submit(prepared: PreparedTx, signer: Signer): Promise<Fill> {
    if (!isSolanaTxSigner(signer)) throw new Error("jupiter submit requires a Solana signer");
    const p = prepared.payload as { transaction: string; requestId: string };
    const signedTransaction = await signer.signBase64(p.transaction);
    let r: ExecuteResponse;
    try {
      r = await this.opts.client.post<ExecuteResponse>("/swap/v2/execute", { signedTransaction, requestId: p.requestId });
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      const at = this.now();
      const empty = { legId: prepared.legId, rail: this.rail, mode: "live" as const, at, filledSize: 0, avgPrice: 0, feeUsd: 0, reason };
      // 4xx: Jupiter refused the payload → nothing was broadcast. Timeout/5xx: the signed tx may still land.
      if (e instanceof HttpError && e.status >= 400 && e.status < 500) return { ...empty, status: "rejected", ref: "" };
      const sig = e instanceof HttpError ? ((e.body as { signature?: string } | null)?.signature ?? "") : "";
      return { ...empty, status: "unknown", ref: sig };
    }
    const base = { legId: prepared.legId, rail: this.rail, mode: "live" as const, at: this.now(), ref: r.signature ?? "" };
    if (r.status !== "Success") {
      return { ...base, status: "rejected", filledSize: 0, avgPrice: 0, feeUsd: 0, reason: `code ${r.code}: ${r.error ?? "failed"}` };
    }
    const decimals = (prepared.quote.venueData as SwapVenueData).outDecimals;
    const filledSize = Number(r.totalOutputAmount ?? 0) / 10 ** decimals;
    const spent = Number(r.totalInputAmount ?? 0) / 10 ** USDC_DECIMALS;
    // Same convention as the quote: price excludes fees (totalInputAmount includes them).
    const feeUsd = (spent * ((prepared.quote.feeUsd / prepared.quote.notionalUsd) || 0));
    return { ...base, status: "filled", filledSize, avgPrice: filledSize > 0 ? (spent - feeUsd) / filledSize : 0, feeUsd };
  }

  async status(fill: Fill): Promise<Fill> {
    return fill; // /execute is synchronous: landed or failed.
  }

  async positions(owner: string): Promise<Position[]> {
    if (!this.opts.rpcUrl) throw new Error("rpcUrl required for jupiter-swap positions");
    const out: Position[] = [];
    for (const programId of ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]) {
      const res = await postJson<{ result: { value: { account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number } } } } } }[] } }>(
        this.opts.rpcUrl,
        { jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner", params: [owner, { programId }, { encoding: "jsonParsed" }] },
      );
      for (const acc of res.result?.value ?? []) {
        const { mint, tokenAmount } = acc.account.data.parsed.info;
        if (!tokenAmount.uiAmount || mint === this.opts.quoteMint) continue;
        try {
          await this.opts.tokens.get(mint);
        } catch {
          continue; // skip unverified/dust tokens
        }
        const mark = await this.markPrice({ productId: mint }).catch(() => NaN);
        out.push({ rail: this.rail, productId: mint, side: "long", size: tokenAmount.uiAmount, entryPrice: NaN, markPrice: mark, unrealizedPnlUsd: NaN });
      }
    }
    return out;
  }

  private async rpcHoldings(owner: string): Promise<{ mint: string; raw: string }[]> {
    if (!this.opts.rpcUrl) throw new Error("rpcUrl required for jupiter-swap holdings");
    const out: { mint: string; raw: string }[] = [];
    for (const programId of ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]) {
      const r = await postJson<{ result?: { value: { account: { data: { parsed: { info: { mint: string; tokenAmount: { amount: string } } } } } }[] } }>(
        this.opts.rpcUrl,
        { jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner", params: [owner, { programId }, { encoding: "jsonParsed" }] },
      );
      for (const a of r.result?.value ?? []) out.push({ mint: a.account.data.parsed.info.mint, raw: a.account.data.parsed.info.tokenAmount.amount });
    }
    return out;
  }

  /** Live exit: sell every verified non-quote token the owner holds back to USDC (Metis-only in live). */
  async closeAll(ctx: { owner: string; signer: Signer }, opts: { onlyMints?: string[] } = {}): Promise<CloseResult[]> {
    if (!isSolanaTxSigner(ctx.signer)) throw new Error("jupiter close requires a Solana signer");
    const held = await (this.opts.holdings ?? ((o) => this.rpcHoldings(o)))(ctx.owner);
    const out: CloseResult[] = [];
    for (const h of held) {
      if (h.mint === this.opts.quoteMint || !(BigInt(h.raw) > 0n)) continue;
      if (opts.onlyMints && !opts.onlyMints.includes(h.mint)) continue;
      try {
        await this.opts.tokens.get(h.mint); // unverified / spam tokens are left alone
      } catch (e) {
        if (e instanceof UnverifiedTokenError) continue;
        out.push({ rail: this.rail, productId: h.mint, status: "unknown", reason: `token lookup failed: ${e instanceof Error ? e.message : String(e)}` });
        continue;
      }
      try {
        const o = await this.opts.client.get<OrderResponse>("/swap/v2/order", {
          inputMint: h.mint, outputMint: this.opts.quoteMint, amount: h.raw, taker: ctx.owner, excludeRouters: this.opts.excludeRouters,
        });
        if (!o.transaction) {
          out.push({ rail: this.rail, productId: h.mint, status: "rejected", reason: o.errorMessage ?? "no transaction" });
          continue;
        }
        const r = await this.opts.client.post<ExecuteResponse>("/swap/v2/execute", { signedTransaction: await ctx.signer.signBase64(o.transaction), requestId: o.requestId });
        out.push(r.status === "Success"
          ? { rail: this.rail, productId: h.mint, status: "closed", ref: r.signature ?? "" }
          : r.status === "Failed"
            ? { rail: this.rail, productId: h.mint, status: "rejected", ref: r.signature ?? "", reason: `code ${r.code}: ${r.error ?? "failed"}` }
            : { rail: this.rail, productId: h.mint, status: "unknown", ref: r.signature ?? "", reason: `unexpected execute status ${String(r.status)}` });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        out.push({ rail: this.rail, productId: h.mint, status: e instanceof HttpError && e.status < 500 ? "rejected" : "unknown", reason });
      }
    }
    return out;
  }

  async markPrice(leg: Pick<ExecutableLeg, "productId">): Promise<number> {
    const r = await this.opts.client.get<Record<string, { usdPrice?: number }>>("/price/v3", { ids: leg.productId });
    const px = r?.[leg.productId]?.usdPrice;
    if (typeof px !== "number") throw new QuoteRejected(`no Jupiter price for ${leg.productId}`);
    return px;
  }
}
