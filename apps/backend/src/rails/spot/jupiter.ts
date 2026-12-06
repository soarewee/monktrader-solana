import type { ExecutableLeg, Position } from "../../domain/types.js";
import { HttpError, postJson } from "../../lib/http.js";
import { QuoteRejected, UnverifiedTokenError } from "../errors.js";
import { isSolanaTxSigner, type CloseResult } from "../RailAdapter.js";
import type { Venue, VenueExecCtx, VenueQuote } from "../router/venue.js";
import type { JupiterClient } from "../jupiter/client.js";
import { assertAssetClassMatchesTags, type TokenRegistry } from "../jupiter/tokens.js";
import { AccountRole, type Address, type Instruction } from "@solana/kit";
import { sendAndConfirm, type SendOutcome } from "../../lib/solanaSend.js";
import { compileUnsigned, hasTopLevelCloseAccount, latestBlockhash, type LatestBlockhash } from "../../lib/solanaTx.js";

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
  /** Set when Jupiter pays the gas itself (taker < 0.01 SOL); our guard only signs txs the user pays for. */
  signatureFeePayer?: string;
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
  signatureFeePayer?: string;
}

export interface JupiterSpotOptions {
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
  /** Landing our own /build transactions (default: Helius sendTransaction + confirm). */
  send?: (signedBase64: string) => Promise<SendOutcome>;
  blockhash?: () => Promise<LatestBlockhash>;
  /** Receipt tokens other venues own (earn shares such as jlUSDC): not spot positions, never sold by spot close-all. */
  excludeMints?: () => Promise<ReadonlySet<string>>;
  now?: () => number;
}

export interface SwapPayload {
  transaction: string;
  requestId: string;
  /** "build": our own tx from /build, landed through our RPC instead of /execute. */
  kind?: "order" | "build";
}

