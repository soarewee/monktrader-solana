import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ExchangeClient } from "@nktkas/hyperliquid";
import { privateKeyToAccount } from "viem/accounts";
import { HyperliquidAdapter } from "../src/rails/hyperliquid/adapter.js";
import type { HlBook, HlMarkets } from "../src/rails/hyperliquid/markets.js";
import { JupiterClient, type JupiterHttp } from "../src/rails/jupiter/client.js";
import { JupiterPredictionAdapter } from "../src/rails/jupiter/prediction.js";
import { JupiterSwapAdapter } from "../src/rails/jupiter/swap.js";
import { TokenRegistry } from "../src/rails/jupiter/tokens.js";
import type { RailAdapter } from "../src/rails/RailAdapter.js";
import { createApp } from "../src/api/app.js";
import { PaperLedger } from "../src/engine/paper/ledger.js";
import { QuoteStore } from "../src/engine/quoteStore.js";

const NOW = 1_700_000_000_000;
const account = privateKeyToAccount(`0x${"33".repeat(32)}`);
const evm = { kind: "evm" as const, address: account.address, wallet: account, sign: async () => ({}) };
const sol = { kind: "solana" as const, address: "SolOwner", signBase64: async (b: string) => `SIGNED(${b})`, sign: async () => "" };

describe("HyperliquidAdapter.closeAll", () => {
  const book: HlBook = { bids: [{ px: 99, sz: 5 }], asks: [{ px: 101, sz: 5 }], time: NOW };
  const markets = {
    network: "testnet",
    resolve: async (coin: string) => ({ coin, dex: coin.includes(":") ? coin.split(":")[0] : "", assetId: 3, szDecimals: 4, maxLeverage: 20 }),
    l2Book: async () => book,
    mid: async () => 100,
    dexNames: async () => ["xyz"],
  } as unknown as HlMarkets;

  it("closes every open position (all dexes) with an opposite-side reduce-only IOC, even below the $10 minimum", async () => {
    const info = vi.fn(async (_url: string, body: any) => ({
      assetPositions: body.dex === "xyz"
        ? [{ position: { coin: "xyz:NVDA", szi: "-0.05", entryPx: "130", positionValue: "6.5", unrealizedPnl: "0" } }]
        : [{ position: { coin: "BTC", szi: "0.0002", entryPx: "100", positionValue: "0.02", unrealizedPnl: "0" } }],
    }));
    const orders: any[] = [];
    const spy = vi.spyOn(ExchangeClient.prototype, "order").mockImplementation(async (p: any) => {
      orders.push(p);
      return { status: "ok", response: { type: "order", data: { statuses: [{ filled: { totalSz: p.orders[0].s, avgPx: "100", oid: orders.length } }] } } } as any;
    });
    const a = new HyperliquidAdapter({ paperMarkets: markets, liveMarkets: markets, network: "testnet", now: () => NOW, infoFetch: info });
    const r = await a.closeAll({ owner: account.address, signer: evm });
    spy.mockRestore();
    expect(r.map((x) => [x.productId, x.status])).toEqual([["BTC", "closed"], ["xyz:NVDA", "closed"]]);
    const btc = orders.find((o) => o.orders[0].s === "0.0002").orders[0];
    expect(btc).toMatchObject({ b: false, r: true, t: { limit: { tif: "Ioc" } } }); // long → sell
    const nvda = orders.find((o) => o.orders[0].s === "0.05").orders[0];
    expect(nvda).toMatchObject({ b: true, r: true }); // short → buy
    expect(Number(nvda.p)).toBeGreaterThan(101); // above the ask to fill
  });
});

describe("JupiterSwapAdapter.closeAll", () => {
  it("sells every verified non-USDC token back to USDC", async () => {
    const urls: string[] = [];
    const executed: any[] = [];
    const http: JupiterHttp = {
      get: async (url: string) => {
        urls.push(url);
        if (url.includes("/tokens/")) return [{ id: "TSLAxMint", symbol: "TSLAx", decimals: 8, isVerified: true, tags: ["stocks", "xstocks"] }];
        if (url.includes("/swap/v2/order")) return { requestId: "r1", transaction: "TX", inAmount: "2776000", outAmount: "990000", feeBps: 10 };
        return {};
      },
      post: async (url: string, body: unknown) => { executed.push(body); return { status: "Success", signature: "SELLSIG", totalOutputAmount: "990000" }; },
    };
    const client = new JupiterClient("k", "https://api.jup.ag", http);
    const holdings = vi.fn(async () => [{ mint: "TSLAxMint", raw: "2776000" }, { mint: "USDCmint", raw: "7000000" }, { mint: "RandomMemeMint", raw: "5" }]);
    const a = new JupiterSwapAdapter({ client, tokens: new TokenRegistry(client), owner: "SolOwner", quoteMint: "USDCmint", now: () => NOW, holdings });
    const r = await a.closeAll({ owner: "SolOwner", signer: sol });
    expect(r).toEqual([{ rail: "jupiter-swap", productId: "TSLAxMint", status: "closed", ref: "SELLSIG" }]);
    const order = new URL(urls.find((u) => u.includes("/swap/v2/order"))!);
    expect(Object.fromEntries(order.searchParams)).toMatchObject({ inputMint: "TSLAxMint", outputMint: "USDCmint", amount: "2776000", taker: "SolOwner" });
    expect(executed).toEqual([{ signedTransaction: "SIGNED(TX)", requestId: "r1" }]);
  });
});

