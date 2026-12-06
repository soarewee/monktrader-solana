import { AccountRole, type Address, type Instruction } from "@solana/kit";
import type { CatalogAssetClass, CatalogProduct } from "../../catalog/normalize.js";
import type { ExecutableLeg, Position } from "../../domain/types.js";
import { getJson, postJson } from "../../lib/http.js";
import { sendAndConfirm, waitForConfirmation, type SendOutcome } from "../../lib/solanaSend.js";
import { compileUnsigned, latestBlockhash, type LatestBlockhash } from "../../lib/solanaTx.js";
import { QuoteRejected } from "../errors.js";
import { isSolanaTxSigner, type CloseResult } from "../RailAdapter.js";
import type { Venue, VenueExecCtx, VenueQuote } from "../router/venue.js";
import { canonicalPerp, perpEntityKey, venueSymbol } from "./symbols.js";

export const PHOENIX_API = "https://perp-api.phoenix.trade";
/** Phoenix (Eternal) perps program and Ember (wallet USDC ↔ Phoenix USDC), as in the Rise SDK and seen in built txs. */
export const PHOENIX_PROGRAM = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
export const EMBER_PROGRAM = "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy";
/** Limit on a market order, past the quoted average price. */
const LIMIT_BPS = 50;
/** Margin buffer on top of notional + fee at 1x. */
const MARGIN_BUFFER = 0.02;
/** Positions a new trader account can hold (32–128); rent grows with it and a basket needs few. */
const MAX_POSITIONS = 32;
/**
 * USDC withdrawal fee counted against a Phoenix route when the order needs a fresh deposit. Docs listed $0.50
 * (2026-11-12), but two live withdrawals on 2026-12-03 arrived in full ($9.534486 and $11.097946), so it is 0.
 */
export const PHOENIX_WITHDRAW_FEE_USD = 0;
const MARKETS_TTL_MS = 5 * 60_000;
const QUOTE_TTL_MS = 15_000;

export interface PhoenixMarket {
  symbol: string;
  marketStatus: string;
  metadata?: { name?: string | null; assetClass?: string | null } | null;
  tickSize: number;
  baseLotsDecimals: number;
  takerFee: number;
  makerFee: number;
  isolatedOnly?: boolean;
  statsSnapshot?: { openInterestBaseLots?: string } | null;
}
interface PhoenixBook {
  symbol: string;
  bids: [number, number][];
  asks: [number, number][];
  mid?: number;
}

const ASSET_CLASS: Record<string, CatalogAssetClass> = { crypto: "crypto", equities: "equity", commodities: "commodity" };
/** Phoenix leaves FX markets without an asset class. */
const classOf = (m: PhoenixMarket): CatalogAssetClass => (m.metadata?.assetClass ? (ASSET_CLASS[m.metadata.assetClass] ?? "crypto") : "fx");

/** Phoenix perps for the catalog: one row per active market, keyed by the canonical product. */
export function phoenixProducts(markets: PhoenixMarket[]): CatalogProduct[] {
  return markets
    .filter((m) => m.marketStatus === "active")
    .map((m) => {
      const productId = canonicalPerp(m.symbol);
      return {
        rail: "perp" as const, productId, venue: "phoenix" as const, symbol: m.symbol,
        name: `${m.metadata?.name ?? m.symbol} perp (Phoenix)`, assetClass: classOf(m), kind: "perp" as const, shortable: true,
        collateral: "USDC", entityKey: perpEntityKey(productId), liquidityUsd: 0, volume24hUsd: 0,
      };
    });
}