interface BuildIx {
  programId: string;
  data: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
}
const fromBuildIx = (i: BuildIx): Instruction => ({
  programAddress: i.programId as Address,
  data: new Uint8Array(Buffer.from(i.data, "base64")),
  accounts: i.accounts.map((k) => ({
    address: k.pubkey as Address,
    role: k.isSigner ? (k.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : k.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
  })),
});

/** Jupiter Swap V2 (meta-aggregator) as a spot venue. Long-only: buying the product with USDC. */
export class JupiterSpotVenue implements Venue {
  readonly id = "jupiter" as const;
  readonly rail = "spot" as const;
  readonly executable = true;
  private readonly now: () => number;

  constructor(private readonly opts: JupiterSpotOptions) {
    this.now = opts.now ?? Date.now;
  }

  /**
   * Product key on the spot rail is the token mint. Jupiter routes any token, so it always takes part; whether the
   * mint is a verified token of the leg's asset class is checked in `quote`, so the user sees that reason.
   */
  async lists(_mint: string): Promise<boolean> {
    return true;
  }

  async quote(leg: ExecutableLeg): Promise<VenueQuote> {
    if (leg.side !== "long") throw new QuoteRejected("spot is long-only");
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
      ...(r.signatureFeePayer ? { signatureFeePayer: r.signatureFeePayer } : {}),
    };
    return {
      venue: this.id,
      // USD per token received, fees included: the same measure every spot venue reports.
      score: leg.notionalUsd / size,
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
      quotedAt,
      expiresAt: quotedAt + QUOTE_TTL_MS,
      venueData,
    };
  }

  async buildTx(_leg: ExecutableLeg, q: VenueQuote): Promise<SwapPayload> {
    const v = q.venueData as SwapVenueData;
    if (v.signatureFeePayer && v.signatureFeePayer !== this.opts.owner) {
      throw new QuoteRejected("jupiter route needs gas sponsorship; fund the wallet with at least 0.01 SOL");
    }
    if (!v.transaction) {
      throw new QuoteRejected(`jupiter cannot build tx (${v.router ?? "?"} code ${v.errorCode ?? "?"}): ${v.errorMessage ?? "no transaction"}`);
    }
    if (hasTopLevelCloseAccount(v.transaction)) {
      return { kind: "build", requestId: v.requestId, transaction: await this.buildOwn(this.opts.quoteMint, q.productId, Math.round(q.notionalUsd * 10 ** USDC_DECIMALS), this.opts.owner) };
    }
    return { transaction: v.transaction, requestId: v.requestId };
  }

  /**
   * Some /order routes pass through wrapped SOL and close that temporary account at the top level, which our signing
   * policy refuses. /build with wrapAndUnwrapSol=false gives the same Metis route without that cleanup; we add our
   * compute budget and land it ourselves.
   */
  private async buildOwn(inputMint: string, outputMint: string, amountRaw: number | string, taker: string): Promise<string> {
    const r = await this.opts.client.get<{
      setupInstructions?: BuildIx[]; swapInstruction: BuildIx; otherInstructions?: BuildIx[];
      addressesByLookupTableAddress?: Record<string, string[]> | null;
    }>("/swap/v2/build", { inputMint, outputMint, amount: String(amountRaw), taker, wrapAndUnwrapSol: false, slippageBps: 50 });
    const ixs = [...(r.setupInstructions ?? []), r.swapInstruction, ...(r.otherInstructions ?? [])].map(fromBuildIx);
    const latest = await (this.opts.blockhash ?? (() => latestBlockhash(this.opts.rpcUrl ?? "")))();
    return compileUnsigned(taker, latest, ixs, {}, (r.addressesByLookupTableAddress ?? undefined) as never);
  }

  private land(signed: string): Promise<SendOutcome> {
    return this.opts.send ? this.opts.send(signed) : sendAndConfirm(this.opts.rpcUrl ?? "", signed);
  }

  async submit(payload: unknown, q: VenueQuote, ctx: VenueExecCtx) {
    const { signer } = ctx;
    if (!isSolanaTxSigner(signer)) throw new Error("jupiter submit requires a Solana signer");
    const p = payload as SwapPayload;
    const signedTransaction = await signer.signBase64(p.transaction);
    if (p.kind === "build") {
      const out = await this.land(signedTransaction);
      const empty = { filledSize: 0, avgPrice: 0, feeUsd: 0 };
      if (out.status === "confirmed") return { status: "filled" as const, filledSize: q.expectedSize, avgPrice: q.expectedPrice, feeUsd: q.feeUsd, ref: out.signature };
      if (out.status === "unknown") return { ...empty, status: "unknown" as const, ref: out.signature, reason: "sent but not confirmed in time" };
      return { ...empty, status: "rejected" as const, ref: out.status === "failed" ? out.signature : "", reason: out.error };
    }
    let r: ExecuteResponse;
    try {
      r = await this.opts.client.post<ExecuteResponse>("/swap/v2/execute", { signedTransaction, requestId: p.requestId });
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      const empty = { filledSize: 0, avgPrice: 0, feeUsd: 0, reason };
      // 4xx: Jupiter refused the payload → nothing was broadcast. Timeout/5xx: the signed tx may still land.
      if (e instanceof HttpError && e.status >= 400 && e.status < 500) return { ...empty, status: "rejected" as const, ref: "" };
      const sig = e instanceof HttpError ? ((e.body as { signature?: string } | null)?.signature ?? "") : "";
      return { ...empty, status: "unknown" as const, ref: sig };
    }
    const base = { ref: r.signature ?? "" };
    if (r.status !== "Success") {
      return { ...base, status: "rejected" as const, filledSize: 0, avgPrice: 0, feeUsd: 0, reason: `code ${r.code}: ${r.error ?? "failed"}` };
    }
    const decimals = (q.venueData as SwapVenueData).outDecimals;
    const filledSize = Number(r.totalOutputAmount ?? 0) / 10 ** decimals;
    const spent = Number(r.totalInputAmount ?? 0) / 10 ** USDC_DECIMALS;
    // Same convention as the quote: price excludes fees (totalInputAmount includes them).
    const feeUsd = (spent * ((q.feeUsd / q.notionalUsd) || 0));
    return { ...base, status: "filled" as const, filledSize, avgPrice: filledSize > 0 ? (spent - feeUsd) / filledSize : 0, feeUsd };
  }

  async positions(owner: string): Promise<Position[]> {
    if (!this.opts.rpcUrl) throw new Error("rpcUrl required for jupiter spot positions");
    const excluded = await this.excluded();
    const out: Position[] = [];
    for (const programId of ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]) {
      const res = await postJson<{ result: { value: { account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number } } } } } }[] } }>(
        this.opts.rpcUrl,
        { jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner", params: [owner, { programId }, { encoding: "jsonParsed" }] },
      );
      for (const acc of res.result?.value ?? []) {
        const { mint, tokenAmount } = acc.account.data.parsed.info;
        if (!tokenAmount.uiAmount || mint === this.opts.quoteMint || excluded.has(mint)) continue;
        try {
          await this.opts.tokens.get(mint);
        } catch {
          continue; // skip unverified/dust tokens
        }
        out.push({ rail: this.rail, productId: mint, side: "long", size: tokenAmount.uiAmount, entryPrice: NaN, markPrice: NaN, unrealizedPnlUsd: NaN });
      }
    }
    // Asked for together, so the whole wallet is priced in one Jupiter call.
    await Promise.all(out.map(async (p) => (p.markPrice = await this.markPrice({ productId: p.productId }).catch(() => NaN))));
    return out;
  }

  private async rpcHoldings(owner: string): Promise<{ mint: string; raw: string }[]> {
    if (!this.opts.rpcUrl) throw new Error("rpcUrl required for jupiter spot holdings");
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
  async closeAll(ctx: VenueExecCtx, opts: { onlyMints?: string[] } = {}): Promise<CloseResult[]> {
    if (!isSolanaTxSigner(ctx.signer)) throw new Error("jupiter close requires a Solana signer");
    const held = await (this.opts.holdings ?? ((o) => this.rpcHoldings(o)))(ctx.owner);
    const excluded = await this.excluded();
    const out: CloseResult[] = [];
    for (const h of held) {
      if (h.mint === this.opts.quoteMint || !(BigInt(h.raw) > 0n) || excluded.has(h.mint)) continue;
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
        if (hasTopLevelCloseAccount(o.transaction)) {
          const s = await this.land(await ctx.signer.signBase64(await this.buildOwn(h.mint, this.opts.quoteMint, h.raw, ctx.owner)));
          out.push(s.status === "confirmed"
            ? { rail: this.rail, productId: h.mint, status: "closed", ref: s.signature }
            : s.status === "unknown"
              ? { rail: this.rail, productId: h.mint, status: "unknown", ref: s.signature, reason: "sent but not confirmed in time" }
              : { rail: this.rail, productId: h.mint, status: "rejected", ref: s.status === "failed" ? s.signature : "", reason: s.error });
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

  private async excluded(): Promise<ReadonlySet<string>> {
    return this.opts.excludeMints ? this.opts.excludeMints().catch(() => new Set<string>()) : new Set<string>();
  }

  async markPrice(leg: Pick<ExecutableLeg, "productId">): Promise<number> {
    const px = await batchedPrice(this.opts.client, leg.productId);
    if (typeof px !== "number") throw new QuoteRejected(`no Jupiter price for ${leg.productId}`);
    return px;
  }
}

type PriceClient = Pick<JupiterClient, "get">;
const PRICE_BATCH_WINDOW_MS = 25;
/** Jupiter's price endpoint takes up to 50 mints per call. */
const PRICE_BATCH_MAX = 50;
const pendingPrices = new Map<PriceClient, Map<string, { resolve: (px: number | undefined) => void; reject: (e: unknown) => void }[]>>();

/**
 * Prices asked for within a few milliseconds of each other go out as one `/price/v3` call. The free Jupiter tier
 * allows about one request a second, so marking a wallet's tokens one call each ran into 429 (measured 2026-12-06).
 */
function batchedPrice(client: PriceClient, mint: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    let batch = pendingPrices.get(client);
    if (!batch) {
      pendingPrices.set(client, (batch = new Map()));
      setTimeout(() => {
        const waiting = pendingPrices.get(client)!;
        pendingPrices.delete(client);
        const mints = [...waiting.keys()];
        for (let i = 0; i < mints.length; i += PRICE_BATCH_MAX) {
          const ids = mints.slice(i, i + PRICE_BATCH_MAX);
          client.get<Record<string, { usdPrice?: number }>>("/price/v3", { ids: ids.join(",") }).then(
            (r) => ids.forEach((id) => waiting.get(id)!.forEach((w) => w.resolve(r?.[id]?.usdPrice))),
            (e) => ids.forEach((id) => waiting.get(id)!.forEach((w) => w.reject(e))),
          );
        }
      }, PRICE_BATCH_WINDOW_MS);
    }
    batch.set(mint, [...(batch.get(mint) ?? []), { resolve, reject }]);
  });
}
