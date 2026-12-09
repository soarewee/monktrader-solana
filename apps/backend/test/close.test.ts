import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { JupiterClient, type JupiterHttp } from "../src/rails/jupiter/client.js";
import { jupiterPrediction } from "./_venue.js";
import { jupiterSpot } from "./_venue.js";
import { TokenRegistry } from "../src/rails/jupiter/tokens.js";
import type { RailAdapter } from "../src/rails/RailAdapter.js";
import { createApp } from "../src/api/app.js";
import { PaperLedger } from "../src/engine/paper/ledger.js";
import { QuoteStore } from "../src/engine/quoteStore.js";

const NOW = 1_700_000_000_000;
const sol = { kind: "solana" as const, address: "SolOwner", signBase64: async (b: string) => `SIGNED(${b})`, sign: async () => "" };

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
    const a = jupiterSpot({ client, tokens: new TokenRegistry(client), owner: "SolOwner", quoteMint: "USDCmint", now: () => NOW, holdings });
    const r = await a.closeAll({ owner: "SolOwner", signer: sol });
    expect(r).toEqual([{ rail: "spot", productId: "TSLAxMint", status: "closed", ref: "SELLSIG" }]);
    const order = new URL(urls.find((u) => u.includes("/swap/v2/order"))!);
    expect(Object.fromEntries(order.searchParams)).toMatchObject({ inputMint: "TSLAxMint", outputMint: "USDCmint", amount: "2776000", taker: "SolOwner" });
    expect(executed).toEqual([{ signedTransaction: "SIGNED(TX)", requestId: "r1" }]);
  });
});

describe("spot leaves other venues' receipt tokens alone", () => {
  it("earn share tokens (jlUSDC) are neither spot positions nor sold by spot close-all", async () => {
    const http: JupiterHttp = {
      get: async (url: string) => {
        if (url.includes("/tokens/")) {
          const q = new URL(url).searchParams.get("query");
          return [{ id: q, symbol: q === "jlUSDCmint" ? "jlUSDC" : "TSLAx", decimals: 6, isVerified: true, tags: q === "jlUSDCmint" ? [] : ["stocks", "xstocks"] }];
        }
        if (url.includes("/swap/v2/order")) return { requestId: "r1", transaction: "TX", inAmount: "1", outAmount: "1", feeBps: 0 };
        if (url.includes("/price/v3")) return {};
        return {};
      },
      post: async () => ({ status: "Success", signature: "SELLSIG", totalOutputAmount: "1" }),
    };
    const client = new JupiterClient("k", "https://api.jup.ag", http);
    const holdings = vi.fn(async () => [{ mint: "TSLAxMint", raw: "100" }, { mint: "jlUSDCmint", raw: "4664672" }]);
    const a = jupiterSpot({ client, tokens: new TokenRegistry(client), owner: "SolOwner", quoteMint: "USDCmint", now: () => NOW, holdings, excludeMints: async () => new Set(["jlUSDCmint"]) });
    const r = await a.closeAll({ owner: "SolOwner", signer: sol });
    expect(r.map((x) => x.productId)).toEqual(["TSLAxMint"]);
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
    const a = jupiterSpot({ client, tokens: new TokenRegistry(client), owner: "SolOwner", quoteMint: "USDCmint", now: () => NOW, holdings });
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
    const a = jupiterPrediction({ client, owner: "SolOwner", now: () => NOW });
    const r = await a.closeAll({ owner: "SolOwner", signer: sol });
    expect(deleted).toEqual([{ path: "/prediction/v1/positions/POS1", body: { ownerPubkey: "SolOwner" } }]);
    expect(executed).toEqual([{ signedTransaction: "SIGNED(SELLTX)", context: { type: "create_order" } }]);
    expect(r).toEqual([{ rail: "prediction", productId: "POLY-1:yes", status: "submitted", ref: "SELLP" }]);
  });
});