/** What a live Phoenix order needs from the chain and the Phoenix API; the default uses the Rise SDK. */
export interface PhoenixTxDeps {
  /** Register + delegated-onboarding instructions for an unregistered trader; null when already registered. */
  registerIxs(owner: string): Promise<Instruction[] | null>;
  /** Wallet USDC → Phoenix trader account (Ember convert + DepositFunds). */
  depositIxs(owner: string, amountRaw: bigint): Promise<Instruction[]>;
  /**
   * Phoenix trader account → wallet USDC (WithdrawFunds + Ember convert). It contains a top-level SPL Approve, so the
   * server signer can't sign it (our guard and the Privy policy both refuse); the user signs it in the browser.
   */
  withdrawIxs(owner: string, amountRaw: bigint): Promise<Instruction[]>;
  orderIx(p: { owner: string; symbol: string; side: "long" | "short"; baseUnits: string; limitUsd: number; reduceOnly: boolean; tickSize: number; baseLotsDecimals: number }): Promise<Instruction>;
  blockhash(): Promise<LatestBlockhash>;
  /** Phoenix co-signs the register tx as onboarder and sends it; returns the signature. */
  submitRegister(signedBase64: string, owner: string): Promise<string>;
  confirm(signature: string): Promise<"confirmed" | "failed" | "unknown">;
  send(signedBase64: string): Promise<SendOutcome>;
}

export interface PhoenixPerpOptions {
  owner: string;
  /** Live build: isolated-only markets (not supported live yet) are refused at quote time, so the router picks
   *  another venue or approval fails, instead of a leg failing after other legs were sent. */
  live?: boolean;
  /** Solana RPC (Helius) for blockhashes and landing transactions. */
  rpcUrl?: string;
  tx?: PhoenixTxDeps;
  get?: (url: string) => Promise<unknown>;
  /** Live mid for a venue symbol from the `allMids` stream (`phoenixMids.ts`); undefined when it has nothing fresh. */
  mid?: (symbol: string) => number | undefined;
  /** USDC already sitting at Phoenix for this wallet (free to margin a new order). Default: read the trader state. */
  idleCollateralUsd?: (owner: string) => Promise<number>;
  now?: () => number;
}

/**
 * Phoenix (Ellipsis Labs) perps. Orders are on-chain instructions the user's wallet signs; the order book is public,
 * so paper quotes walk it for the order's size. 1x: an order is margined with its full notional.
 */
export class PhoenixPerpVenue implements Venue {
  readonly id = "phoenix" as const;
  readonly rail = "perp" as const;
  readonly executable = true;
  private readonly now: () => number;
  private markets?: { at: number; list: Promise<PhoenixMarket[]> };
  /** Idle margin already counted on by legs built earlier on this instance (adapters are built per request). */
  private claimed = 0;

  constructor(private readonly opts: PhoenixPerpOptions) {
    this.now = opts.now ?? Date.now;
  }

  private get(path: string): Promise<unknown> {
    return (this.opts.get ?? ((u) => getJson(u)))(`${PHOENIX_API}${path}`);
  }

  private marketList(): Promise<PhoenixMarket[]> {
    if (this.markets && this.now() - this.markets.at < MARKETS_TTL_MS) return this.markets.list;
    const list = this.get("/v1/view/exchange/markets") as Promise<PhoenixMarket[]>;
    this.markets = { at: this.now(), list };
    list.catch(() => (this.markets = undefined));
    return list;
  }

  /** The active market behind a canonical product, or undefined. */
  async market(productId: string): Promise<PhoenixMarket | undefined> {
    const list = (await this.marketList()).filter((m) => m.marketStatus === "active");
    const sym = venueSymbol(productId, list.map((m) => m.symbol));
    return list.find((m) => m.symbol === sym);
  }

  async lists(productId: string): Promise<boolean> {
    return !!(await this.market(productId));
  }

  private async book(symbol: string): Promise<PhoenixBook> {
    return (await this.get(`/v1/view/orderbook/${encodeURIComponent(symbol)}`)) as PhoenixBook;
  }

  /** The wallet's default (cross) trader account, or undefined when it has none. */
  private async account(owner: string): Promise<PhoenixSubaccount | undefined> {
    const s = (await this.get(`/v1/trader/state/${owner}`)) as PhoenixTraderState;
    if (s.snapshot?.capabilities?.state === "uninitialized") return undefined;
    return s.snapshot?.subaccounts?.find((a) => a.subaccountIndex === 0);
  }