describe("JupiterSwapAdapter.closeAll onlyMints (stablecoin sweep)", () => {
  it("converts only the listed mints (JupUSD) and leaves other holdings alone", async () => {
    const orders: string[] = [];
    const http: JupiterHttp = {
      get: async (url: string) => {
        if (url.includes("/tokens/")) {
          const q = new URL(url).searchParams.get("query");
          return [{ id: q, symbol: q === "JupUSDmint" ? "JupUSD" : "TSLAx", decimals: 6, isVerified: true, tags: q === "JupUSDmint" ? ["verified"] : ["stocks", "xstocks"] }];
        }
        if (url.includes("/swap/v2/order")) { orders.push(new URL(url).searchParams.get("inputMint")!); return { requestId: "r", transaction: "TX", inAmount: "1", outAmount: "1", feeBps: 0 }; }
        return {};
      },
      post: async () => ({ status: "Success", signature: "S" }),
    };
    const client = new JupiterClient("k", "https://api.jup.ag", http);
    const holdings = async () => [{ mint: "JupUSDmint", raw: "5273750" }, { mint: "TSLAxMint", raw: "389995" }];
    const a = new JupiterSwapAdapter({ client, tokens: new TokenRegistry(client), owner: "SolOwner", quoteMint: "USDCmint", now: () => NOW, holdings });
    const r = await a.closeAll({ owner: "SolOwner", signer: sol }, { onlyMints: ["JupUSDmint"] });
    expect(orders).toEqual(["JupUSDmint"]);
    expect(r.map((x) => x.productId)).toEqual(["JupUSDmint"]);
  });
});

describe("JupiterPredictionAdapter.closeAll", () => {
  it("sells each open position via DELETE /positions/{pubkey} → sign → /execute", async () => {
    const deleted: any[] = [];
    const executed: any[] = [];
    const http: JupiterHttp = {
      get: async (url: string) => (url.includes("/positions") ? { data: [
        { pubkey: "POS1", marketId: "POLY-1", isYes: true, contractsDecimal: "17.6", claimed: false, markPriceUsd: "300000", avgPriceUsd: "310000", pnlUsd: "0" },
        { pubkey: "POS2", marketId: "POLY-2", isYes: false, contractsDecimal: "0", claimed: false, markPriceUsd: null, avgPriceUsd: "0", pnlUsd: "0" },
      ] } : {}),
      post: async (_url: string, body: unknown) => { executed.push(body); return { status: "Success", signature: "SELLP", error: null }; },
    };
    const client = new JupiterClient("k", "https://api.jup.ag", http);
    client.delete = vi.fn(async (path: string, body: unknown) => { deleted.push({ path, body }); return { transaction: "SELLTX", execution: { context: { type: "create_order" } } }; }) as any;
    const a = new JupiterPredictionAdapter({ client, owner: "SolOwner", now: () => NOW });
    const r = await a.closeAll({ owner: "SolOwner", signer: sol });
    expect(deleted).toEqual([{ path: "/prediction/v1/positions/POS1", body: { ownerPubkey: "SolOwner" } }]);
    expect(executed).toEqual([{ signedTransaction: "SIGNED(SELLTX)", context: { type: "create_order" } }]);
    expect(r).toEqual([{ rail: "jupiter-prediction", productId: "POLY-1:yes", status: "submitted", ref: "SELLP" }]);
  });
});

