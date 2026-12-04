import { describe, expect, it } from "vitest";
import { backendCatalog, FX_PAIRS, type Catalog } from "../src/catalog.js";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

function fallback(): Catalog & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    listed: async () => (calls.push("listed"), [{ ticker: "LIVE", assetClass: "crypto" }]),
    products: async () => (calls.push("products"), []),
    predictions: async (q) => (calls.push(`predictions:${q}`), []),
  };
}

describe("backendCatalog", () => {
  it("reads the menu from the backend; a currency pair is on it only if we know its direction, and rates aren't listed on Solana", async () => {
    const urls: string[] = [];
    const fetch = (async (u: string) => {
      urls.push(String(u));
      return json({ listings: [
        { ticker: "NVDA", assetClass: "equity" }, { ticker: "USDJPY", assetClass: "fx" }, { ticker: "EURCHF", assetClass: "fx" }, { ticker: "10Y", assetClass: "rates" },
      ] });
    }) as typeof globalThis.fetch;
    const fb = fallback();
    expect(await backendCatalog({ backendUrl: "https://b/", fetch, fallback: fb }).listed()).toEqual([
      { ticker: "NVDA", assetClass: "equity" }, { ticker: "USDJPY", assetClass: "fx" },
    ]);
    expect(urls).toEqual(["https://b/v1/catalog/listed"]);
    expect(fb.calls).toEqual([]);
  });

  it("names a currency perp by its pair, so the user reads which way the bet goes", async () => {
    const fetch = (async () => json({ products: [
      { rail: "perp", productId: "USDJPY", venue: "phoenix", symbol: "USDJPY", name: "USDJPY perp", assetClass: "fx", kind: "perp", shortable: true, entityKey: "USDJPY", liquidityUsd: 1, volume24hUsd: 1 },
    ] })) as typeof globalThis.fetch;
    const [p] = await backendCatalog({ backendUrl: "https://b", fetch, fallback: fallback() }).products(["USDJPY"], "macro");
    expect(p).toMatchObject({ rail: "perp", productId: "USDJPY", assetClass: "fx", name: "USD/JPY perp" });
    expect(FX_PAIRS.USDJPY!.long).toMatch(/stronger yen is a short/);
  });

  it("maps backend products to agent products; a stock-wrapped fund keeps its equity class (the swap rail checks it)", async () => {
    const fetch = (async (u: string) => {
      expect(String(u)).toBe("https://b/v1/catalog/products?tickers=GLD&kind=commodity");
      return json({
        products: [
          { rail: "spot", productId: "mint-GLDx", venue: "jupiter", symbol: "GLDx", name: "Gold xStock (Solana, via Jupiter)", assetClass: "equity", kind: "spot", shortable: false, entityKey: "GLD", liquidityUsd: 400000, volume24hUsd: 1 },
          { rail: "perp", productId: "para:10Y", venue: "para", symbol: "10Y", name: "10Y perp", assetClass: "rates", kind: "perp", shortable: true, entityKey: "10Y", liquidityUsd: 1, volume24hUsd: 1 },
        ],
      });
    }) as typeof globalThis.fetch;
    const out = await backendCatalog({ backendUrl: "https://b", fetch, fallback: fallback() }).products(["GLD"], "commodity");
    expect(out).toEqual([{ rail: "spot", productId: "mint-GLDx", assetClass: "equity", symbol: "GLDx", name: "Gold xStock (Solana, via Jupiter)", kind: "spot", shortable: false, liquidityUsd: 400000 }]);
  });

  it("gives up on a hung backend and asks the venues", async () => {
    const hung = ((_u: string, init?: RequestInit) =>
      new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof globalThis.fetch;
    const fb = fallback();
    expect(await backendCatalog({ backendUrl: "https://b", fetch: hung, fallback: fb, timeoutMs: 20 }).listed()).toEqual([{ ticker: "LIVE", assetClass: "crypto" }]);
  });

  it("falls back to the live venues when the backend errors or hasn't synced yet", async () => {
    const down = (async () => json({ error: { code: "internal" } }, 500)) as typeof globalThis.fetch;
    const fb = fallback();
    const cat = backendCatalog({ backendUrl: "https://b", fetch: down, fallback: fb });
    expect(await cat.listed()).toEqual([{ ticker: "LIVE", assetClass: "crypto" }]);
    await cat.products(["NVDA"], "company");
    const empty = (async () => json({ listings: [] })) as typeof globalThis.fetch;
    await backendCatalog({ backendUrl: "https://b", fetch: empty, fallback: fb }).listed();
    expect(fb.calls).toEqual(["listed", "products", "listed"]);
  });

  it("asks the live venues when the backend finds nothing (a ticker the last sync missed, or no sync yet)", async () => {
    const fb = fallback();
    await backendCatalog({ backendUrl: "https://b", fetch: (async () => json({ products: [] })) as typeof globalThis.fetch, fallback: fb }).products(["NEWCO"], "company");
    expect(fb.calls).toEqual(["products"]);
  });

  it("prediction search stays on the live path (it needs live prices)", async () => {
    const fb = fallback();
    await backendCatalog({ backendUrl: "https://b", fetch: (async () => json({})) as typeof globalThis.fetch, fallback: fb }).predictions("fed", 3);
    expect(fb.calls).toEqual(["predictions:fed"]);
  });
});