  /** USDC at Phoenix the order can use without a new deposit; any read failure counts as none (worst case). */
  private async idle(): Promise<number> {
    if (this.opts.idleCollateralUsd) return this.opts.idleCollateralUsd(this.opts.owner).catch(() => 0);
    try {
      const a = await this.account(this.opts.owner);
      return a ? Number(a.margin?.withdrawableQuoteCollateral?.ui ?? 0) : 0;
    } catch {
      return 0;
    }
  }

  async quote(leg: ExecutableLeg): Promise<VenueQuote> {
    const m = await this.market(leg.productId);
    if (!m) throw new QuoteRejected(`phoenix does not list ${leg.productId}`);
    if (this.opts.live && m.isolatedOnly) throw new QuoteRejected(`phoenix ${m.symbol} is isolated-margin only; live orders for it are not supported yet`);
    const [book, idle] = await Promise.all([this.book(m.symbol), this.idle()]);
    const levels = leg.side === "long" ? book.asks : book.bids;
    const lot = 10 ** -m.baseLotsDecimals;
    // Walk the book with the notional (USD), then floor to whole lots.
    let remaining = leg.notionalUsd;
    let raw = 0;
    for (const [px, qty] of levels) {
      if (remaining <= 1e-9) break;
      const take = Math.min(qty, remaining / px);
      raw += take;
      remaining -= take * px;
    }
    if (remaining > 1e-6) throw new QuoteRejected(`insufficient depth on phoenix ${m.symbol} for $${leg.notionalUsd}`);
    const size = Math.floor(raw / lot + 1e-9) * lot;
    if (!(size > 0)) throw new QuoteRejected(`$${leg.notionalUsd} is below one lot of ${m.symbol}`);
    let left = size;
    let cost = 0;
    for (const [px, qty] of levels) {
      if (left <= 1e-12) break;
      const take = Math.min(qty, left);
      cost += take * px;
      left -= take;
    }
    const price = cost / size;
    const feeUsd = price * size * m.takerFee;
    const best = levels[0]![0];
    const oneOffUsd = idle >= leg.notionalUsd ? 0 : PHOENIX_WITHDRAW_FEE_USD;
    const perUnitExtra = oneOffUsd / size;
    const score = leg.side === "long" ? price * (1 + m.takerFee) + perUnitExtra : -(price * (1 - m.takerFee) - perUnitExtra);
    const quotedAt = this.now();
    return {
      venue: this.id,
      score,
      productId: leg.productId,
      side: leg.side,
      notionalUsd: leg.notionalUsd,
      expectedPrice: price,
      expectedSize: size,
      feeUsd,
      slippageBps: (Math.abs(price - best) / best) * 10_000,
      quotedAt,
      expiresAt: quotedAt + QUOTE_TTL_MS,
      venueData: { symbol: m.symbol, oneOffUsd, isolatedOnly: !!m.isolatedOnly, baseLotsDecimals: m.baseLotsDecimals },
    };
  }

  private txDeps(): PhoenixTxDeps {
    if (!this.opts.tx) this.opts.tx = sdkTxDeps(this.opts.rpcUrl ?? "");
    return this.opts.tx;
  }

