import { createHash } from "node:crypto";
import { ApiRequestError, ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import type { ExecutableLeg, Fill, Position, PreparedTx, Quote } from "../../domain/types.js";
import { postJson } from "../../lib/http.js";
import { QuoteRejected } from "../errors.js";
import { isEvmWalletSigner, type CloseResult, type RailAdapter, type Signer } from "../RailAdapter.js";
import { formatPx, formatSz, walkBook } from "./format.js";
import { hlInfoUrl, type HlMarkets, type HlNetwork } from "./markets.js";

const MIN_ORDER_USD = 10;
const DEFAULT_TAKER_FEE = 0.00045; // perps tier 0
const MAX_BUILDER_TENTHS_BP = 100; // 0.1% perp cap
const QUOTE_TTL_MS = 10_000;

/** Deterministic 128-bit client order id: same leg + quote → same cloid (idempotent reconciliation). */
export const cloidFor = (legId: string, quotedAt: number): `0x${string}` =>
  `0x${createHash("sha256").update(`${legId}:${quotedAt}`).digest("hex").slice(0, 32)}`;

export interface HyperliquidAdapterOptions {
  /** Pricing source. Paper mode: mainnet. Live mode: the HL_NETWORK markets (same object as liveMarkets). */
  paperMarkets: HlMarkets;
  /** Network orders are built for and submitted to (HL_NETWORK). */
  liveMarkets: HlMarkets;
  network: HlNetwork;
  maxSlippageBps?: number;
  takerFeeRate?: number;
  builder?: { address: `0x${string}`; feeTenthsBp: number };
  now?: () => number;
  /** HIP-3 dexes legs may trade on (main dex always allowed). Unset = all. Each dex runs its own oracle. */
  allowedDexes?: string[];
  /** Info endpoint POST (injectable for tests). */
  infoFetch?: (url: string, body: Record<string, unknown>) => Promise<unknown>;
}

interface HlVenueData {
  size: number;
  worstPx: number;
  mid: number;
}

export class HyperliquidAdapter implements RailAdapter {
  readonly rail = "hyperliquid" as const;
  private readonly maxSlippageBps: number;
  private readonly takerFeeRate: number;
  private readonly now: () => number;
  private readonly dexesSeen = new Set<string>([""]);

  constructor(private readonly opts: HyperliquidAdapterOptions) {
    this.maxSlippageBps = opts.maxSlippageBps ?? 50;
    this.takerFeeRate = opts.takerFeeRate ?? DEFAULT_TAKER_FEE;
    this.now = opts.now ?? Date.now;
    if (opts.builder && (opts.builder.feeTenthsBp < 0 || opts.builder.feeTenthsBp > MAX_BUILDER_TENTHS_BP)) {
      throw new Error(`builder fee ${opts.builder.feeTenthsBp} tenths-bp exceeds 0.1% perp cap`);
    }
  }

  async quote(leg: ExecutableLeg): Promise<Quote> {
    const dex = leg.productId.includes(":") ? leg.productId.split(":")[0]! : "";
    if (dex && this.opts.allowedDexes && !this.opts.allowedDexes.includes(dex)) {
      throw new QuoteRejected(`HL dex "${dex}" is not enabled (allowed: ${this.opts.allowedDexes.join(", ")})`);
    }
    const m = this.opts.paperMarkets;
    const [asset, book] = await Promise.all([m.resolve(leg.productId), m.l2Book(leg.productId)]);
    const bid = book.bids[0]?.px;
    const ask = book.asks[0]?.px;
    if (bid === undefined || ask === undefined) throw new QuoteRejected(`one-sided book for ${leg.productId}`);
    const mid = (bid + ask) / 2;

    let size = Number(formatSz(leg.notionalUsd / mid, asset.szDecimals));
    // Flooring to szDecimals can push a ≥$10 leg under HL's $10 minimum (BTC $10.20 → 0.00016 = $9.72).
    // If the requested notional clears the minimum, take one more lot (overshoots by < 1 lot).
    if (size > 0 && leg.notionalUsd >= MIN_ORDER_USD && size * mid < MIN_ORDER_USD) {
      const bumped = Number(formatSz(size + 10 ** -asset.szDecimals, asset.szDecimals));
      if (bumped * mid <= leg.notionalUsd * 1.1) size = bumped; // never overshoot the request by > 10%
    }
    if (size <= 0) throw new QuoteRejected(`size rounds to zero for $${leg.notionalUsd} of ${leg.productId}`);
    if (size * mid < MIN_ORDER_USD) {
      throw new QuoteRejected(`order $${(size * mid).toFixed(2)} below HL minimum $${MIN_ORDER_USD}`);
    }

    const levels = leg.side === "long" ? book.asks : book.bids;
    const w = walkBook(levels, size);
    if (w.filled + 1e-12 < size) {
      throw new QuoteRejected(`insufficient depth for ${size} ${leg.productId} (book has ${w.filled})`);
    }

    const builderRate = (this.opts.builder?.feeTenthsBp ?? 0) / 100_000;
    const quotedAt = this.now();
    const venueData: HlVenueData = { size, worstPx: w.worstPx, mid };
    return {
      legId: leg.id,
      rail: this.rail,
      productId: leg.productId,
      side: leg.side,
      notionalUsd: leg.notionalUsd,
      expectedPrice: w.avgPx,
      expectedSize: size,
      feeUsd: w.avgPx * size * (this.takerFeeRate + builderRate),
      slippageBps: (Math.abs(w.avgPx - mid) / mid) * 10_000,
      sponsored: false,
      quotedAt,
      expiresAt: quotedAt + QUOTE_TTL_MS,
      venueData,
    };
  }

  async buildTx(leg: ExecutableLeg, quote: Quote): Promise<PreparedTx> {
    const v = quote.venueData as HlVenueData;
    const asset = await this.opts.liveMarkets.resolve(leg.productId);
    this.dexesSeen.add(asset.dex);
    const isBuy = leg.side === "long";
    const buffer = this.maxSlippageBps / 10_000;
    const limit = v.worstPx * (isBuy ? 1 + buffer : 1 - buffer);
    const s = formatSz(v.size, asset.szDecimals);
    if (Number(s) <= 0) throw new QuoteRejected(`size rounds to zero on ${this.opts.network}`);
    const payload = {
      type: "order" as const,
      orders: [{ a: asset.assetId, b: isBuy, p: formatPx(limit, asset.szDecimals, "perp"), s, r: false, t: { limit: { tif: "Ioc" as const } }, c: (leg.decisionTag as `0x${string}` | undefined) ?? cloidFor(leg.id, quote.quotedAt) }],
      grouping: "na" as const,
      ...(this.opts.builder ? { builder: { b: this.opts.builder.address, f: this.opts.builder.feeTenthsBp } } : {}),
    };
    return { legId: leg.id, rail: this.rail, signer: "evm", quote, payload };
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
      ref: `paper-hl-${prepared.legId}-${q.quotedAt}`,
      at: this.now(),
    };
  }

  async submit(prepared: PreparedTx, signer: Signer): Promise<Fill> {
    if (!isEvmWalletSigner(signer)) throw new Error("HL submit requires an EVM signer with a wallet");
    const client = new ExchangeClient({
      transport: new HttpTransport({ isTestnet: this.opts.network === "testnet" }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- viem-compatible account (local or Privy)
      wallet: signer.wallet as any,
    });
    const { type: _type, ...params } = prepared.payload as { type: "order" } & Parameters<ExchangeClient["order"]>[0];
    const base = { legId: prepared.legId, rail: this.rail, mode: "live" as const, at: this.now() };
    try {
      const res = await client.order(params);
      const st = res.response.data.statuses[0] as Record<string, any> | undefined;
      if (st && "filled" in st) {
        const filledSize = Number(st.filled.totalSz);
        const avgPrice = Number(st.filled.avgPx);
        const status = filledSize + 1e-12 < prepared.quote.expectedSize ? "partial" : "filled";
        const feeRate = prepared.quote.feeUsd / (prepared.quote.expectedPrice * prepared.quote.expectedSize);
        return { ...base, status, filledSize, avgPrice, feeUsd: filledSize * avgPrice * feeRate, ref: String(st.filled.oid) };
      }
      if (st && "resting" in st) {
        return { ...base, status: "pending", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: String(st.resting.oid) };
      }
      return { ...base, status: "rejected", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: "", reason: JSON.stringify(st) };
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      // Venue explicitly refused → rejected. Anything else (timeout, socket reset) may have been
      // accepted: report "unknown" with the cloid so it can be reconciled, never retried blindly.
      if (e instanceof ApiRequestError) return { ...base, status: "rejected", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: "", reason };
      const cloid = (prepared.payload as { orders: { c?: string }[] }).orders[0]?.c ?? "";
      return { ...base, status: "unknown", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: cloid, reason };
    }
  }

  /** IOC orders are terminal on submit; nothing to poll. */
  async status(fill: Fill): Promise<Fill> {
    return fill;
  }

  async positions(owner: string): Promise<Position[]> {
    const url = hlInfoUrl(this.opts.network);
    const info = this.opts.infoFetch ?? ((u, body) => postJson(u, body));
    // Every dex, not only ones quoted by this instance: live adapters are built per request. All at once: HL answers
    // from Tokyo, so reading ~11 dexes one after another from Amsterdam took ~3 s.
    const dexes = [...new Set(["", ...this.dexesSeen, ...(await this.opts.liveMarkets.dexNames())])];
    const states = await Promise.all(
      dexes.map(
        (dex) =>
          info(url, dex ? { type: "clearinghouseState", user: owner, dex } : { type: "clearinghouseState", user: owner }) as Promise<{
            assetPositions?: { position: { coin: string; szi: string; entryPx: string; positionValue: string; unrealizedPnl: string } }[];
          }>,
      ),
    );
    const out: Position[] = [];
    for (const st of states) {
      for (const { position: p } of st.assetPositions ?? []) {
        const szi = Number(p.szi);
        if (szi === 0) continue;
        out.push({
          rail: this.rail,
          productId: p.coin,
          side: szi > 0 ? "long" : "short",
          size: Math.abs(szi),
          entryPrice: Number(p.entryPx),
          markPrice: Number(p.positionValue) / Math.abs(szi),
          unrealizedPnlUsd: Number(p.unrealizedPnl),
        });
      }
    }
    return out;
  }

  markPrice(leg: Pick<ExecutableLeg, "productId">): Promise<number> {
    return this.opts.paperMarkets.mid(leg.productId);
  }

  /**
   * Live exit: every open position on the main dex and every HIP-3 dex gets an opposite-side reduce-only IOC.
   * Skips the $10 minimum check (closing a small position must always be possible).
   */
  async closeAll(ctx: { owner: string; signer: Signer }): Promise<CloseResult[]> {
    const info = this.opts.infoFetch ?? ((url, body) => postJson(url, body));
    const url = hlInfoUrl(this.opts.network);
    const dexes = ["", ...(await this.opts.liveMarkets.dexNames())];
    const out: CloseResult[] = [];
    for (const dex of dexes) {
      let st: { assetPositions?: { position: { coin: string; szi: string } }[] };
      try {
        st = (await info(url, dex ? { type: "clearinghouseState", user: ctx.owner, dex } : { type: "clearinghouseState", user: ctx.owner })) as typeof st;
      } catch (e) {
        // Can't see this dex's positions: report it (never silently "closed") and keep closing the others.
        out.push({ rail: this.rail, productId: `${dex || "main"}:*`, status: "unknown", reason: `positions read failed: ${e instanceof Error ? e.message : String(e)}` });
        continue;
      }
      for (const { position: p } of st.assetPositions ?? []) {
        const szi = Number(p.szi);
        if (!szi) continue;
        try {
          const asset = await this.opts.liveMarkets.resolve(p.coin);
          const book = await this.opts.liveMarkets.l2Book(p.coin);
          const isBuy = szi < 0;
          const size = Math.abs(szi);
          const w = walkBook(isBuy ? book.asks : book.bids, size);
          const buffer = this.maxSlippageBps / 10_000;
          const limit = (w.worstPx || (isBuy ? book.asks[0]?.px : book.bids[0]?.px) || 0) * (isBuy ? 1 + buffer : 1 - buffer);
          const payload = {
            type: "order" as const,
            orders: [{ a: asset.assetId, b: isBuy, p: formatPx(limit, asset.szDecimals, "perp"), s: formatSz(size, asset.szDecimals), r: true, t: { limit: { tif: "Ioc" as const } }, c: cloidFor(`close:${p.coin}`, this.now()) }],
            grouping: "na" as const,
          };
          const quote = { legId: `close-${p.coin}`, rail: this.rail, productId: p.coin, side: isBuy ? "long" : "short", notionalUsd: size * w.avgPx, expectedPrice: w.avgPx, expectedSize: size, feeUsd: 0, slippageBps: 0, sponsored: false, quotedAt: this.now(), expiresAt: this.now() } as Quote;
          const f = await this.submit({ legId: quote.legId, rail: this.rail, signer: "evm", quote, payload }, ctx.signer);
          const status = f.status === "filled" ? "closed" : f.status === "partial" ? "partial" : f.status === "unknown" ? "unknown" : "rejected";
          out.push({ rail: this.rail, productId: p.coin, status, ref: f.ref, ...(f.reason ? { reason: f.reason } : {}) });
        } catch (e) {
          out.push({ rail: this.rail, productId: p.coin, status: "rejected", reason: e instanceof Error ? e.message : String(e) });
        }
      }
    }
    return out;
  }
}
