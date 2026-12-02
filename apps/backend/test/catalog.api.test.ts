import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import type { CatalogMarket, CatalogProduct } from "../src/catalog/normalize.js";
import { MemoryCatalogStore } from "../src/catalog/store.js";
import type { SyncOutcome } from "../src/catalog/sync.js";
import { PaperLedger } from "../src/engine/paper/ledger.js";

const NOW = Date.parse("2026-11-28T12:00:00Z");
const nvda: CatalogProduct = { rail: "perp", productId: "NVDA", venue: "phoenix", symbol: "NVDA", name: "NVDA perp", assetClass: "equity", kind: "perp", shortable: true, entityKey: "NVDA", liquidityUsd: 1e8, volume24hUsd: 1e7 };
const fed: CatalogMarket = { venue: "jupiter", marketId: "0xfed", eventTitle: "Fed", title: "Fed cuts in December?", rules: "", url: "u", closesAt: "2026-12-10T00:00:00.000Z", tags: ["Economy"], matchKeys: [], volumeUsd: 1e6, liquidityUsd: 1e4, executable: true };

async function mk(opts: { token?: string; running?: boolean } = {}) {
  const store = new MemoryCatalogStore();
  await store.upsertProducts("phoenix", [nvda], new Date(NOW - 3_600_000));
  await store.upsertMarkets("jupiter-prediction", [fed], new Date(NOW - 3_600_000));
  let runs = 0;
  const syncer = { running: opts.running ?? false, run: async (): Promise<SyncOutcome> => { runs++; return { status: "done", report: { startedAt: "", finishedAt: "", sources: [] } }; } };
  const dir = mkdtempSync(join(tmpdir(), "cat-"));
  const app = createApp({
    adapters: [], auth: async () => null, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), now: () => NOW,
    catalog: { store, syncer, ...(opts.token ? { syncToken: opts.token } : {}) },
  });
  return { app, runs: () => runs };
}

describe("catalog API (public, read-only)", () => {
  it("serves the menu, products by ticker and kind, and prediction markets without auth", async () => {
    const { app } = await mk();
    expect(await (await app.request("/v1/catalog/listed")).json()).toEqual({ listings: [{ ticker: "NVDA", assetClass: "equity", kinds: ["perp"] }] });
    const p = await (await app.request("/v1/catalog/products?tickers=nvda,AAPL&kind=company")).json();
    expect(p.products.map((x: CatalogProduct) => x.productId)).toEqual(["NVDA"]);
    const m = await (await app.request("/v1/catalog/predictions?q=fed&tags=economy&limit=5")).json();
    expect(m.markets.map((x: CatalogMarket) => x.marketId)).toEqual(["0xfed"]);
  });

  it("validates input", async () => {
    const { app } = await mk();
    expect((await app.request("/v1/catalog/products?kind=company")).status).toBe(400);
    expect((await app.request("/v1/catalog/products?tickers=NVDA&kind=planet")).status).toBe(400);
    expect((await app.request(`/v1/catalog/products?tickers=${Array(30).fill("A").join(",")}&kind=token`)).status).toBe(400);

  });

  it("snapshot is an operator export: needs the sync token", async () => {
    const { app } = await mk({ token: "s3cret" });
    expect((await app.request("/v1/catalog/snapshot")).status).toBe(401);
    const { app: noToken } = await mk();
    expect((await noToken.request("/v1/catalog/snapshot")).status).toBe(401);
  });

  it("rejects oversized prediction queries", async () => {
    const { app } = await mk();
    expect((await app.request(`/v1/catalog/predictions?q=${"a ".repeat(9)}`)).status).toBe(400);
    expect((await app.request(`/v1/catalog/predictions?q=${"x".repeat(201)}`)).status).toBe(400);
  });

  it("snapshot: what was live at a time, liquid markets only by default, paged", async () => {
    const { app } = await mk({ token: "s3cret" });
    const auth = { headers: { authorization: "Bearer s3cret" } };
    const s = await (await app.request(`/v1/catalog/snapshot?at=${new Date(NOW).toISOString()}`, auth)).json();
    expect(s.products).toHaveLength(1);
    expect(s.markets).toHaveLength(1);
    expect(s).toHaveProperty("nextCursor", null);
    const thin = await (await app.request(`/v1/catalog/snapshot?at=${new Date(NOW).toISOString()}&minVolumeUsd=5000000`, auth)).json();
    expect(thin.markets).toHaveLength(0);
  });

  it("status reports counts and whether a sync is running", async () => {
    const { app } = await mk({ running: true });
    expect(await (await app.request("/v1/catalog/status")).json()).toMatchObject({ running: true, counts: { products: { phoenix: 1 }, markets: { "jupiter-prediction": 1 } } });
  });
});

describe("POST /v1/catalog/sync", () => {
  it("is not registered without a configured token (falls behind user auth) and never starts a sync", async () => {
    const { app, runs } = await mk();
    expect((await app.request("/v1/catalog/sync", { method: "POST", headers: { authorization: "Bearer anything" } })).status).toBe(401);
    expect(runs()).toBe(0);
  });
  it("needs the bearer token, then starts a sync in the background", async () => {
    const { app, runs } = await mk({ token: "s3cret" });
    expect((await app.request("/v1/catalog/sync", { method: "POST", headers: { authorization: "Bearer nope" } })).status).toBe(401);
    const r = await app.request("/v1/catalog/sync", { method: "POST", headers: { authorization: "Bearer s3cret" } });
    expect(r.status).toBe(202);
    expect(runs()).toBe(1);
  });
  it("snapshot rejects a bad date", async () => {
    const { app } = await mk({ token: "s3cret" });
    expect((await app.request("/v1/catalog/snapshot?at=yesterday", { headers: { authorization: "Bearer s3cret" } })).status).toBe(400);
  });
  it("409 while a sync is already running", async () => {
    const { app } = await mk({ token: "s3cret", running: true });
    expect((await app.request("/v1/catalog/sync", { method: "POST", headers: { authorization: "Bearer s3cret" } })).status).toBe(409);
  });
});