  async buildTx(leg: ExecutableLeg, q: VenueQuote): Promise<PhoenixPayload> {
    const d = q.venueData as { symbol: string; isolatedOnly: boolean; baseLotsDecimals: number };
    if (d.isolatedOnly) throw new QuoteRejected(`phoenix ${d.symbol} is isolated-margin only; live orders for it are not supported yet`);
    const m = await this.market(leg.productId);
    if (!m) throw new QuoteRejected(`phoenix does not list ${leg.productId}`);
    const tx = this.txDeps();
    const [register, idle, latest] = await Promise.all([tx.registerIxs(this.opts.owner), this.idle(), tx.blockhash()]);
    const margin = (q.expectedPrice * q.expectedSize + q.feeUsd) * (1 + MARGIN_BUFFER);
    // Margin earlier legs of this execution already counted on is not free for this one.
    const free = register ? 0 : Math.max(0, idle - this.claimed);
    const depositUsd = Math.max(0, margin - free);
    this.claimed += Math.min(margin, free);
    const deposit = depositUsd > 0 ? await tx.depositIxs(this.opts.owner, BigInt(Math.ceil(depositUsd * 1e6))) : [];
    const order = await tx.orderIx({
      owner: this.opts.owner, symbol: m.symbol, side: leg.side, reduceOnly: false,
      baseUnits: q.expectedSize.toFixed(Math.max(0, m.baseLotsDecimals)),
      limitUsd: q.expectedPrice * (leg.side === "long" ? 1 + LIMIT_BPS / 10_000 : 1 - LIMIT_BPS / 10_000),
      tickSize: m.tickSize, baseLotsDecimals: m.baseLotsDecimals,
    });
    return {
      ...(register ? { register: compileUnsigned(this.opts.owner, latest, register) } : {}),
      // Deposit and order in one transaction: if the order fails, the deposit doesn't happen either.
      trade: compileUnsigned(this.opts.owner, latest, [...deposit, order]),
    };
  }

  /**
   * An unsigned transaction that moves all withdrawable USDC from Phoenix back to the owner's wallet, with the owner
   * as fee payer, for the owner to sign. Null when there is nothing to withdraw. Verified live on 2026-12-03:
   * 9.534486 USDC withdrawn, 9.534486 USDC received (no withdraw fee charged).
   */
  async buildWithdraw(): Promise<{ transaction: string; amountUsd: number } | null> {
    const a = await this.account(this.opts.owner);
    const raw = BigInt(Math.floor(Number(a?.margin?.withdrawableQuoteCollateral?.ui ?? 0) * 1e6 + 1e-6));
    if (raw <= 0n) return null;
    const tx = this.txDeps();
    const [ixs, latest] = await Promise.all([tx.withdrawIxs(this.opts.owner, raw), tx.blockhash()]);
    return { transaction: compileUnsigned(this.opts.owner, latest, ixs), amountUsd: Number(raw) / 1e6 };
  }

  async submit(payload: unknown, q: VenueQuote, ctx: VenueExecCtx) {
    if (!isSolanaTxSigner(ctx.signer)) throw new Error("phoenix submit requires a Solana signer");
    const p = payload as PhoenixPayload;
    const tx = this.txDeps();
    const empty = { filledSize: 0, avgPrice: 0, feeUsd: 0 };
    if (p.register) {
      let sig: string;
      try {
        sig = await tx.submitRegister(await ctx.signer.signBase64(p.register), this.opts.owner);
      } catch (e) {
        return { ...empty, status: "rejected" as const, ref: "", reason: `phoenix registration refused: ${e instanceof Error ? e.message : String(e)}` };
      }
      const st = await tx.confirm(sig);
      if (st !== "confirmed") return { ...empty, status: (st === "failed" ? "rejected" : "unknown") as "rejected" | "unknown", ref: sig, reason: `phoenix registration ${st}` };
    }
    const out = await tx.send(await ctx.signer.signBase64(p.trade));
    if (out.status === "rejected") return { ...empty, status: "rejected" as const, ref: "", reason: out.error };
    if (out.status === "failed") return { ...empty, status: "rejected" as const, ref: out.signature, reason: out.error };
    if (out.status === "unknown") return { ...empty, status: "unknown" as const, ref: out.signature, reason: "sent but not confirmed in time" };
    // IOC with min fill = full size: a confirmed order filled completely.
    return { status: "filled" as const, filledSize: q.expectedSize, avgPrice: q.expectedPrice, feeUsd: q.feeUsd, ref: out.signature };
  }

