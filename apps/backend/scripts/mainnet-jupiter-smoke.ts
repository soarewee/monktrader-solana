/**
 * REAL-MONEY Jupiter xStocks smoke: buy $N of a verified xStock via the live Executor, then sell it all back.
 *   I_UNDERSTAND_MAINNET=yes ALLOW_LIVE_TRADING=true npx tsx scripts/mainnet-jupiter-smoke.ts [--symbol TSLAx] [--usd 5]
 */
import type { ExecutableLeg } from "../src/domain/types.js";
import { Executor } from "../src/engine/executor.js";
import { postJson } from "../src/lib/http.js";
import { JupiterClient } from "../src/rails/jupiter/client.js";
import { JupiterSwapAdapter } from "../src/rails/jupiter/swap.js";
import { TokenRegistry } from "../src/rails/jupiter/tokens.js";
import { LocalSolanaSigner } from "../src/signers/localSolana.js";
import { scriptEnv } from "./_env.js";

const env = scriptEnv();
if (process.env.I_UNDERSTAND_MAINNET !== "yes") throw new Error("refusing: set I_UNDERSTAND_MAINNET=yes");
if (!env.ALLOW_LIVE_TRADING) throw new Error("refusing: ALLOW_LIVE_TRADING must be true");
const arg = (k: string, d: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1]! : d);
const symbol = arg("--symbol", "TSLAx");
const usd = Number(arg("--usd", "5"));
const step = async (label: string) => {
  console.log(`\n>>> ${label} — starting in 5s (Ctrl-C to abort)`);
  await new Promise((r) => setTimeout(r, 5000));
};

const signer = await LocalSolanaSigner.fromBase58(env.DEV_SOL_PRIVATE_KEY!);
const client = new JupiterClient(env.JUPITER_API_KEY);
const tokens = new TokenRegistry(client);
const match = (await tokens.searchVerified(symbol)).filter((t) => t.symbol === symbol);
if (match.length !== 1) throw new Error(`expected exactly one verified ${symbol}, got ${match.length}`);
const token = match[0]!;
const USDC = env.QUOTE_MINT_USDC;

const balance = async (mint: string) => {
  const r = await postJson<any>(env.HELIUS_RPC_URL, { jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner", params: [signer.address, { mint }, { encoding: "jsonParsed" }] });
  return (r.result?.value ?? []).reduce((s: bigint, a: any) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n);
};
console.log(`${symbol} ${token.mint} | USDC before: ${Number(await balance(USDC)) / 1e6}`);

// Buy through the same adapter + executor path as production (Metis-only routes, as in live mode).
await step(`buy $${usd} of ${symbol}`);
const adapter = new JupiterSwapAdapter({ client, tokens, owner: signer.address, quoteMint: USDC, excludeRouters: "jupiterz,dflow,okx" });
const ex = new Executor([adapter], { mode: "live", allowLive: true, signers: { solana: signer } });
const leg: ExecutableLeg = { id: "jup-smoke", entity: symbol, productId: token.mint, rail: "jupiter-swap", assetClass: "equity", side: "long", weight: 1, sources: ["smoke"], notionalUsd: usd };
const buy = await ex.executeLeg(leg);
console.log("buy:", buy.error ?? buy.fill, "router:", (buy.quote?.venueData as any)?.router);
if (buy.fill?.status !== "filled") process.exit(1);

// Sell everything back (exit path; not part of the long-only basket adapter).
await new Promise((r) => setTimeout(r, 3000));
const held = await balance(token.mint);
await step(`sell ${Number(held) / 10 ** token.decimals} ${symbol} back to USDC`);
const order = await client.get<any>("/swap/v2/order", { inputMint: token.mint, outputMint: USDC, amount: held.toString(), taker: signer.address, excludeRouters: "jupiterz,dflow,okx" });
if (!order.transaction) throw new Error(`no sell tx: ${order.errorMessage}`);
const sell = await client.post<any>("/swap/v2/execute", { signedTransaction: await signer.signBase64(order.transaction), requestId: order.requestId });
console.log("sell:", { status: sell.status, signature: sell.signature, out: Number(sell.totalOutputAmount ?? 0) / 1e6, error: sell.error });
await new Promise((r) => setTimeout(r, 3000));
console.log(`USDC after: ${Number(await balance(USDC)) / 1e6} | ${symbol} left: ${Number(await balance(token.mint)) / 10 ** token.decimals}`);
