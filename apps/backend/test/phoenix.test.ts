import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ExecutableLeg } from "../src/domain/types.js";
import { canonicalPerp, perpEntityKey, venueSymbol } from "../src/rails/perp/symbols.js";
import { PhoenixPerpVenue, phoenixProducts, PHOENIX_WITHDRAW_FEE_USD, type PhoenixMarket } from "../src/rails/perp/phoenix.js";
import { NOW } from "./_venue.js";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/phoenix/${name}`, import.meta.url), "utf8"));
const markets = fixture("markets.json") as PhoenixMarket[];
const OWNER = "DFtfs1RgiwLVrwnNA7DVsAQ3AJV4Kcd54k4kv3zU6ySY";
const book = {
  symbol: "SOL",
  bids: [[100, 1], [99, 10]],
  asks: [[101, 1], [102, 10]],
  mid: 100.5,
};
const leg = (o: Partial<ExecutableLeg> = {}): ExecutableLeg =>
  ({ id: "p1", entity: "Solana", productId: "SOL", rail: "perp", assetClass: "crypto", side: "long", weight: 1, sources: [], notionalUsd: 202, ...o }) as ExecutableLeg;

function venue(o: { idle?: number; get?: (url: string) => Promise<unknown> } = {}) {
  const get = vi.fn(o.get ?? (async (url: string) => {
    if (url.endsWith("/v1/view/exchange/markets")) return markets;
    if (url.includes("/v1/view/orderbook/")) return book;
    if (url.includes("/v1/trader/state/")) return fixture("trader-state-uninitialized.json");
    throw new Error(`unexpected ${url}`);
  }));
  const v = new PhoenixPerpVenue({ owner: OWNER, get, now: () => NOW, ...(o.idle !== undefined ? { idleCollateralUsd: async () => o.idle! } : {}) });
  return { v, get };
}

describe("perp symbols", () => {
  it("canonicalPerp maps XAU and GOLD to GOLD", () => {
    expect(canonicalPerp("GOLD")).toBe("GOLD");
    expect(canonicalPerp("XAU")).toBe("GOLD");
    expect(canonicalPerp("XAG")).toBe("SILVER");
    expect(canonicalPerp("WTIOIL")).toBe("WTI");
    expect(canonicalPerp("CL")).toBe("WTI");
    expect(canonicalPerp("SOL-PERP")).toBe("SOL");
    expect(canonicalPerp("kBONK")).toBe("kBONK"); // per-thousand contracts stay a different product
    expect(canonicalPerp("1000BONK")).toBe("kBONK");
    expect(canonicalPerp("KAS")).toBe("KAS");
  });
  it("entity keys for the menu drop the per-thousand k", () => {
    expect(perpEntityKey("kBONK")).toBe("BONK");
    expect(perpEntityKey("KAS")).toBe("KAS");
    expect(perpEntityKey("SOL")).toBe("SOL");
  });
  it("venueSymbol finds the venue's own symbol for a canonical product", () => {
    const syms = markets.map((m) => m.symbol);
    expect(venueSymbol("WTI", syms)).toBe("WTIOIL");
    expect(venueSymbol("kBONK", syms)).toBe("kBONK");
    expect(venueSymbol("NOPE", syms)).toBeUndefined();
  });
});

describe("PhoenixPerpVenue quotes", () => {
  it("lists canonical products it trades", async () => {
    const { v } = venue();
    expect(await v.lists("SOL")).toBe(true);
    expect(await v.lists("WTI")).toBe(true);
    expect(await v.lists("NOPE")).toBe(false);
  });

  it("phoenix long quote walks asks", async () => {
    const { v } = venue({ idle: 1_000 });
    const q = await v.quote(leg()); // $202: 1 @101, then 0.990196 @102 (lot 0.01 → 0.99)
    expect(q.expectedSize).toBeCloseTo(1.99, 9);
    expect(q.expectedPrice).toBeCloseTo((101 + 0.99 * 102) / 1.99, 9);
    expect(q.feeUsd).toBeCloseTo(q.expectedPrice * q.expectedSize * 0.00035, 9);
    expect(q.score).toBeCloseTo(q.expectedPrice * (1 + 0.00035), 9);
    expect(q.venue).toBe("phoenix");
    expect(q.productId).toBe("SOL");
  });

  it("phoenix short quote walks bids and score is negated proceeds", async () => {
    const { v } = venue({ idle: 1_000 });
    const q = await v.quote(leg({ side: "short", notionalUsd: 198 })); // 1 @100, then 0.9899 @99 → lot floor 0.98
    expect(q.expectedSize).toBeCloseTo(1.98, 9);
    expect(q.expectedPrice).toBeCloseTo((100 + 0.98 * 99) / 1.98, 9);
    expect(q.score).toBeCloseTo(-q.expectedPrice * (1 - 0.00035), 9);
  });

  it("withdrawing from Phoenix costs nothing (measured live 2026-12-03), so idle collateral doesn't change the score", async () => {
    const funded = await venue({ idle: 1_000 }).v.quote(leg());
    const fresh = await venue({ idle: 0 }).v.quote(leg());
    expect(PHOENIX_WITHDRAW_FEE_USD).toBe(0);
    expect((fresh.venueData as { oneOffUsd: number }).oneOffUsd).toBe(0);
    expect((funded.venueData as { oneOffUsd: number }).oneOffUsd).toBe(0);
    expect(fresh.score).toBeCloseTo(funded.score, 9);
  });

  it("an uninitialized trader account has no idle collateral and no one-off cost (default reader)", async () => {
    const q = await venue().v.quote(leg());
    expect((q.venueData as { oneOffUsd: number }).oneOffUsd).toBe(0);
  });

  it("refuses a book too thin for the order", async () => {
    await expect(venue({ idle: 0 }).v.quote(leg({ notionalUsd: 50_000 }))).rejects.toThrow(/depth/);
  });

  it("marks at the book mid", async () => {
    expect(await venue().v.markPrice({ productId: "SOL" })).toBe(100.5);
  });

  it("marks from the live stream without touching the order book, and falls back to the book when the stream has nothing", async () => {
    const get = vi.fn(async (url: string) => {
      if (url.endsWith("/v1/view/exchange/markets")) return markets;
      if (url.includes("/v1/view/orderbook/")) return book;
      throw new Error(`unexpected ${url}`);
    });
    const mids: Record<string, number> = { SOL: 101.25 };
    const v = new PhoenixPerpVenue({ owner: OWNER, get, now: () => NOW, mid: (s) => mids[s] });
    expect(await v.markPrice({ productId: "SOL" })).toBe(101.25);
    expect(get.mock.calls.some(([u]) => u.includes("/orderbook/"))).toBe(false);
    delete mids.SOL;
    expect(await v.markPrice({ productId: "SOL" })).toBe(100.5);
  });
});

describe("phoenixProducts (catalog)", () => {
  it("catalog rows for phoenix are perp and shortable, keyed by canonical product", () => {
    const rows = phoenixProducts(markets);
    const by = (id: string) => rows.find((r) => r.productId === id);
    expect(by("SOL")).toMatchObject({ rail: "perp", venue: "phoenix", kind: "perp", shortable: true, assetClass: "crypto", entityKey: "SOL", symbol: "SOL" });
    expect(by("NVDA")).toMatchObject({ assetClass: "equity" });
    expect(by("GOLD")).toMatchObject({ assetClass: "commodity" });
    expect(by("WTI")).toMatchObject({ assetClass: "commodity", symbol: "WTIOIL" });
    expect(by("EURUSD")).toMatchObject({ assetClass: "fx" });
    expect(by("kBONK")).toMatchObject({ entityKey: "BONK" });
    expect(rows.every((r) => r.collateral === "USDC")).toBe(true);
  });
});

import { AccountRole, type Address, type Instruction } from "@solana/kit";
import { assertSolanaTxSafe } from "../src/signers/solanaGuard.js";
import { SOLANA_BASE_PROGRAMS } from "../src/signers/programs.js";
import { PHOENIX_PROGRAM, type PhoenixTxDeps } from "../src/rails/perp/phoenix.js";
import { feePayerOf } from "../src/lib/solanaTx.js";

const ix = (tag: number, signer = OWNER): Instruction => ({
  programAddress: PHOENIX_PROGRAM as Address,
  accounts: [{ address: signer as Address, role: AccountRole.WRITABLE_SIGNER }],
  data: new Uint8Array([tag]),
});
function live(o: { registered?: boolean; idle?: number; send?: PhoenixTxDeps["send"]; isolated?: boolean } = {}) {
  const tx: PhoenixTxDeps = {
    registerIxs: vi.fn(async () => (o.registered ? null : [ix(1), ix(2, "EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z")])),
    depositIxs: vi.fn(async () => [ix(202)]),
    withdrawIxs: vi.fn(async () => []),
    orderIx: vi.fn(async () => ix(90)),
    blockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n }),
    submitRegister: vi.fn(async () => "regsig"),
    confirm: vi.fn(async () => "confirmed" as const),
    send: vi.fn(o.send ?? (async () => ({ status: "confirmed" as const, signature: "tradesig" }))),
  };
  const ms = o.isolated ? markets.map((m) => (m.symbol === "SOL" ? { ...m, isolatedOnly: true } : m)) : markets;
  const get = async (url: string) => (url.endsWith("/markets") ? ms : url.includes("/orderbook/") ? book : fixture("trader-state-uninitialized.json"));
  const v = new PhoenixPerpVenue({ owner: OWNER, get, now: () => NOW, idleCollateralUsd: async () => o.idle ?? 0, tx });
  return { v, tx };
}
const signer = { kind: "solana" as const, address: OWNER, signBase64: vi.fn(async (b: string) => `S:${b.slice(0, 8)}`), sign: async () => "" };

describe("PhoenixPerpVenue live", () => {
  it("phoenix buildTx registers only when unregistered", async () => {
    const fresh = live();
    const p1 = (await fresh.v.buildTx(leg(), await fresh.v.quote(leg()))) as { register?: string; trade: string };
    expect(p1.register).toBeTypeOf("string");
    const known = live({ registered: true, idle: 1_000 });
    const p2 = (await known.v.buildTx(leg(), await known.v.quote(leg()))) as { register?: string; trade: string };
    expect(p2.register).toBeUndefined();
    expect(p2.trade).toBeTypeOf("string");
  });

  it("phoenix deposit equals margin (1x notional + fee + 2%), net of idle collateral", async () => {
    const { v, tx } = live({ registered: true, idle: 0 });
    const q = await v.quote(leg());
    await v.buildTx(leg(), q);
    expect(tx.depositIxs).toHaveBeenCalledWith(OWNER, BigInt(Math.ceil((q.expectedPrice * q.expectedSize + q.feeUsd) * 1.02 * 1e6)));
    const funded = live({ registered: true, idle: 1_000 });
    await funded.v.buildTx(leg(), await funded.v.quote(leg()));
    expect(funded.tx.depositIxs).not.toHaveBeenCalled();
  });

  it("orders carry the size in lots and a 50 bps limit on the worse side", async () => {
    const { v, tx } = live({ registered: true, idle: 1_000 });
    const qLong = await v.quote(leg());
    await v.buildTx(leg(), qLong);
    expect(tx.orderIx).toHaveBeenLastCalledWith(expect.objectContaining({ owner: OWNER, symbol: "SOL", side: "long", baseUnits: "1.99", limitUsd: qLong.expectedPrice * 1.005, reduceOnly: false }));
    const short = leg({ side: "short", notionalUsd: 198 });
    const qShort = await v.quote(short);
    await v.buildTx(short, qShort);
    expect(tx.orderIx).toHaveBeenLastCalledWith(expect.objectContaining({ side: "short", baseUnits: "1.98", limitUsd: qShort.expectedPrice * 0.995 }));
  });

  it("the deposit and the order go in one transaction that passes the guard", async () => {
    const { v } = live({ registered: true, idle: 0 });
    const p = (await v.buildTx(leg(), await v.quote(leg()))) as { trade: string };
    expect(() => assertSolanaTxSafe(p.trade, { owner: OWNER, allowedPrograms: SOLANA_BASE_PROGRAMS })).not.toThrow();
  });

  it("submit registers through Phoenix first, then lands the trade", async () => {
    const { v, tx } = live();
    const q = await v.quote(leg());
    const f = await v.submit(await v.buildTx(leg(), q), q, { owner: OWNER, signer });
    expect(tx.submitRegister).toHaveBeenCalledTimes(1);
    expect(tx.confirm).toHaveBeenCalledWith("regsig");
    expect(f).toMatchObject({ status: "filled", ref: "tradesig", filledSize: q.expectedSize });
  });

  it("phoenix submit reports unknown when the order tx times out, rejected when it fails", async () => {
    const lost = live({ registered: true, idle: 1_000, send: async () => ({ status: "unknown", signature: "s?" }) });
    const q1 = await lost.v.quote(leg());
    expect(await lost.v.submit(await lost.v.buildTx(leg(), q1), q1, { owner: OWNER, signer })).toMatchObject({ status: "unknown", ref: "s?" });
    const failed = live({ registered: true, idle: 1_000, send: async () => ({ status: "failed", signature: "sx", error: "slippage" }) });
    const q2 = await failed.v.quote(leg());
    expect(await failed.v.submit(await failed.v.buildTx(leg(), q2), q2, { owner: OWNER, signer })).toMatchObject({ status: "rejected", ref: "sx" });
  });

  it("isolated-only markets are paper-only for now", async () => {
    const { v } = live({ registered: true, isolated: true });
    await expect(v.buildTx(leg(), await v.quote(leg()))).rejects.toThrow(/isolated/);
  });
});

describe("PhoenixPerpVenue positions and close", () => {
  const openState = fixture("trader-state-open-sol.json");
  const shortState = JSON.parse(JSON.stringify(openState).replace('"basePositionLots":"13"', '"basePositionLots":"-13"'));
  const withState = (state: unknown, send?: PhoenixTxDeps["send"]) => {
    const tx: PhoenixTxDeps = {
      registerIxs: async () => null, depositIxs: vi.fn(async () => []), withdrawIxs: async () => [], orderIx: vi.fn(async () => ix(90)),
      blockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n }),
      submitRegister: async () => "", confirm: async () => "confirmed" as const,
      send: vi.fn(send ?? (async () => ({ status: "confirmed" as const, signature: "closesig" }))),
    };
    const get = async (url: string) => (url.endsWith("/markets") ? markets : url.includes("/orderbook/") ? book : state);
    return { v: new PhoenixPerpVenue({ owner: OWNER, get, now: () => NOW, tx }), tx };
  };

  it("positions read lots × lot size, side from the sign, entry from Phoenix, and the idle collateral", async () => {
    const ps = await withState(openState).v.positions(OWNER);
    expect(ps).toContainEqual({ rail: "perp", productId: "SOL", side: "long", size: 0.13, entryPrice: 71.88, markPrice: 100.5, unrealizedPnlUsd: expect.closeTo((100.5 - 71.88) * 0.13, 9) });
    expect(ps).toContainEqual(expect.objectContaining({ productId: "collateral", size: 9.161946 }));
    const [short] = await withState(shortState).v.positions(OWNER);
    expect(short).toMatchObject({ side: "short", size: 0.13, unrealizedPnlUsd: expect.closeTo((71.88 - 100.5) * 0.13, 9) });
  });

  it("idle collateral counts toward the next order (no deposit, no withdraw fee)", async () => {
    const { v, tx } = withState(openState);
    const q = await v.quote(leg({ notionalUsd: 5 }));
    expect((q.venueData as { oneOffUsd: number }).oneOffUsd).toBe(0);
    await v.buildTx(leg({ notionalUsd: 5 }), q);
    expect(tx.depositIxs).not.toHaveBeenCalled();
  });

  it("closeAll sends a reduce-only opposite order per position", async () => {
    const { v, tx } = withState(openState);
    const rs = await v.closeAll!({ owner: OWNER, signer });
    expect(tx.orderIx).toHaveBeenCalledWith(expect.objectContaining({ symbol: "SOL", side: "short", baseUnits: "0.13", reduceOnly: true, limitUsd: 100.5 * 0.995 }));
    expect(rs).toEqual([{ rail: "perp", productId: "SOL", status: "closed", ref: "closesig" }]);
  });

  it("closeAll with nothing open does nothing", async () => {
    const { v, tx } = withState(fixture("trader-state-uninitialized.json"));
    expect(await v.closeAll!({ owner: OWNER, signer })).toEqual([]);
    expect(tx.send).not.toHaveBeenCalled();
  });

  it("a close that doesn't confirm is unknown", async () => {
    const { v } = withState(openState, async () => ({ status: "unknown", signature: "c?" }));
    expect(await v.closeAll!({ owner: OWNER, signer })).toEqual([{ rail: "perp", productId: "SOL", status: "unknown", ref: "c?", reason: expect.any(String) }]);
  });
});

describe("Phoenix idle margin claimed within one execution", () => {
  it("two Phoenix legs don't both count the same idle margin", async () => {
    const { v, tx } = live({ registered: true, idle: 250 });
    const a = leg({ id: "a" }); // ~$202 notional
    await v.buildTx(a, await v.quote(a));
    expect(tx.depositIxs).not.toHaveBeenCalled();
    const b = leg({ id: "b" });
    await v.buildTx(b, await v.quote(b));
    expect(tx.depositIxs).toHaveBeenCalledTimes(1); // only ~$44 idle left for the second
  });
});

describe("isolated-only markets in a live build", () => {
  it("a live Phoenix venue refuses to quote an isolated-only market, so the router can pick another venue", async () => {
    const isoMarkets = markets.map((m) => (m.symbol === "SOL" ? { ...m, isolatedOnly: true } : m));
    const get = async (url: string) => (url.endsWith("/markets") ? isoMarkets : url.includes("/orderbook/") ? book : fixture("trader-state-uninitialized.json"));
    const liveVenue = new PhoenixPerpVenue({ owner: OWNER, get, now: () => NOW, live: true });
    await expect(liveVenue.quote(leg())).rejects.toThrow(/isolated/);
    const paperVenue = new PhoenixPerpVenue({ owner: OWNER, get, now: () => NOW });
    await expect(paperVenue.quote(leg())).resolves.toBeDefined(); // paper still prices it
  });
});

describe("Phoenix withdrawal (signed by the user, never by the server)", () => {
  const openState = fixture("trader-state-open-sol.json");
  const venue = (state: unknown) => {
    const tx: PhoenixTxDeps = {
      registerIxs: async () => null, depositIxs: async () => [], orderIx: async () => ix(90),
      withdrawIxs: vi.fn(async () => [ix(241)]),
      blockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n }),
      submitRegister: async () => "", confirm: async () => "confirmed" as const,
      send: vi.fn(async () => ({ status: "confirmed" as const, signature: "wsig" })),
    };
    const get = async (url: string) => (url.endsWith("/markets") ? markets : url.includes("/orderbook/") ? book : state);
    return { v: new PhoenixPerpVenue({ owner: OWNER, get, now: () => NOW, tx }), tx };
  };

  it("builds an unsigned withdraw of all withdrawable USDC, paid for by the user's wallet", async () => {
    const { v, tx } = venue(openState);
    const w = await v.buildWithdraw();
    expect(tx.withdrawIxs).toHaveBeenCalledWith(OWNER, 9_161_946n);
    expect(w).toMatchObject({ amountUsd: 9.161946 });
    expect(feePayerOf(w!.transaction)).toBe(OWNER);
  });

  it("has nothing to withdraw without a Phoenix account", async () => {
    expect(await venue(fixture("trader-state-uninitialized.json")).v.buildWithdraw()).toBeNull();
  });
});