  /** Open positions on the cross account, plus the idle USDC left at Phoenix (closing doesn't withdraw it). */
  async positions(owner: string): Promise<Position[]> {
    const a = await this.account(owner);
    if (!a) return [];
    const list = await this.marketList();
    const out: Position[] = [];
    for (const p of a.positions ?? []) {
      const lots = Number(p.basePositionLots);
      const m = list.find((x) => x.symbol === p.symbol);
      if (!lots || !m) continue;
      const size = Math.abs(lots) * 10 ** -m.baseLotsDecimals;
      const side = lots > 0 ? ("long" as const) : ("short" as const);
      const productId = canonicalPerp(p.symbol);
      const entryPrice = Number(p.entryPriceUsd);
      const markPrice = await this.markPrice({ productId }).catch(() => NaN);
      out.push({ rail: this.rail, productId, side, size, entryPrice, markPrice, unrealizedPnlUsd: (markPrice - entryPrice) * size * (side === "long" ? 1 : -1) });
    }
    const idle = Number(a.margin?.withdrawableQuoteCollateral?.ui ?? 0);
    if (idle > 0) out.push({ rail: this.rail, productId: "collateral", side: "long", size: idle, entryPrice: 1, markPrice: 1, unrealizedPnlUsd: 0 });
    return out;
  }

