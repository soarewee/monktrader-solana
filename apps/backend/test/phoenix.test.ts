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

  it("withdraw fee counted only without idle collateral", async () => {
    const funded = await venue({ idle: 1_000 }).v.quote(leg());
    const fresh = await venue({ idle: 0 }).v.quote(leg());
    expect((fresh.venueData as { oneOffUsd: number }).oneOffUsd).toBe(PHOENIX_WITHDRAW_FEE_USD);
    expect((funded.venueData as { oneOffUsd: number }).oneOffUsd).toBe(0);
    expect(fresh.score - funded.score).toBeCloseTo(PHOENIX_WITHDRAW_FEE_USD / fresh.expectedSize, 9);
  });

  it("an uninitialized trader account has no idle collateral (default reader)", async () => {
    const q = await venue().v.quote(leg());
    expect((q.venueData as { oneOffUsd: number }).oneOffUsd).toBe(PHOENIX_WITHDRAW_FEE_USD);
  });

  it("refuses a book too thin for the order", async () => {
    await expect(venue({ idle: 0 }).v.quote(leg({ notionalUsd: 50_000 }))).rejects.toThrow(/depth/);
  });

  it("marks at the book mid", async () => {
    expect(await venue().v.markPrice({ productId: "SOL" })).toBe(100.5);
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