describe("POST /v1/positions/close + GET /v1/live/positions", () => {
  const auth = async (req: Request) => (req.headers.get("authorization") === "Bearer alice" ? { userId: "alice" } : null);
  const mk = (liveEnabled: boolean) => {
    const closeHl = vi.fn(async (ctx: any) => [{ rail: "hyperliquid", productId: "BTC", status: "closed", ref: ctx.owner }]);
    const closeSol = vi.fn(async (ctx: any) => [{ rail: "jupiter-swap", productId: "M", status: "closed", ref: ctx.owner }]);
    const base = (rail: any, closeAll: any, pos: any[]): RailAdapter =>
      ({ rail, quote: vi.fn(), buildTx: vi.fn(), simulateFill: vi.fn(), submit: vi.fn(), status: vi.fn(), markPrice: vi.fn(), positions: vi.fn(async () => pos), closeAll }) as any;
    const adapters = [base("hyperliquid", closeHl, [{ productId: "BTC", size: 0.0002 }]), base("jupiter-swap", closeSol, [{ productId: "M", size: 1 }])];
    const dir = mkdtempSync(join(tmpdir(), "cl-"));
    const app = createApp({
      adapters, auth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)),
      funding: { addressesFor: async () => ({ evm: "0xEVM", sol: "SolAddr" }), balances: async () => ({ hypercore: 0, solana: 0 }), fees: async () => ({ toHyperCoreUsd: 0.3, toSolanaUsd: 0.5, minTransferUsd: 1 }) },
      live: { enabled: liveEnabled, quoteStore: new QuoteStore(), maxDriftBps: 100, signersFor: async () => ({ evm, solana: sol }) as any, adaptersFor: async () => adapters },
    });
    return { app, closeHl, closeSol };
  };
  const req = (app: any, method: string, p: string) => app.request(p, { method, headers: { authorization: "Bearer alice", "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });

  it("close is live-gated", async () => {
    const { app, closeHl } = mk(false);
    expect((await req(app, "POST", "/v1/positions/close")).status).toBe(409);
    expect(closeHl).not.toHaveBeenCalled();
  });

  it("close routes each rail to the right owner + signer and returns every result", async () => {
    const { app, closeHl, closeSol } = mk(true);
    const j = await (await req(app, "POST", "/v1/positions/close")).json();
    expect(closeHl).toHaveBeenCalledWith({ owner: "0xEVM", signer: evm });
    expect(closeSol).toHaveBeenCalledWith({ owner: "SolAddr", signer: sol });
    expect(j.results).toEqual([
      { rail: "hyperliquid", productId: "BTC", status: "closed", ref: "0xEVM" },
      { rail: "jupiter-swap", productId: "M", status: "closed", ref: "SolAddr" },
    ]);
  });

  it("after a prediction sell is submitted, waits for the position to clear then sweeps JupUSD proceeds to USDC", async () => {
    const swapClose = vi.fn(async (_ctx: any, opts?: any) => (opts?.onlyMints ? [{ rail: "jupiter-swap", productId: opts.onlyMints[0], status: "closed", ref: "SWEEP" }] : []));
    let checks = 0; // first check after the sell: still open; second: cleared by the keeper
    const predPositions = () => (checks++ === 0 ? [{ productId: "POLY-1:yes", size: 18 }] : []);
    const predClose = vi.fn(async () => [{ rail: "jupiter-prediction", productId: "POLY-1:yes", status: "submitted", ref: "P" }]);
    const mkA = (rail: any, closeAll: any, positions: () => any[]): RailAdapter =>
      ({ rail, quote: vi.fn(), buildTx: vi.fn(), simulateFill: vi.fn(), submit: vi.fn(), status: vi.fn(), markPrice: vi.fn(), positions: vi.fn(async () => positions()), closeAll }) as any;
    const adapters = [mkA("jupiter-prediction", predClose, predPositions), mkA("jupiter-swap", swapClose, () => [])];
    const dir = mkdtempSync(join(tmpdir(), "cl-"));
    const app = createApp({
      adapters, auth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), sleep: async () => {},
      funding: { addressesFor: async () => ({ evm: "0xEVM", sol: "SolAddr" }), balances: async () => ({ hypercore: 0, solana: 0 }), fees: async () => ({ toHyperCoreUsd: 0.3, toSolanaUsd: 0.5, minTransferUsd: 1 }) },
      live: { enabled: true, quoteStore: new QuoteStore(), maxDriftBps: 100, signersFor: async () => ({ evm, solana: sol }) as any, adaptersFor: async () => adapters },
      stableSweepMints: ["JupUSDmint"],
    });
    const j = await (await req(app, "POST", "/v1/positions/close")).json();
    expect(swapClose).toHaveBeenLastCalledWith({ owner: "SolAddr", signer: sol }, { onlyMints: ["JupUSDmint"] });
    expect(j.results.at(-1)).toMatchObject({ rail: "jupiter-swap", productId: "JupUSDmint", status: "closed" });
  });

  it("live positions are readable without live mode", async () => {
    const j = await (await req(mk(false).app, "GET", "/v1/live/positions")).json();
    expect(j.positions.map((p: any) => p.productId)).toEqual(["BTC", "M"]);
  });
});