  /**
   * Live exit: a reduce-only market order against every open position. The USDC stays at Phoenix: withdrawing needs a
   * top-level token Approve that our signing policy refuses, so the user signs the withdrawal (`buildWithdraw`).
   */
  async closeAll(ctx: VenueExecCtx): Promise<CloseResult[]> {
    if (!isSolanaTxSigner(ctx.signer)) throw new Error("phoenix close requires a Solana signer");
    const a = await this.account(ctx.owner);
    if (!a) return [];
    const list = await this.marketList();
    const tx = this.txDeps();
    const out: CloseResult[] = [];
    for (const p of a.positions ?? []) {
      const lots = Number(p.basePositionLots);
      const m = list.find((x) => x.symbol === p.symbol);
      if (!lots || !m) continue;
      const productId = canonicalPerp(p.symbol);
      try {
        const mid = await this.markPrice({ productId });
        const closingSide = lots > 0 ? ("short" as const) : ("long" as const);
        const order = await tx.orderIx({
          owner: ctx.owner, symbol: m.symbol, side: closingSide, reduceOnly: true,
          baseUnits: (Math.abs(lots) * 10 ** -m.baseLotsDecimals).toFixed(Math.max(0, m.baseLotsDecimals)),
          limitUsd: mid * (closingSide === "long" ? 1 + LIMIT_BPS / 10_000 : 1 - LIMIT_BPS / 10_000),
          tickSize: m.tickSize, baseLotsDecimals: m.baseLotsDecimals,
        });
        const r = await tx.send(await ctx.signer.signBase64(compileUnsigned(ctx.owner, await tx.blockhash(), [order])));
        out.push(r.status === "confirmed"
          ? { rail: this.rail, productId, status: "closed", ref: r.signature }
          : r.status === "unknown"
            ? { rail: this.rail, productId, status: "unknown", ref: r.signature, reason: "sent but not confirmed in time" }
            : { rail: this.rail, productId, status: "rejected", ref: r.status === "failed" ? r.signature : "", reason: r.error });
      } catch (e) {
        out.push({ rail: this.rail, productId, status: "unknown", reason: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  }

  async markPrice(leg: Pick<ExecutableLeg, "productId">): Promise<number> {
    const m = await this.market(leg.productId);
    if (!m) throw new QuoteRejected(`phoenix does not list ${leg.productId}`);
    // Marks come from the stream when it is up; the order book is the fallback (and is rate limited per IP).
    const live = this.opts.mid?.(m.symbol);
    if (live !== undefined) return live;
    const b = await this.book(m.symbol);
    const mid = b.mid ?? (b.bids[0] && b.asks[0] ? (b.bids[0][0] + b.asks[0][0]) / 2 : NaN);
    if (!Number.isFinite(mid)) throw new QuoteRejected(`no phoenix mark for ${m.symbol}`);
    return mid;
  }
}

export interface PhoenixPayload {
  /** Unsigned register tx; Phoenix co-signs it as onboarder. Only for a wallet without a trader account. */
  register?: string;
  /** Unsigned deposit (if needed) + market order. */
  trade: string;
}

interface ApiIx {
  programId: string;
  data: number[];
  keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
}
const fromApiIx = (i: ApiIx): Instruction => ({
  programAddress: i.programId as Address,
  data: new Uint8Array(i.data),
  accounts: i.keys.map((k) => ({
    address: k.pubkey as Address,
    role: k.isSigner ? (k.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : k.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
  })),
});

/** Live dependencies built on the Rise SDK and Phoenix's no-referral onboarding API. */
export function sdkTxDeps(rpcUrl: string): PhoenixTxDeps {
  let client: Promise<{ ixs: { buildDepositIxs(p: unknown): Promise<{ instructions: Instruction[] }>; buildWithdrawIxs(p: unknown): Promise<{ instructions: Instruction[] }>; buildPlaceMarketOrder(p: unknown): Promise<Instruction> } }> | undefined;
  const sdk = () => import("@ellipsis-labs/rise");
  const getClient = () =>
    (client ??= sdk().then((r) => r.createPhoenixClient({ apiUrl: PHOENIX_API, rpcUrl, exchangeMetadata: { stream: false }, ws: false } as never) as never));
  return {
    async registerIxs(owner) {
      const r = await postJson<{ includeRegisterTrader?: boolean; instructions?: ApiIx[] }>(`${PHOENIX_API}/v1/exchange/build-register-ixs`, { traderAuthority: owner, txFeePayer: owner, maxPositions: MAX_POSITIONS });
      // A registered trader gets no register ix; nothing to do then.
      if (!r.includeRegisterTrader || !r.instructions?.length) return null;
      return r.instructions.map(fromApiIx);
    },
    async depositIxs(owner, amountRaw) {
      const c = await getClient();
      return (await c.ixs.buildDepositIxs({ authority: owner, traderPdaIndex: 0, traderSubaccountIndex: 0, amount: amountRaw })).instructions;
    },
    async withdrawIxs(owner, amountRaw) {
      const c = await getClient();
      return (await c.ixs.buildWithdrawIxs({ authority: owner, traderPdaIndex: 0, traderSubaccountIndex: 0, amount: amountRaw })).instructions;
    },
    async orderIx(p) {
      const { buildMarketOrderPacketFromMarketParams, OrderFlags, Side } = await sdk();
      const orderPacket = buildMarketOrderPacketFromMarketParams(
        { side: p.side === "long" ? Side.Bid : Side.Ask, baseUnits: p.baseUnits, priceLimitUsd: p.limitUsd.toFixed(6), orderFlags: p.reduceOnly ? OrderFlags.ReduceOnly : OrderFlags.None } as never,
        { tickSize: p.tickSize, baseLotsDecimals: p.baseLotsDecimals },
      );
      return (await getClient()).ixs.buildPlaceMarketOrder({ authority: p.owner, symbol: p.symbol, orderPacket, traderPdaIndex: 0, traderSubaccountIndex: 0 });
    },
    blockhash: () => latestBlockhash(rpcUrl),
    async submitRegister(signedBase64, owner) {
      const r = await postJson<{ signature?: string }>(`${PHOENIX_API}/v1/exchange/send-register-ixs`, { transaction: signedBase64, traderAuthority: owner, txFeePayer: owner, maxPositions: MAX_POSITIONS });
      if (!r.signature) throw new Error("phoenix returned no signature");
      return r.signature;
    },
    async confirm(signature) {
      return (await waitForConfirmation(rpcUrl, signature)).status;
    },
    send: (signedBase64) => sendAndConfirm(rpcUrl, signedBase64),
  };
}

interface PhoenixSubaccount {
  subaccountIndex: number;
  collateral?: string;
  margin?: { withdrawableQuoteCollateral?: { ui?: string } };
  positions?: { symbol: string; basePositionLots: string; entryPriceUsd: string }[];
}
interface PhoenixTraderState {
  snapshot?: { capabilities?: { state?: string }; subaccounts?: PhoenixSubaccount[] };
}