describe("POST /v1/positions/close + GET /v1/live/positions", () => {
  const auth = async (req: Request) => (req.headers.get("authorization") === "Bearer alice" ? { userId: "alice" } : null);
  const mk = (liveEnabled: boolean) => {
    const closeHl = vi.fn(async (ctx: any) => [{ rail: "prediction", productId: "BTC", status: "closed", ref: ctx.owner }]);
    const closeSol = vi.fn(async (ctx: any) => [{ rail: "spot", productId: "M", status: "closed", ref: ctx.owner }]);
    const base = (rail: any, closeAll: any, pos: any[]): RailAdapter =>
      ({ rail, quote: vi.fn(), buildTx: vi.fn(), simulateFill: vi.fn(), submit: vi.fn(), status: vi.fn(), markPrice: vi.fn(), positions: vi.fn(async () => pos), closeAll }) as any;
    const adapters = [base("prediction", closeHl, [{ productId: "BTC", size: 0.0002 }]), base("spot", closeSol, [{ productId: "M", size: 1 }])];
    const dir = mkdtempSync(join(tmpdir(), "cl-"));
    const app = createApp({
      adapters, auth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)),
      funding: { addressesFor: async () => ({ sol: "SolAddr" }), walletUsdc: async () => 0 },
      live: { enabled: liveEnabled, quoteStore: new QuoteStore(), maxDriftBps: 100, serverSignerFor: async () => sol as any, allowedPrograms: [], adaptersFor: async () => adapters },
    });
    return { app, closeHl, closeSol };
  };
  const req = (app: any, method: string, p: string) => app.request(p, { method, headers: { authorization: "Bearer alice", "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });

  it("close is live-gated", async () => {
    const { app, closeHl } = mk(false);
    expect((await req(app, "POST", "/v1/positions/close")).status).toBe(409);
    expect(closeHl).not.toHaveBeenCalled();
  });

  it("close routes each rail to the Solana owner + signer and returns every result", async () => {
    const { app, closeHl, closeSol } = mk(true);
    const j = await (await req(app, "POST", "/v1/positions/close")).json();
    expect(closeHl).toHaveBeenCalledWith({ owner: "SolAddr", signer: sol });
    expect(closeSol).toHaveBeenCalledWith({ owner: "SolAddr", signer: sol });
    expect(j.results).toEqual([
      { rail: "prediction", productId: "BTC", status: "closed", ref: "SolAddr" },
      { rail: "spot", productId: "M", status: "closed", ref: "SolAddr" },
    ]);
  });

  it("after a prediction sell is submitted, waits for the position to clear then sweeps JupUSD proceeds to USDC", async () => {
    const swapClose = vi.fn(async (_ctx: any, opts?: any) => (opts?.onlyMints ? [{ rail: "spot", productId: opts.onlyMints[0], status: "closed", ref: "SWEEP" }] : []));
    let checks = 0; // first check after the sell: still open; second: cleared by the keeper
    const predPositions = () => (checks++ === 0 ? [{ productId: "POLY-1:yes", size: 18 }] : []);
    const predClose = vi.fn(async () => [{ rail: "prediction", productId: "POLY-1:yes", status: "submitted", ref: "P" }]);
    const mkA = (rail: any, closeAll: any, positions: () => any[]): RailAdapter =>
      ({ rail, quote: vi.fn(), buildTx: vi.fn(), simulateFill: vi.fn(), submit: vi.fn(), status: vi.fn(), markPrice: vi.fn(), positions: vi.fn(async () => positions()), closeAll }) as any;
    const adapters = [mkA("prediction", predClose, predPositions), mkA("spot", swapClose, () => [])];
    const dir = mkdtempSync(join(tmpdir(), "cl-"));
    const app = createApp({
      adapters, auth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), sleep: async () => {},
      funding: { addressesFor: async () => ({ sol: "SolAddr" }), walletUsdc: async () => 0 },
      live: { enabled: true, quoteStore: new QuoteStore(), maxDriftBps: 100, serverSignerFor: async () => sol as any, allowedPrograms: [], adaptersFor: async () => adapters },
      stableSweepMints: ["JupUSDmint"],
    });
    const j = await (await req(app, "POST", "/v1/positions/close")).json();
    expect(swapClose).toHaveBeenLastCalledWith({ owner: "SolAddr", signer: sol }, { onlyMints: ["JupUSDmint"] });
    expect(j.results.at(-1)).toMatchObject({ rail: "spot", productId: "JupUSDmint", status: "closed" });
  });

  it("live positions are readable without live mode", async () => {
    const j = await (await req(mk(false).app, "GET", "/v1/live/positions")).json();
    expect(j.positions.map((p: any) => p.productId)).toEqual(["BTC", "M"]);
  });
});

