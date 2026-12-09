import { randomUUID, createHash } from "node:crypto";
import { AccountRole, getBase58Decoder, getProgramDerivedAddress, type Address, type Instruction } from "@solana/kit";
import type { CatalogAssetClass, CatalogProduct } from "../../catalog/normalize.js";
import type { ExecutableLeg, Position } from "../../domain/types.js";
import { getJson, postJson } from "../../lib/http.js";
import { sendAndConfirm, type SendOutcome } from "../../lib/solanaSend.js";
import { compileUnsigned, latestBlockhash, type LatestBlockhash } from "../../lib/solanaTx.js";
import { ATA_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM } from "../../signers/programs.js";
import { canonicalJson } from "../../signers/messageGuard.js";
import { QuoteRejected } from "../errors.js";
import { isSolanaTxSigner, type CloseResult } from "../RailAdapter.js";
import type { Venue, VenueExecCtx, VenueQuote } from "../router/venue.js";
import { associatedTokenAddress } from "../spot/raydium.js";
import { canonicalPerp, perpEntityKey, venueSymbol } from "./symbols.js";

export const PACIFICA_API = "https://api.pacifica.fi";
export const PACIFICA_PROGRAM = "PCFA5iYgmqK6MqPhWNKg7Yv7auX7VZ4Cx7T1eJyrAMH";
const CENTRAL_STATE = "9Gdmhq4Gv1LnNMp7aiS1HSVd7pNnXNMsbuXALCQRmGjY";
const PACIFICA_VAULT = "72R843XwZxqWhsJceARQQTTbYtWy6Zw9et2YV4FpRHTa";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const PACIFICA_WITHDRAW_FEE_USD = 1;
export const PACIFICA_MIN_DEPOSIT_USD = 10;
/** Pacifica's base (tier 1) taker fee. */
const TAKER_FEE = 0.0004;
const SLIPPAGE_PERCENT = "0.5";
const EXPIRY_MS = 30_000;
/** The user reads Privy's sign screen first, so a withdraw message lives longer than a server-signed order. */
const WITHDRAW_EXPIRY_MS = 60_000;
const MARGIN_BUFFER = 0.02;
const MARKETS_TTL_MS = 5 * 60_000;
const QUOTE_TTL_MS = 15_000;

export interface PacificaMarket {
  symbol: string;
  lot_size: string;
  tick_size: string;
  min_order_size: string;
  isolated_only?: boolean;
  instrument_type?: string;
}

/** Pacifica has no asset-class field; the non-crypto markets it lists, by canonical product. */
const NON_CRYPTO: Record<string, CatalogAssetClass> = {
  GOLD: "commodity", SILVER: "commodity", PLATINUM: "commodity", COPPER: "commodity", WTI: "commodity", NATGAS: "commodity",
  EURUSD: "fx", USDJPY: "fx",
  NVDA: "equity", TSLA: "equity", GOOGL: "equity", META: "equity", PLTR: "equity", HOOD: "equity", CRCL: "equity", MSTR: "equity",
  MU: "equity", SNDK: "equity", SAMSUNG: "equity", SKHY: "equity", ANT: "equity", SPCX: "equity", SP500: "equity", QQQ: "equity",
  URNM: "equity", CHIP: "equity", DRAM: "equity", BP: "equity",
};

const perps = (ms: PacificaMarket[]) => ms.filter((m) => (m.instrument_type ?? "perpetual") === "perpetual");

export function pacificaProducts(markets: PacificaMarket[]): CatalogProduct[] {
  return perps(markets).map((m) => {
    const productId = canonicalPerp(m.symbol);
    return {
      rail: "perp" as const, productId, venue: "pacifica" as const, symbol: m.symbol, name: `${m.symbol} perp (Pacifica)`,
      assetClass: NON_CRYPTO[productId] ?? "crypto", kind: "perp" as const, shortable: true, collateral: "USDC",
      entityKey: perpEntityKey(productId), liquidityUsd: 0, volume24hUsd: 0,
    };
  });
}

