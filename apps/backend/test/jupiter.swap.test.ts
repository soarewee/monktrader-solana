import { describe, expect, it } from "vitest";
import type { ExecutableLeg } from "../src/domain/types.js";
import { JupiterClient, type JupiterHttp } from "../src/rails/jupiter/client.js";
import { TokenRegistry } from "../src/rails/jupiter/tokens.js";
import { jupiterSpot } from "./_venue.js";
import { HttpError } from "../src/lib/http.js";
import { QuoteRejected, RegionBlockedError, UnverifiedTokenError } from "../src/rails/errors.js";

const NOW = 1_700_000_000_000;
const USDC = "USDCmint";
const REAL = "XsRealTSLAx";
const FAKE = "FakeTSLAxpump";
const OWNER = "OwnerPubkey";

type Route = (url: string, body?: unknown) => unknown;
function http(route: Route): JupiterHttp & { urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    get: async (url: string) => (urls.push(url), route(url)),
    post: async (url: string, body: unknown) => (urls.push(url), route(url, body)),
  } as JupiterHttp & { urls: string[] };
}

const tokens = [
  { id: REAL, symbol: "TSLAx", decimals: 8, isVerified: true, usdPrice: 400, tags: ["stocks", "rwa", "verified", "xstocks"] },
  { id: "UntaggedVerified", symbol: "UNT", decimals: 6, isVerified: true },
  { id: FAKE, symbol: "TSLAx", decimals: 6 },
];

const orderOk = {
  router: "metis",
  requestId: "req-1",
  inAmount: "20000000",
  outAmount: "4975000", // 0.04975 TSLAx at 8 decimals
  priceImpact: -0.12,
  feeBps: 10,
  transaction: "BASE64TX",
};

function setup(orderResponse: unknown = orderOk, extra: Route = () => undefined) {
  const h = http((url, body) => {
    if (url.includes("/tokens/v2/search")) {
      const q = new URL(url).searchParams.get("query")!;
      return tokens.filter((t) => t.id === q || t.symbol === q);
    }
    if (url.includes("/swap/v2/order")) return orderResponse;
    if (url.includes("/price/v3")) return { [REAL]: { usdPrice: 401.5 } };
    return extra(url, body);
  });
  const client = new JupiterClient("k", "https://api.jup.ag", h);
  const adapter = jupiterSpot({ client, tokens: new TokenRegistry(client), owner: OWNER, quoteMint: USDC, now: () => NOW });
  return { h, adapter };
}

const leg = (productId = REAL): ExecutableLeg => ({
  id: "j1", entity: "Tesla", productId, rail: "spot", assetClass: "equity", side: "long", weight: 1, sources: [], notionalUsd: 20,
});