describe("review fixes (close-all robustness)", () => {
  const book: HlBook = { bids: [{ px: 99, sz: 5 }], asks: [{ px: 101, sz: 5 }], time: NOW };
  const markets = {
    network: "testnet",
    resolve: async (coin: string) => ({ coin, dex: coin.includes(":") ? coin.split(":")[0] : "", assetId: 3, szDecimals: 4, maxLeverage: 20 }),
    l2Book: async () => book,
    mid: async () => 100,
    dexNames: async () => ["xyz"],
  } as unknown as HlMarkets;
  const auth = async (req: Request) => (req.headers.get("authorization") === "Bearer alice" ? { userId: "alice" } : null);
  const mkA = (rail: any, closeAll: any, positions: () => any[] = () => []): RailAdapter =>
    ({ rail, quote: vi.fn(), buildTx: vi.fn(), simulateFill: vi.fn(), submit: vi.fn(), status: vi.fn(), markPrice: vi.fn(), positions: vi.fn(async () => positions()), closeAll }) as any;
  const mkApp = (adapters: RailAdapter[]) => {
    const dir = mkdtempSync(join(tmpdir(), "cl-"));
    return createApp({
      adapters, auth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), sleep: async () => {},
      funding: { addressesFor: async () => ({ evm: "0xEVM", sol: "SolAddr" }), balances: async () => ({ hypercore: 0, solana: 0 }), fees: async () => ({ toHyperCoreUsd: 0.3, toSolanaUsd: 0.5, minTransferUsd: 1 }) },
      live: { enabled: true, quoteStore: new QuoteStore(), maxDriftBps: 100, signersFor: async () => ({ evm, solana: sol }) as any, adaptersFor: async () => adapters },
      stableSweepMints: ["JupUSDmint"],
    });
  };
  const close = (app: any) => app.request("/v1/positions/close", { method: "POST", headers: { authorization: "Bearer alice", "content-type": "application/json" }, body: "{}" });

  it("one rail throwing doesn't abort the other rails; it's reported as unknown", async () => {
    const hl = mkA("hyperliquid", vi.fn(async () => { throw new Error("429 too many requests"); }));
    const swap = mkA("jupiter-swap", vi.fn(async () => [{ rail: "jupiter-swap", productId: "M", status: "closed", ref: "S" }]));
    const res = await close(mkApp([hl, swap]));
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.results).toEqual([
      { rail: "hyperliquid", productId: "*", status: "unknown", reason: expect.stringMatching(/429/) },
      { rail: "jupiter-swap", productId: "M", status: "closed", ref: "S" },
    ]);
  });

  it("a second close for the same user while one is running → 409 close_in_progress", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const hl = mkA("hyperliquid", vi.fn(async () => { await gate; return []; }));
    const app = mkApp([hl]);
    const first = close(app);
    await new Promise((r) => setTimeout(r, 5));
    const second = await close(app);
    expect(second.status).toBe(409);
    expect((await second.json()).error.code).toBe("close_in_progress");
    release();
    expect((await first).status).toBe(200);
    expect((await close(app)).status).toBe(200); // lock released
  });

  it("HL closeAll: a failing dex read is reported, other dexes still close", async () => {
    const info = vi.fn(async (_url: string, body: any) => {
      if (body.dex === "xyz") throw new Error("429");
      return { assetPositions: [{ position: { coin: "BTC", szi: "0.0002" } }] };
    });
    const spy = vi.spyOn(ExchangeClient.prototype, "order").mockImplementation(async (p: any) =>
      ({ status: "ok", response: { type: "order", data: { statuses: [{ filled: { totalSz: p.orders[0].s, avgPx: "100", oid: 1 } }] } } }) as any);
    const a = new HyperliquidAdapter({ paperMarkets: markets, liveMarkets: markets, network: "testnet", now: () => NOW, infoFetch: info });
    const r = await a.closeAll({ owner: account.address, signer: evm });
    spy.mockRestore();
    expect(r).toEqual([
      expect.objectContaining({ productId: "BTC", status: "closed" }),
      { rail: "hyperliquid", productId: "xyz:*", status: "unknown", reason: expect.stringMatching(/429/) },
    ]);
  });

  it("HL positions() on a fresh adapter includes HIP-3 dex positions", async () => {
    const info = vi.fn(async (_url: string, body: any) => ({
      assetPositions: body.dex === "xyz" ? [{ position: { coin: "xyz:NVDA", szi: "-0.05", entryPx: "130", positionValue: "6.5", unrealizedPnl: "0" } }] : [],
    }));
    const a = new HyperliquidAdapter({ paperMarkets: markets, liveMarkets: markets, network: "testnet", now: () => NOW, infoFetch: info });
    expect((await a.positions(account.address)).map((p) => p.productId)).toEqual(["xyz:NVDA"]);
  });

  // HL answers from Tokyo; from our Amsterdam server one dex read is ~250 ms, so 11 dexes in sequence took ~3 s.
  it("HL positions() reads every dex at the same time, not one after another", async () => {
    const many = { ...markets, dexNames: async () => ["xyz", "io", "para", "flx", "km"] } as unknown as HlMarkets;
    let inFlight = 0, peak = 0;
    const info = vi.fn(async (_url: string, body: any) => {
      inFlight++; peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return { assetPositions: body.dex === "para" ? [{ position: { coin: "para:MELI", szi: "1", entryPx: "2000", positionValue: "2000", unrealizedPnl: "0" } }] : [] };
    });
    const a = new HyperliquidAdapter({ paperMarkets: many, liveMarkets: many, network: "testnet", now: () => NOW, infoFetch: info });
    expect((await a.positions(account.address)).map((p) => p.productId)).toEqual(["para:MELI"]);
    expect(info).toHaveBeenCalledTimes(6);
    expect(peak).toBe(6);
  });

  const predHttp = (positions: unknown[], execute: () => unknown): JupiterHttp => ({
    get: async (url: string) => (url.includes("/positions") ? { data: positions } : {}),
    post: async () => execute(),
  });
  const POS = { pubkey: "POS1", marketId: "POLY-1", isYes: true, contractsDecimal: "17.6", claimed: false, markPriceUsd: "300000", avgPriceUsd: "310000", pnlUsd: "0" };

  it("prediction positions() hides sold (size 0) and claimed positions so the sweep can see them clear", async () => {
    const client = new JupiterClient("k", "https://api.jup.ag", predHttp([
      POS,
      { ...POS, pubkey: "P2", marketId: "POLY-2", contractsDecimal: "0", markPriceUsd: null },
      { ...POS, pubkey: "P3", marketId: "POLY-3", claimed: true },
    ], () => ({})));
    const a = new JupiterPredictionAdapter({ client, owner: "SolOwner", now: () => NOW });
    expect((await a.positions("SolOwner")).map((p) => p.productId)).toEqual(["POLY-1:yes"]);
  });

  it("prediction closeAll: a malformed record doesn't stop the valid ones; non-Success/non-Failed execute → unknown", async () => {
    const client = new JupiterClient("k", "https://api.jup.ag", predHttp([{ garbage: true }, POS], () => ({ status: "Pending?" })));
    client.delete = vi.fn(async () => ({ transaction: "SELLTX", execution: { context: {} } })) as any;
    const a = new JupiterPredictionAdapter({ client, owner: "SolOwner", now: () => NOW });
    const r = await a.closeAll({ owner: "SolOwner", signer: sol });
    expect(r).toEqual([expect.objectContaining({ productId: "POLY-1:yes", status: "unknown" })]);
  });

  it("swap closeAll: token lookup failure (not 'unverified') is reported, not silently skipped; odd execute status → unknown", async () => {
    const http: JupiterHttp = {
      get: async (url: string) => {
        if (url.includes("/tokens/")) {
          const q = new URL(url).searchParams.get("query");
          if (q === "FlakyMint") throw new Error("fetch failed");
          return [{ id: q, symbol: "TSLAx", decimals: 8, isVerified: true, tags: ["stocks", "xstocks"] }];
        }
        if (url.includes("/swap/v2/order")) return { requestId: "r", transaction: "TX", inAmount: "1", outAmount: "1", feeBps: 0 };
        return {};
      },
      post: async () => ({ signature: "S" }), // no status field
    };
    const client = new JupiterClient("k", "https://api.jup.ag", http);
    const a = new JupiterSwapAdapter({ client, tokens: new TokenRegistry(client), owner: "SolOwner", quoteMint: "USDCmint", now: () => NOW,
      holdings: async () => [{ mint: "FlakyMint", raw: "5" }, { mint: "TSLAxMint", raw: "7" }] });
    const r = await a.closeAll({ owner: "SolOwner", signer: sol });
    expect(r).toEqual([
      { rail: "jupiter-swap", productId: "FlakyMint", status: "unknown", reason: expect.stringMatching(/token lookup failed/) },
      expect.objectContaining({ productId: "TSLAxMint", status: "unknown", ref: "S" }),
    ]);
  });
});
