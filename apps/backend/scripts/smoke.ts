/**
 * Live smoke run against a LOCAL server started with the dev key:
 *   AUTH_MODE=dev EXECUTION_MODE=live ALLOW_LIVE_TRADING=true npx tsx src/server.ts
 *   ALLOW_LIVE_TRADING=true npx tsx scripts/smoke.ts <rail> <productId> <usd> [--venue v] [--side short] [--asset crypto]
 *     [--outcome yes|no] [--close] [--quote-only]
 *
 * Approves and executes a one-leg basket through the API (same path as the web app), optionally closes every position,
 * and prints the venue, fill, close results and the wallet's USDC before/after. Real money: small amounts only.
 */
import { existsSync } from "node:fs";
import { walletTokenBalance } from "../src/funding/balances.js";

for (const f of [".env"]) if (existsSync(f)) process.loadEnvFile(f);
const [rail, productId, usdArg, ...rest] = process.argv.slice(2);
if (!rail || !productId || !usdArg) throw new Error("usage: smoke.ts <rail> <productId> <usd> [--venue v] [--side short] [--asset class] [--outcome yes|no] [--close] [--quote-only]");
const flag = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const has = (name: string) => rest.includes(`--${name}`);
const quoteOnly = has("quote-only");
if (!quoteOnly && process.env.ALLOW_LIVE_TRADING !== "true") throw new Error("set ALLOW_LIVE_TRADING=true to place real orders");

const API = process.env.SMOKE_API ?? `http://localhost:${process.env.PORT ?? 8787}`;
const H = { "content-type": "application/json", "x-dev-user": "smoke" };
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`${API}${path}`, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = (await r.json()) as unknown;
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(j)}`);
  return j as Record<string, unknown>;
};

const assetClass = flag("asset") ?? (rail === "earn" ? "cash" : rail === "prediction" ? "prediction" : "crypto");
const leg = {
  id: "smoke", entity: productId, productId, rail, assetClass, side: flag("side") ?? "long", weight: 1,
  ...(flag("venue") ? { venue: flag("venue") } : {}),
  ...(rail === "prediction" ? { outcome: flag("outcome") ?? "yes" } : {}),
};
const basket = { id: `smoke-${Date.now()}`, notionalUsd: Number(usdArg), legs: [leg] };
const wallet = process.env.DEV_SOL_ADDRESS!;
const usdc = () => walletTokenBalance(wallet, process.env.QUOTE_MINT_USDC ?? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", process.env.HELIUS_RPC_URL!);

const before = await usdc();
console.log(`wallet ${wallet} USDC before: ${before}`);
const quote = await call("POST", "/v1/baskets/quote", basket);
const q = (quote.legs as { quote?: { venue?: string; expectedPrice: number; expectedSize: number; feeUsd: number; alternatives?: unknown }; error?: string }[])[0]!;
console.log("quote:", JSON.stringify({ venue: q.quote?.venue, price: q.quote?.expectedPrice, size: q.quote?.expectedSize, fee: q.quote?.feeUsd, alternatives: q.quote?.alternatives, error: q.error }));
if (quoteOnly) process.exit(0);

const approved = await call("POST", "/v1/baskets/approve", basket);
const executed = await call("POST", "/v1/baskets/execute", { approvalId: approved.approvalId });
console.log("execute:", JSON.stringify(executed.results));
if (has("close")) {
  await new Promise((r) => setTimeout(r, 5_000)); // let the fill settle on-chain
  console.log("positions:", JSON.stringify((await call("GET", "/v1/live/positions")).positions));
  const closed = await call("POST", "/v1/positions/close", {});
  console.log("close:", JSON.stringify(closed.results));
  await new Promise((r) => setTimeout(r, 5_000));
}
const after = await usdc();
console.log(`USDC after: ${after} (delta ${(after - before).toFixed(6)})`);