describe("JupiterSwapAdapter.quote", () => {
  it("spot score is USD per token incl. fees, and the quote names the venue", async () => {
    const q = await setup().adapter.quote(leg());
    expect(q.venue).toBe("jupiter");
    expect(((q.venueData as any).vq.score)).toBeCloseTo(20 / 0.04975, 8);
  });

  it("maps /order amounts to size, price, slippage and fee", async () => {
    const { h, adapter } = setup();
    const q = await adapter.quote(leg());
    expect(q.expectedSize).toBeCloseTo(0.04975, 10);
    expect(q.feeUsd).toBeCloseTo(0.02, 10);
    // outAmount is net of fees; price excludes fee so price·size + fee = notional (no PnL double count)
    expect(q.expectedPrice).toBeCloseTo((20 - 0.02) / 0.04975, 6);
    expect(q.expectedPrice * q.expectedSize + q.feeUsd).toBeCloseTo(20, 8);
    // priceImpact (-0.12%) includes the 10bp fee → pure slippage 2bp
    expect(q.slippageBps).toBeCloseTo(2, 6);
    expect(q.expiresAt).toBe(NOW + 20_000);
    const order = new URL(h.urls.find((u) => u.includes("/swap/v2/order"))!);
    expect(Object.fromEntries(order.searchParams)).toMatchObject({ inputMint: USDC, outputMint: REAL, amount: "20000000", taker: OWNER });
  });

  it("rejects an unverified look-alike mint", async () => {
    const { adapter } = setup();
    await expect(adapter.quote(leg(FAKE))).rejects.toBeInstanceOf(UnverifiedTokenError);
  });

  it("rejects an unknown mint", async () => {
    const { adapter } = setup();
    await expect(adapter.quote(leg("Nope"))).rejects.toBeInstanceOf(UnverifiedTokenError);
  });

  it("still quotes when the wallet is unfunded, but buildTx fails with the venue message", async () => {
    const { adapter } = setup({ ...orderOk, transaction: "", errorCode: 1, errorMessage: "Insufficient funds" });
    const l = leg();
    const q = await adapter.quote(l);
    expect(q.expectedSize).toBeGreaterThan(0);
    await expect(adapter.buildTx(l, q)).rejects.toThrow(/Insufficient funds/);
  });

  it("maps region blocks to RegionBlockedError", async () => {
    const h = http(() => {
      throw new HttpError(400, { code: "unsupported_region", message: "Trading is not available in your region" }, "u");
    });
    const client = new JupiterClient("k", "https://api.jup.ag", h);
    await expect(client.get("/swap/v2/order")).rejects.toBeInstanceOf(RegionBlockedError);
  });

  it("sends the api key header", async () => {
    let headers: Record<string, string> | undefined;
    const client = new JupiterClient("secret-key", "https://api.jup.ag", {
      get: async (_u: string, init?: { headers?: Record<string, string> }) => ((headers = init?.headers), []),
      post: async () => ({}),
    });
    await client.get("/tokens/v2/search", { query: "x" });
    expect(headers?.["x-api-key"]).toBe("secret-key");
  });
});

describe("JupiterSwapAdapter build/paper/mark", () => {
  it("buildTx returns the unsigned tx and requestId for a Solana signer", async () => {
    const { adapter } = setup();
    const l = leg();
    const tx = await adapter.buildTx(l, await adapter.quote(l));
    expect(tx.signer).toBe("solana");
    expect((tx.payload as any).tx).toEqual({ transaction: "BASE64TX", requestId: "req-1" });
  });

  it("simulateFill fills at the quote", async () => {
    const { adapter } = setup();
    const l = leg();
    const q = await adapter.quote(l);
    const f = await adapter.simulateFill(await adapter.buildTx(l, q));
    expect(f).toMatchObject({ mode: "paper", status: "filled", filledSize: q.expectedSize, avgPrice: q.expectedPrice });
  });

  it("prices asked for together go out as one Price V3 call", async () => {
    const { h, adapter } = setup();
    const [a, b, c] = await Promise.allSettled([adapter.markPrice({ productId: REAL }), adapter.markPrice({ productId: "Other" }), adapter.markPrice({ productId: REAL })]);
    expect(a).toMatchObject({ status: "fulfilled", value: 401.5 });
    expect(b.status).toBe("rejected");
    expect(c).toMatchObject({ status: "fulfilled", value: 401.5 });
    const calls = h.urls.filter((u) => u.includes("/price/v3"));
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]!).searchParams.get("ids")).toBe(`${REAL},Other`);
  });

  it("markPrice uses Price V3 and rejects when the token is missing", async () => {
    const { adapter } = setup();
    expect(await adapter.markPrice({ productId: REAL })).toBe(401.5);
    await expect(adapter.markPrice({ productId: "Other" })).rejects.toBeInstanceOf(QuoteRejected);
  });

  it("caches token lookups", async () => {
    const { h, adapter } = setup();
    await adapter.quote(leg());
    await adapter.quote(leg());
    expect(h.urls.filter((u) => u.includes("/tokens/v2/search"))).toHaveLength(1);
  });
});