/** The exact bytes Pacifica verifies: {data, expiry_window, timestamp, type} with keys sorted, compact JSON. */
export function pacificaMessage(header: { type: string; timestamp: number; expiry_window: number }, data: unknown): string {
  return canonicalJson({ ...header, data });
}

const decimalsOf = (step: string) => (step.includes(".") ? step.split(".")[1]!.replace(/0+$/, "").length || 0 : 0);

export interface PacificaOrder {
  symbol: string;
  amount: string;
  side: "bid" | "ask";
  reduce_only: boolean;
}

export interface PacificaPerpOptions {
  owner: string;
  /** Live build: isolated-only markets (not supported live yet) are refused at quote time, so the router picks
   *  another venue or approval fails, instead of a leg failing after other legs were sent. */
  live?: boolean;
  rpcUrl?: string;
  get?: (path: string) => Promise<unknown>;
  post?: (path: string, body: unknown) => Promise<unknown>;
  send?: (signedBase64: string) => Promise<SendOutcome>;
  blockhash?: () => Promise<LatestBlockhash>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Pacifica perps. The order book and matching are off-chain: orders are canonical JSON messages the user's wallet
 * signs (only order types pass the message guard and the Privy policy). Margin is a USDC deposit into Pacifica's
 * program ($10 minimum). Like Phoenix, closing doesn't withdraw: withdrawal messages are refused for the server key.
 */
export class PacificaPerpVenue implements Venue {
  readonly id = "pacifica" as const;
  readonly rail = "perp" as const;
  readonly executable = true;
  private readonly now: () => number;
  private markets?: { at: number; list: Promise<PacificaMarket[]> };
  /** Idle margin already counted on by legs built earlier on this instance (adapters are built per request). */
  private claimed = 0;

  constructor(private readonly opts: PacificaPerpOptions) {
    this.now = opts.now ?? Date.now;
  }

  private get(path: string) {
    return (this.opts.get ?? ((p) => getJson(`${PACIFICA_API}${p}`)))(path);
  }
  private post(path: string, body: unknown) {
    return (this.opts.post ?? ((p, b) => postJson(`${PACIFICA_API}${p}`, b).catch((e: { body?: unknown }) => e.body ?? { success: false, error: String(e) })))(path, body);
  }

  private marketList(): Promise<PacificaMarket[]> {
    if (this.markets && this.now() - this.markets.at < MARKETS_TTL_MS) return this.markets.list;
    const list = this.get("/api/v1/info").then((r) => perps((r as { data: PacificaMarket[] }).data));
    this.markets = { at: this.now(), list };
    list.catch(() => (this.markets = undefined));
    return list;
  }
  private async market(productId: string): Promise<PacificaMarket | undefined> {
    const list = await this.marketList();
    const sym = venueSymbol(productId, list.map((m) => m.symbol));
    return list.find((m) => m.symbol === sym);
  }

  /**
   * The exact message for withdrawing all withdrawable USDC back to the owner's wallet, for the owner to sign in the
   * browser (the server signer refuses "withdraw"). Pacifica deducts its $1 fee from the amount and pays out in
   * batches. Null when there is no account or nothing would be left after the fee. Verified live on 2026-12-03.
   */
  async withdrawRequest(): Promise<{ message: string; amount: string; amountUsd: number; feeUsd: number; timestamp: number; expiryWindow: number } | null> {
    let shown: string | undefined;
    try {
      const r = (await this.get(`/api/v1/account?account=${this.opts.owner}`)) as { success?: boolean; data?: { available_to_withdraw?: string } };
      shown = r.success ? r.data?.available_to_withdraw : undefined;
    } catch {
      return null;
    }
    // Pacifica shows the withdrawable amount rounded to 6 dp, sometimes up (11.04586 shown, 11.0458598 held), and
    // refuses a request above what it holds; one micro-USDC less always fits.
    const micro = Math.floor(Number(shown ?? 0) * 1e6 + 1e-6) - 1;
    if (!(micro / 1e6 > PACIFICA_WITHDRAW_FEE_USD)) return null;
    const amount = (micro / 1e6).toFixed(6);
    const header = { type: "withdraw", timestamp: this.now(), expiry_window: WITHDRAW_EXPIRY_MS };
    return { message: pacificaMessage(header, { amount }), amount, amountUsd: Number(amount), feeUsd: PACIFICA_WITHDRAW_FEE_USD, timestamp: header.timestamp, expiryWindow: header.expiry_window };
  }

