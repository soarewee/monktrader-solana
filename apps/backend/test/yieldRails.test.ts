import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BasketLegSchema, type ExecutableLeg } from "../src/domain/types.js";
import { Executor } from "../src/engine/executor.js";
import { PaperLedger, type PaperPosition, positionPnl, realizedPnl } from "../src/engine/paper/ledger.js";
import { markToMarket } from "../src/engine/paper/pnl.js";
import { KaminoLoopVenue, LOOP_LTV_HEADROOM, loopLeverage } from "../src/rails/loop/kaminoLend.js";
import { MeteoraLpVenue, lpUnitValue, poolFeeApy } from "../src/rails/lp/meteora.js";
import { CategoryRouter } from "../src/rails/router/router.js";
import { NOW } from "./_venue.js";

const fixture = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8"));
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SPYX = "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W";
const TSLAX = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const MSTRX = "XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ";
const QQQX = "Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ";
const POOL = "CaXn3BMd41fCyuCsZQwL5j1Tgsnf9DFjhE75ts4RGfAd"; // SPYx-QQQx
const XSTOCKS_MARKET = "5wJeMrUYECGq41fxRESKALVcHnNX26TAWy4W98yULsua";

const pool = fixture("meteora/pool-spyx-qqqx.json");
const leg = (o: Partial<ExecutableLeg>): ExecutableLeg =>
  ({ id: "y1", entity: "x", productId: POOL, rail: "lp", assetClass: "equity", side: "long", weight: 1, sources: [], notionalUsd: 100, ...o }) as ExecutableLeg;

function meteora(o: { pool?: Record<string, unknown> } = {}) {
  const get = vi.fn(async (path: string) => {
    if (path === `/pools/${POOL}`) return { ...pool, ...o.pool };
    if (path.startsWith("/pools?query=")) return fixture("meteora/pools-spyx.json");
    throw new Error(`404 ${path}`);
  });
  return { v: new MeteoraLpVenue({ get, now: () => NOW }), get };
}

function kamino(o: { reserves?: (market: string, rows: any[]) => any[] } = {}) {
  const markets = fixture("kamino-lend/markets.json") as { lendingMarket: string }[];
  const get = vi.fn(async (path: string) => {
    if (path === "/v2/kamino-market") return markets;
    const m = /^\/kamino-market\/(\w+)\/reserves\/metrics$/.exec(path);
    if (m) {
      const rows = fixture(`kamino-lend/reserves-${m[1]!.slice(0, 6)}.json`);
      return o.reserves ? o.reserves(m[1]!, rows) : rows;
    }
    if (path.startsWith("/prices")) return fixture("kamino-lend/prices.json");
    throw new Error(`404 ${path}`);
  });
  return { v: new KaminoLoopVenue({ borrowMint: USDC, get, now: () => NOW }), get };
}
const price = (mint: string) => Number((fixture("kamino-lend/prices.json") as { mint: string; usdPrice: string }[]).find((p) => p.mint === mint)!.usdPrice);
/** A reserve of Kamino's xStocks market, numbers parsed (the API sends them as strings). */
const reserve = (mint: string) => {
  const r = (fixture("kamino-lend/reserves-5wJeMr.json") as Record<string, string>[]).find((x) => x.liquidityTokenMint === mint)!;
  return { ...r, maxLtv: Number(r.maxLtv), borrowApy: Number(r.borrowApy), supplyApy: Number(r.supplyApy) };
};

describe("lp and loop legs (schema)", () => {
  const base = { id: "a", entity: "x", productId: POOL, assetClass: "equity", side: "long", weight: 1 };

  it("take a stock or a token, long only", () => {
    expect(BasketLegSchema.safeParse({ ...base, rail: "lp" }).success).toBe(true);
    expect(BasketLegSchema.safeParse({ ...base, rail: "loop", productId: SPYX, leverage: 2 }).success).toBe(true);
    expect(BasketLegSchema.safeParse({ ...base, rail: "lp", assetClass: "cash" }).success).toBe(false);
    expect(BasketLegSchema.safeParse({ ...base, rail: "loop", side: "short" }).success).toBe(false);
  });

  it("leverage only on loop legs, above 1 and at most 3", () => {
    expect(BasketLegSchema.safeParse({ ...base, rail: "spot", leverage: 2 }).success).toBe(false);
    expect(BasketLegSchema.safeParse({ ...base, rail: "loop", leverage: 1 }).success).toBe(false);
    expect(BasketLegSchema.safeParse({ ...base, rail: "loop", leverage: 3.5 }).success).toBe(false);
  });
});