describe("review fixes (close-all robustness)", () => {
  const auth = async (req: Request) => (req.headers.get("authorization") === "Bearer alice" ? { userId: "alice" } : null);
  const mkA = (rail: any, closeAll: any, positions: () => any[] = () => []): RailAdapter =>
    ({ rail, quote: vi.fn(), buildTx: vi.fn(), simulateFill: vi.fn(), submit: vi.fn(), status: vi.fn(), markPrice: vi.fn(), positions: vi.fn(async () => positions()), closeAll }) as any;
  const mkApp = (adapters: RailAdapter[]) => {
    const dir = mkdtempSync(join(tmpdir(), "cl-"));
    return createApp({
      adapters, auth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), sleep: async () => {},
      funding: { addressesFor: async () => ({ sol: "SolAddr" }), walletUsdc: async () => 0 },
      live: { enabled: true, quoteStore: new QuoteStore(), maxDriftBps: 100, serverSignerFor: async () => sol as any, allowedPrograms: [], adaptersFor: async () => adapters },
      stableSweepMints: ["JupUSDmint"],
    });
  };
  const close = (app: any) => app.request("/v1/positions/close", { method: "POST", headers: { authorization: "Bearer alice", "content-type": "application/json" }, body: "{}" });

  it("one rail throwing doesn't abort the other rails; it's reported as unknown", async () => {
    const hl = mkA("prediction", vi.fn(async () => { throw new Error("429 too many requests"); }));
    const swap = mkA("spot", vi.fn(async () => [{ rail: "spot", productId: "M", status: "closed", ref: "S" }]));
    const res = await close(mkApp([hl, swap]));
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.results).toEqual([
      { rail: "prediction", productId: "*", status: "unknown", reason: expect.stringMatching(/429/) },
      { rail: "spot", productId: "M", status: "closed", ref: "S" },
    ]);
  });

  it("a second close for the same user while one is running → 409 close_in_progress", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const hl = mkA("prediction", vi.fn(async () => { await gate; return []; }));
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
    const a = jupiterPrediction({ client, owner: "SolOwner", now: () => NOW });
    expect((await a.positions("SolOwner")).map((p) => p.productId)).toEqual(["POLY-1:yes"]);
  });

  it("prediction closeAll: a malformed record doesn't stop the valid ones; non-Success/non-Failed execute → unknown", async () => {
    const client = new JupiterClient("k", "https://api.jup.ag", predHttp([{ garbage: true }, POS], () => ({ status: "Pending?" })));
    client.delete = vi.fn(async () => ({ transaction: "SELLTX", execution: { context: {} } })) as any;
    const a = jupiterPrediction({ client, owner: "SolOwner", now: () => NOW });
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
    const a = jupiterSpot({ client, tokens: new TokenRegistry(client), owner: "SolOwner", quoteMint: "USDCmint", now: () => NOW,
      holdings: async () => [{ mint: "FlakyMint", raw: "5" }, { mint: "TSLAxMint", raw: "7" }] });
    const r = await a.closeAll({ owner: "SolOwner", signer: sol });
    expect(r).toEqual([
      { rail: "spot", productId: "FlakyMint", status: "unknown", reason: expect.stringMatching(/token lookup failed/) },
      expect.objectContaining({ productId: "TSLAxMint", status: "unknown", ref: "S" }),
    ]);
  });
});

import { readFileSync } from "node:fs";
import { AccountRole, type Address, type Instruction } from "@solana/kit";
import { tx as compileTx } from "./_tx.js";

describe("Jupiter routes that unwrap SOL (top-level CloseAccount)", () => {
  const OWNER = "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf";
  const closeIx: Instruction = { programAddress: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as Address, accounts: [{ address: OWNER as Address, role: AccountRole.WRITABLE_SIGNER }], data: new Uint8Array([9]) };
  const swapIx: Instruction = { programAddress: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" as Address, accounts: [{ address: OWNER as Address, role: AccountRole.WRITABLE_SIGNER }], data: new Uint8Array([1]) };
  const build = JSON.parse(readFileSync(new URL("./fixtures/jupiter-build-sell.json", import.meta.url), "utf8"));
  const setup = (orderTx: string) => {
    const urls: string[] = [];
    const posts: string[] = [];
    const http: JupiterHttp = {
      get: async (url: string) => {
        urls.push(url);
        if (url.includes("/tokens/")) return [{ id: "TSLAxMint", symbol: "TSLAx", decimals: 6, isVerified: true, tags: ["stocks", "xstocks"] }];
        if (url.includes("/swap/v2/order")) return { requestId: "r1", transaction: orderTx, inAmount: "1000000", outAmount: "990000", feeBps: 0 };
        if (url.includes("/swap/v2/build")) return build;
        return {};
      },
      post: async (url: string) => (posts.push(url), { status: "Success", signature: "EXEC", totalOutputAmount: "990000", totalInputAmount: "1000000" }),
    };
    const client = new JupiterClient("k", "https://api.jup.ag", http);
    const send = vi.fn(async () => ({ status: "confirmed" as const, signature: "LANDED" }));
    const venueOpts = { client, tokens: new TokenRegistry(client), owner: OWNER, quoteMint: "USDCmint", now: () => NOW, holdings: async () => [{ mint: "TSLAxMint", raw: "1000000" }],
      send, blockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n }) };
    return { a: jupiterSpot(venueOpts), urls, posts, send };
  };
  const signer = { kind: "solana" as const, address: OWNER, signBase64: async (b: string) => b, sign: async () => "" };

  it("a sell whose /order tx closes an account is rebuilt from /build without unwrapping, and landed by us", async () => {
    const { a, urls, posts, send } = setup(compileTx([swapIx, closeIx], OWNER));
    expect(await a.closeAll!({ owner: OWNER, signer })).toEqual([{ rail: "spot", productId: "TSLAxMint", status: "closed", ref: "LANDED" }]);
    const b = new URL(urls.find((u) => u.includes("/swap/v2/build"))!);
    expect(Object.fromEntries(b.searchParams)).toMatchObject({ inputMint: "TSLAxMint", outputMint: "USDCmint", amount: "1000000", taker: OWNER, wrapAndUnwrapSol: "false" });
    expect(posts).toEqual([]); // not sent through /execute
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a plain /order tx still goes through /execute", async () => {
    const { a, urls, posts } = setup(compileTx([swapIx], OWNER));
    await a.closeAll!({ owner: OWNER, signer });
    expect(urls.some((u) => u.includes("/swap/v2/build"))).toBe(false);
    expect(posts.some((p) => p.includes("/swap/v2/execute"))).toBe(true);
  });
});