describe("JupiterSwapAdapter.submit (live)", () => {
  it("live fill price excludes the fee, matching the quote convention", async () => {
    const signer = { kind: "solana" as const, address: OWNER, signBase64: async () => "SIGNED", sign: async () => "SIGNED" };
    const { adapter } = setup(orderOk, (url) =>
      url.includes("/swap/v2/execute")
        ? { status: "Success", signature: "sig1", totalInputAmount: "20000000", totalOutputAmount: "4975000" }
        : undefined,
    );
    const l = leg();
    const q = await adapter.quote(l);
    const f = await adapter.submit(await adapter.buildTx(l, q), signer);
    expect(f.status).toBe("filled");
    expect(f.feeUsd).toBeCloseTo(0.02, 10);
    expect(f.avgPrice * f.filledSize + f.feeUsd).toBeCloseTo(20, 8);
    expect(f.avgPrice).toBeCloseTo(q.expectedPrice, 8);
  });
});

describe("JupiterSwapAdapter asset-class guard", () => {
  it("rejects a verified token whose tags don't match the leg's asset class", async () => {
    const { adapter } = setup();
    await expect(adapter.quote(leg("UntaggedVerified"))).rejects.toThrow(/not an allow-listed equity/);
  });
});

describe("JupiterSwapAdapter.submit outcome classification", () => {
  async function submitWith(route: Route) {
    const signer = { kind: "solana" as const, address: OWNER, signBase64: async () => "SIGNED", sign: async () => "SIGNED" };
    const { adapter } = setup(orderOk, route);
    const l = leg();
    return adapter.submit(await adapter.buildTx(l, await adapter.quote(l)), signer);
  }
  it("timeout on /execute → unknown (signed tx may still land)", async () => {
    const f = await submitWith(() => { throw new Error("The operation was aborted due to timeout"); });
    expect(f.status).toBe("unknown");
  });
  it("HTTP 5xx on /execute → unknown", async () => {
    const f = await submitWith(() => { throw new HttpError(500, { signature: "sigX", error: "x" }, "u"); });
    expect(f.status).toBe("unknown");
    expect(f.ref).toBe("sigX");
  });
  it("HTTP 400 on /execute → rejected", async () => {
    const f = await submitWith(() => { throw new HttpError(400, { error: "invalid signed tx" }, "u"); });
    expect(f.status).toBe("rejected");
  });
});

describe("I4: live Jupiter routes restricted to Metis (policy-allowlisted program)", () => {
  it("passes excludeRouters when configured", async () => {
    const urls: string[] = [];
    const client = new JupiterClient("k", "https://api.jup.ag", {
      get: async (u: string) => (urls.push(u), u.includes("/tokens/") ? tokens.filter((x) => x.id === REAL) : orderOk),
      post: async () => ({}),
    });
    const a = jupiterSpot({ client, tokens: new TokenRegistry(client), owner: OWNER, quoteMint: USDC, now: () => NOW, excludeRouters: "jupiterz,dflow,okx" });
    await a.quote(leg());
    expect(new URL(urls.find((u) => u.includes("/swap/v2/order"))!).searchParams.get("excludeRouters")).toBe("jupiterz,dflow,okx");
  });
});

describe("Jupiter gasless routes", () => {
  it("jupiter rejects a sponsored fee payer in live build", async () => {
    const { adapter } = setup({ ...orderOk, signatureFeePayer: "gasTzr94Pmp4Gf8vknQnqxeYxdgwFjbgdJa4msYRpnB" });
    const l = leg();
    const q = await adapter.quote(l); // the price is still real (paper fills from it)
    await expect(adapter.buildTx(l, q)).rejects.toThrow(/gas sponsorship.*0\.01 SOL/);
  });
  it("a fee payer equal to the taker builds normally", async () => {
    const { adapter } = setup({ ...orderOk, signatureFeePayer: OWNER });
    const l = leg();
    await expect(adapter.buildTx(l, await adapter.quote(l))).resolves.toBeDefined();
  });
});