describe("MeteoraLpVenue", () => {
  const unit = lpUnitValue(pool.token_x.price, pool.token_y.price);

  it("one unit of liquidity is worth 2·√(Px·Py); a 2× move in one side loses to holding (impermanent loss)", () => {
    expect(lpUnitValue(100, 100)).toBe(200);
    // Half in each at 100/100; X doubles: holding is worth 1.5×, the pool position √2 ≈ 1.414×.
    expect(lpUnitValue(200, 100) / lpUnitValue(100, 100)).toBeCloseTo(Math.SQRT2, 12);
  });

  it("quotes units of liquidity at the pool's prices, with its fee yield as carry and half the money paying the base fee", async () => {
    const q = await meteora().v.quote(leg({}));
    expect(q.venue).toBe("meteora");
    expect(q.expectedPrice).toBeCloseTo(unit, 9);
    expect(q.expectedSize).toBeCloseTo(100 / unit, 12);
    expect(q.feeUsd).toBeCloseTo(50 * (pool.pool_config.base_fee_pct / 100), 12);
    expect(q.terms).toMatchObject({ market: "SPYx-QQQx", pair: ["SPYx", "QQQx"], pairMints: [SPYX, QQQX] });
    expect(q.terms!.carryApy).toBeCloseTo((pool.apr / 100) * 365, 12);
    expect(q.score).toBeCloseTo(-poolFeeApy(pool) * 10_000, 9);
  });

  it("refuses thin and blacklisted pools", async () => {
    await expect(meteora({ pool: { tvl: 400 } }).v.quote(leg({}))).rejects.toThrow(/holds only \$400/);
    await expect(meteora({ pool: { is_blacklisted: true } }).v.quote(leg({}))).rejects.toThrow(/blacklisted/);
    expect(await meteora({ pool: { tvl: 400 } }).v.lists(POOL)).toBe(false);
  });

  it("never builds a real deposit (practice only)", async () => {
    const { v } = meteora();
    await expect(v.buildTx()).rejects.toThrow(/practice only/);
  });

  it("marks at the pool's current prices", async () => {
    const { v } = meteora({ pool: { token_x: { ...pool.token_x, price: 400 }, token_y: { ...pool.token_y, price: 100 } } });
    expect(await v.markPrice({ productId: POOL })).toBeCloseTo(400, 9);
  });

  it("lists pools for a stock: stock pairs first (xStocks, Backpack, Ondo), thin pools out", async () => {
    const pools = await meteora().v.poolsFor(SPYX, 20);
    expect(pools.every((p) => p.tvlUsd >= 1_000)).toBe(true);
    expect(pools.map((p) => p.name)).toEqual(["SPY-SPYx", "SPYx-SPYon", "AAPLx-SPYx", "SPYx-QQQx", "SPYx-SOL", "SPYx-USDC", "SPYx-SOL"]);
    expect(pools.filter((p) => p.stockPair).map((p) => p.name)).toEqual(["SPY-SPYx", "SPYx-SPYon", "AAPLx-SPYx", "SPYx-QQQx"]);
  });
});

describe("KaminoLoopVenue", () => {
  it("leverage: what was asked, lowered to 80% of the max LTV, in 0.05 steps", () => {
    expect(loopLeverage(2, 0.73)).toBe(2); // cap 1/(1−0.584) = 2.40
    expect(loopLeverage(2, 0.55)).toBe(1.75); // cap 1/(1−0.44) = 1.785…
    expect(loopLeverage(Infinity, 0.3)).toBe(1.3); // 1/(1−0.24) = 1.315…
    expect(LOOP_LTV_HEADROOM).toBe(0.8);
  });

  it("finds the market with the highest max LTV that lends USDC against the stock", async () => {
    const opts = await kamino().v.options(SPYX);
    // Sentora's xStocks market lends PYUSD, not USDC, so only Kamino's xStocks market can loop SPYx.
    expect(opts.map((o) => o.market)).toEqual([XSTOCKS_MARKET]);
    expect(opts[0]).toMatchObject({ token: "SPYx", maxLtv: reserve(SPYX).maxLtv });
    // SOL loops on the SOL/BTC market; a token no market takes as collateral doesn't list.
    expect((await kamino().v.options("So11111111111111111111111111111111111111112")).map((o) => o.name)).toEqual(["SOL/BTC Market"]);
    expect(await kamino().v.lists("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263")).toBe(false);
  });

  it("quotes the stock held as collateral (leverage × own money) at Kamino's oracle price", async () => {
    const q = await kamino().v.quote(leg({ rail: "loop", productId: TSLAX, leverage: 2 }));
    const px = price(TSLAX);
    const L = loopLeverage(2, reserve(TSLAX).maxLtv);
    expect(q.venue).toBe("kamino-lend");
    expect(q.expectedPrice).toBeCloseTo(px, 9);
    expect(q.expectedSize).toBeCloseTo((100 * L) / px, 12);
    const usdc = reserve(USDC);
    expect(q.terms).toMatchObject({ leverage: L, borrowApy: usdc.borrowApy, market: "xStocks Market", maxLtv: reserve(TSLAX).maxLtv });
    expect(q.terms!.carryApy).toBeCloseTo(L * reserve(TSLAX).supplyApy - (L - 1) * usdc.borrowApy, 12);
    expect(q.terms!.ltv).toBeCloseTo((L - 1) / L, 12);
  });

  it("defaults to 2× and refuses a stock the market barely lends against", async () => {
    const q = await kamino().v.quote(leg({ rail: "loop", productId: SPYX }));
    expect(q.terms!.leverage).toBe(2);
    const k = kamino({ reserves: (_m, rows) => rows.map((r) => (r.liquidityTokenMint === MSTRX ? { ...r, maxLtv: 0.1 } : r)) });
    await expect(k.v.quote(leg({ rail: "loop", productId: MSTRX }))).rejects.toThrow(/too little to loop/);
  });

  it("refuses a loan bigger than the USDC the market has left", async () => {
    const k = kamino({ reserves: (_m, rows) => rows.map((r) => (r.liquidityTokenMint === USDC ? { ...r, totalSupplyUsd: "1000", totalBorrowUsd: "990" } : r)) });
    await expect(k.v.quote(leg({ rail: "loop", productId: SPYX, leverage: 2 }))).rejects.toThrow(/only \$10 USDC left/);
  });

  it("never builds a real loan (practice only)", async () => {
    await expect(kamino().v.buildTx()).rejects.toThrow(/practice only/);
  });
});