  /** Sends the owner's signed withdraw message; the fields must be the ones `withdrawRequest` produced. */
  async submitWithdraw(w: { amount: string; timestamp: number; expiryWindow: number; signature: string }): Promise<{ status: "submitted"; requestedUsd: number; feeUsd: number } | { status: "rejected"; error: string }> {
    const r = (await this.post("/api/v1/account/withdraw", {
      account: this.opts.owner, signature: w.signature, timestamp: w.timestamp, expiry_window: w.expiryWindow, amount: w.amount,
    })) as { success?: boolean; error?: string; data?: { requested_amount?: string; fee_amount?: string } };
    if (!r?.success) return { status: "rejected", error: r?.error ?? "pacifica refused the withdrawal" };
    return { status: "submitted", requestedUsd: Number(r.data?.requested_amount ?? w.amount), feeUsd: Number(r.data?.fee_amount ?? PACIFICA_WITHDRAW_FEE_USD) };
  }

  async lists(productId: string): Promise<boolean> {
    return !!(await this.market(productId));
  }

  /** USDC free at Pacifica; no account yet (404) or a failed read counts as none. */
  private async idle(owner = this.opts.owner): Promise<number> {
    try {
      const r = (await this.get(`/api/v1/account?account=${owner}`)) as { success?: boolean; data?: { available_to_spend?: string } };
      return r.success ? Number(r.data?.available_to_spend ?? 0) : 0;
    } catch {
      return 0;
    }
  }

  private async book(symbol: string): Promise<{ bids: [number, number][]; asks: [number, number][] }> {
    const r = (await this.get(`/api/v1/book?symbol=${encodeURIComponent(symbol)}&agg_level=1`)) as { data: { l: { p: string; a: string }[][] } };
    const side = (i: number) => (r.data.l[i] ?? []).map((x) => [Number(x.p), Number(x.a)] as [number, number]);
    return { bids: side(0), asks: side(1) };
  }

  async quote(leg: ExecutableLeg): Promise<VenueQuote> {
    const m = await this.market(leg.productId);
    if (!m) throw new QuoteRejected(`pacifica does not list ${leg.productId}`);
    if (leg.notionalUsd < Number(m.min_order_size)) throw new QuoteRejected(`pacifica minimum order is $${m.min_order_size}`);
    if (this.opts.live && m.isolated_only) throw new QuoteRejected(`pacifica ${m.symbol} is isolated-margin only; live orders for it are not supported yet`);
    const [book, idle] = await Promise.all([this.book(m.symbol), this.idle()]);
    const levels = leg.side === "long" ? book.asks : book.bids;
    const lot = Number(m.lot_size);
    let remaining = leg.notionalUsd;
    let raw = 0;
    for (const [px, qty] of levels) {
      if (remaining <= 1e-9) break;
      const take = Math.min(qty, remaining / px);
      raw += take;
      remaining -= take * px;
    }
    // The REST book shows 10 levels a side; an order deeper than that isn't quoted.
    if (remaining > 1e-6) throw new QuoteRejected(`insufficient visible depth on pacifica ${m.symbol} for $${leg.notionalUsd}`);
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
    // The minimum applies to the order Pacifica receives, after rounding down to whole lots.
    if (price * size < Number(m.min_order_size)) throw new QuoteRejected(`pacifica minimum order is $${m.min_order_size}; $${leg.notionalUsd} rounds to $${(price * size).toFixed(2)}`);
    const best = levels[0]![0];
    const oneOffUsd = idle >= leg.notionalUsd ? 0 : PACIFICA_WITHDRAW_FEE_USD;
    const extra = oneOffUsd / size;
    const quotedAt = this.now();
    return {
      venue: this.id,
      score: leg.side === "long" ? price * (1 + TAKER_FEE) + extra : -(price * (1 - TAKER_FEE) - extra),
      productId: leg.productId,
      side: leg.side,
      notionalUsd: leg.notionalUsd,
      expectedPrice: price,
      expectedSize: size,
      feeUsd: price * size * TAKER_FEE,
      slippageBps: (Math.abs(price - best) / best) * 10_000,
      quotedAt,
      expiresAt: quotedAt + QUOTE_TTL_MS,
      venueData: { symbol: m.symbol, oneOffUsd, lotDecimals: decimalsOf(m.lot_size), isolatedOnly: !!m.isolated_only },
    };
  }

  private async depositIx(amountUsd: number): Promise<Instruction> {
    const owner = this.opts.owner as Address;
    const [eventAuthority] = await getProgramDerivedAddress({ programAddress: PACIFICA_PROGRAM as Address, seeds: [new TextEncoder().encode("__event_authority")] });
    const data = new Uint8Array(16);
    data.set(createHash("sha256").update("global:deposit").digest().subarray(0, 8), 0);
    new DataView(data.buffer).setBigUint64(8, BigInt(Math.round(amountUsd * 1e6)), true);
    const ro = (a: string) => ({ address: a as Address, role: AccountRole.READONLY });
    const rw = (a: string) => ({ address: a as Address, role: AccountRole.WRITABLE });
    return {
      programAddress: PACIFICA_PROGRAM as Address,
      data,
      accounts: [
        { address: owner, role: AccountRole.WRITABLE_SIGNER },
        rw(await associatedTokenAddress(owner, USDC)),
        rw(CENTRAL_STATE), rw(PACIFICA_VAULT), ro(TOKEN_PROGRAM), ro(ATA_PROGRAM), ro(USDC), ro(SYSTEM_PROGRAM), ro(eventAuthority), ro(PACIFICA_PROGRAM),
      ],
    };
  }

  async buildTx(leg: ExecutableLeg, q: VenueQuote): Promise<{ deposit?: string; depositUsd?: number; order: PacificaOrder }> {
    const d = q.venueData as { symbol: string; lotDecimals: number; isolatedOnly: boolean };
    if (d.isolatedOnly) throw new QuoteRejected(`pacifica ${d.symbol} is isolated-margin only; live orders for it are not supported yet`);
    const margin = (q.expectedPrice * q.expectedSize + q.feeUsd) * (1 + MARGIN_BUFFER);
    // Margin earlier legs of this execution already counted on is not free for this one.
    const free = Math.max(0, (await this.idle()) - this.claimed);
    const short = margin - free;
    const depositUsd = short > 0 ? Math.ceil(Math.max(short, PACIFICA_MIN_DEPOSIT_USD) * 1e6) / 1e6 : 0;
    this.claimed += Math.min(margin, free);
    const order: PacificaOrder = { symbol: d.symbol, amount: q.expectedSize.toFixed(d.lotDecimals), side: leg.side === "long" ? "bid" : "ask", reduce_only: false };
    if (!depositUsd) return { order };
    const latest = await (this.opts.blockhash ?? (() => latestBlockhash(this.opts.rpcUrl ?? "")))();
    return { deposit: compileUnsigned(this.opts.owner, latest, [await this.depositIx(depositUsd)]), depositUsd, order };
  }