describe("lp and loop practice positions", () => {
  const pos = (o: Partial<PaperPosition>): PaperPosition => ({
    basketId: "b", legId: "x", rail: "loop", productId: TSLAX, side: "long", size: 2, entryPrice: 100, feesUsd: 0, openedAt: 0, ...o,
  });
  const YEAR = 365 * 24 * 3_600_000;

  it("a 2× loop moves twice the stock on the money put in and pays its carry", () => {
    // $100 own money, 2 units of a $100 stock; the stock rises 10%.
    const p = pos({ leverage: 2, carryApy: -0.06 });
    expect(positionPnl(p, 110, 0)).toBeCloseTo(20, 9);
    expect(positionPnl(p, 110, YEAR)).toBeCloseTo(20 - 6, 9);
  });

  it("a loop never loses more than the money put in", () => {
    expect(positionPnl(pos({ leverage: 2, feesUsd: 1 }), 10, 0)).toBeCloseTo(-101, 9);
  });

  it("an lp position earns its fee yield on top of the pool value", () => {
    const p = pos({ rail: "lp", productId: POOL, size: 1, entryPrice: 200, carryApy: 0.1 });
    expect(positionPnl(p, 200, YEAR / 2)).toBeCloseTo(10, 9);
    expect(realizedPnl(p, 210, YEAR / 2)).toBeCloseTo(20, 9);
  });

  it("markToMarket counts carry up to the given time", async () => {
    const r = await markToMarket([pos({ rail: "lp", size: 1, entryPrice: 200, carryApy: 0.1 })], async () => 200, YEAR);
    expect(r.rows[0]!.pnlUsd).toBeCloseTo(20, 9);
  });

  it("a practice basket fills lp and loop legs from their quotes and records leverage and carry", async () => {
    const lp = new CategoryRouter({ rail: "lp", venues: [meteora().v], now: () => NOW });
    const loop = new CategoryRouter({ rail: "loop", venues: [kamino().v], now: () => NOW });
    const results = await new Executor([lp, loop], { mode: "paper", allowLive: false, now: () => NOW }).executeBasket([
      leg({ id: "lp1", notionalUsd: 50 }),
      leg({ id: "loop1", rail: "loop", productId: SPYX, leverage: 2, notionalUsd: 50 }),
    ]);
    expect(results.map((r) => r.fill?.status)).toEqual(["filled", "filled"]);
    expect(results.every((r) => /practice only/.test(r.warning ?? ""))).toBe(true);
    const ledger = new PaperLedger(join(mkdtempSync(join(tmpdir(), "ledger-")), "ledger.json"));
    const [lpPos, loopPos] = await ledger.record("b1", results);
    expect(lpPos).toMatchObject({ rail: "lp", venue: "meteora", productId: POOL });
    expect(lpPos!.carryApy).toBeCloseTo(poolFeeApy(pool), 12);
    expect(lpPos!.leverage).toBeUndefined();
    expect(loopPos).toMatchObject({ rail: "loop", venue: "kamino-lend", productId: SPYX, leverage: 2 });
    expect(loopPos!.size * loopPos!.entryPrice).toBeCloseTo(100, 9);
    const [closed] = await ledger.close("b1", (p) => (p.rail === "loop" ? p.entryPrice * 1.05 : p.entryPrice), NOW);
    expect(closed!.pnlUsd).toBeCloseTo(-lpPos!.feesUsd, 9);
    expect((await ledger.closed())[1]!.pnlUsd).toBeCloseTo(100 * 0.05, 9);
  });
});