  private send(signed: string): Promise<SendOutcome> {
    return this.opts.send ? this.opts.send(signed) : sendAndConfirm(this.opts.rpcUrl ?? "", signed);
  }
  private sleep(ms: number) {
    return (this.opts.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t))))(ms);
  }

  /** Signs and posts a market order; returns the order id or Pacifica's refusal. */
  private async placeOrder(o: PacificaOrder, owner: string, signer: VenueExecCtx["signer"]): Promise<{ orderId?: string; error?: string }> {
    if (!isSolanaTxSigner(signer) || !signer.signMessage) throw new Error("pacifica orders need a signer that can sign messages");
    const payload = { ...o, slippage_percent: SLIPPAGE_PERCENT, client_order_id: randomUUID() };
    const header = { type: "create_market_order", timestamp: this.now(), expiry_window: EXPIRY_MS };
    const sig = await signer.signMessage(new TextEncoder().encode(pacificaMessage(header, payload)));
    const r = (await this.post("/api/v1/orders/create_market", {
      account: owner, signature: getBase58Decoder().decode(sig), timestamp: header.timestamp, expiry_window: header.expiry_window, ...payload,
    })) as { success?: boolean; data?: { order_id?: number | string }; error?: string };
    return r.success && r.data?.order_id !== undefined ? { orderId: String(r.data.order_id) } : { error: r.error ?? "order refused" };
  }

  async submit(payload: unknown, q: VenueQuote, ctx: VenueExecCtx) {
    if (!isSolanaTxSigner(ctx.signer)) throw new Error("pacifica submit requires a Solana signer");
    const p = payload as { deposit?: string; depositUsd?: number; order: PacificaOrder };
    const empty = { filledSize: 0, avgPrice: 0, feeUsd: 0 };
    if (p.deposit) {
      const before = await this.idle(ctx.owner);
      const d = await this.send(await ctx.signer.signBase64(p.deposit));
      if (d.status !== "confirmed") return { ...empty, status: (d.status === "unknown" ? "unknown" : "rejected") as "unknown" | "rejected", ref: "signature" in d ? d.signature : "", reason: `pacifica deposit ${d.status}` };
      // Pacifica credits the on-chain deposit after indexing it.
      for (let i = 0; i < 20 && (await this.idle(ctx.owner)) < before + (p.depositUsd ?? 0) - 0.01; i++) await this.sleep(1_500);
    }
    const placed = await this.placeOrder(p.order, ctx.owner, ctx.signer);
    if (!placed.orderId) return { ...empty, status: "rejected" as const, ref: "", reason: `pacifica: ${placed.error}` };
    const f = await this.waitForFill(placed.orderId);
    if (f.status === "filled") return { status: "filled" as const, filledSize: f.filled, avgPrice: f.price, feeUsd: f.filled * f.price * TAKER_FEE, ref: placed.orderId };
    if (f.status === "partial") {
      return { status: "partial" as const, filledSize: f.filled, avgPrice: f.price, feeUsd: f.filled * f.price * TAKER_FEE, ref: placed.orderId, reason: `pacifica filled ${f.filled}, the rest was ${f.raw}` };
    }
    if (f.status === "rejected") return { ...empty, status: "rejected" as const, ref: placed.orderId, reason: `pacifica order ${f.raw}` };
    return { ...empty, status: "pending" as const, ref: placed.orderId, reason: "pacifica order accepted; fill not confirmed yet" };
  }

  /**
   * Follows an order to its outcome. Pacifica's history is newest event first (seen live); the highest history id wins.
   * A cancelled order that filled in part is `partial` with that size.
   */
  private async waitForFill(orderId: string): Promise<{ status: "filled" | "partial" | "rejected" | "pending"; filled: number; price: number; raw: string }> {
    for (let i = 0; i < 10; i++) {
      const h = (await this.get(`/api/v1/orders/history_by_id?order_id=${orderId}`).catch(() => null)) as {
        data?: { history_id?: number; order_status?: string; filled_amount?: string; price?: string }[];
      } | null;
      const last = [...(h?.data ?? [])].sort((a, b) => (b.history_id ?? 0) - (a.history_id ?? 0))[0];
      const filled = Number(last?.filled_amount ?? 0);
      const price = Number(last?.price ?? 0);
      const raw = last?.order_status ?? "";
      if (raw === "filled") return { status: "filled", filled, price, raw };
      if (raw === "cancelled" || raw === "rejected") return { status: filled > 0 ? "partial" : "rejected", filled, price, raw };
      await this.sleep(1_000);
    }
    return { status: "pending", filled: 0, price: 0, raw: "pending" };
  }

  private async open(owner: string): Promise<{ symbol: string; side: "bid" | "ask"; amount: string; entry_price: string }[]> {
    const r = (await this.get(`/api/v1/positions?account=${owner}`)) as { data?: { symbol: string; side: "bid" | "ask"; amount: string; entry_price: string }[] };
    return (r.data ?? []).filter((p) => Number(p.amount) > 0);
  }

  async positions(owner: string): Promise<Position[]> {
    const out: Position[] = [];
    for (const p of await this.open(owner)) {
      const productId = canonicalPerp(p.symbol);
      const side = p.side === "bid" ? ("long" as const) : ("short" as const);
      const size = Number(p.amount);
      const entryPrice = Number(p.entry_price);
      const markPrice = await this.markPrice({ productId }).catch(() => NaN);
      out.push({ rail: this.rail, productId, side, size, entryPrice, markPrice, unrealizedPnlUsd: (markPrice - entryPrice) * size * (side === "long" ? 1 : -1) });
    }
    const idle = await this.idle(owner);
    // Withdrawals leave a micro-USDC behind (see withdrawRequest); a cent or less isn't worth a row.
    if (idle >= 0.01) out.push({ rail: this.rail, productId: "collateral", side: "long", size: idle, entryPrice: 1, markPrice: 1, unrealizedPnlUsd: 0 });
    return out;
  }

  async markPrice(leg: Pick<ExecutableLeg, "productId">): Promise<number> {
    const m = await this.market(leg.productId);
    if (!m) throw new QuoteRejected(`pacifica does not list ${leg.productId}`);
    const b = await this.book(m.symbol);
    if (!b.bids[0] || !b.asks[0]) throw new QuoteRejected(`no pacifica mark for ${m.symbol}`);
    return (b.bids[0][0] + b.asks[0][0]) / 2;
  }

  /** Live exit: a reduce-only market order against every position. Margin stays at Pacifica (no withdraw signing). */
  async closeAll(ctx: VenueExecCtx): Promise<CloseResult[]> {
    const out: CloseResult[] = [];
    for (const p of await this.open(ctx.owner)) {
      const productId = canonicalPerp(p.symbol);
      try {
        const placed = await this.placeOrder({ symbol: p.symbol, amount: p.amount, side: p.side === "bid" ? "ask" : "bid", reduce_only: true }, ctx.owner, ctx.signer);
        if (!placed.orderId) {
          out.push({ rail: this.rail, productId, status: "rejected", reason: placed.error });
          continue;
        }
        let f = await this.waitForFill(placed.orderId);
        // Pacifica's order history can lag a fill by over 10 s (seen live); a position that is gone was closed.
        if (f.status === "pending") {
          const still = await this.open(ctx.owner).catch(() => null);
          if (still && !still.some((x) => x.symbol === p.symbol)) f = { status: "filled", filled: Number(p.amount), price: 0, raw: "filled" };
        }
        out.push(f.status === "filled"
          ? { rail: this.rail, productId, status: "closed", ref: placed.orderId }
          : f.status === "partial"
            ? { rail: this.rail, productId, status: "partial", ref: placed.orderId, reason: `closed ${f.filled} of ${p.amount}; the rest was ${f.raw}` }
            : f.status === "rejected"
              ? { rail: this.rail, productId, status: "rejected", ref: placed.orderId, reason: `pacifica close ${f.raw}` }
              : { rail: this.rail, productId, status: "unknown", ref: placed.orderId, reason: "close accepted; fill not confirmed yet" });
      } catch (e) {
        out.push({ rail: this.rail, productId, status: "unknown", reason: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  }
}
