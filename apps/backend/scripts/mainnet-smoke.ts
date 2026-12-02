/**
 * REAL-MONEY mainnet smoke test. Only run after the human explicitly says go.
 *   I_UNDERSTAND_MAINNET=yes HL_NETWORK=mainnet ALLOW_LIVE_TRADING=true npx tsx scripts/mainnet-smoke.ts [--cctp 5]
 *
 * (a) HL: $11 BTC long + reduce-only close via a mainnet agent wallet (approved here if missing).
 *     Cost ≈ 2 × 0.045% × $11 ≈ $0.01 + spread. Needs ≥ ~$2 margin on HyperCore (dev account has 7 USDC).
 * (b) --cctp N: burn N USDC on Solana → HyperCore (CCTP fast + forwarding ≈ $0.25). Needs N USDC + ~0.01 SOL
 *     on the dev Solana wallet (currently 0 — fund it first).
 */
import { ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import { createSolanaRpc } from "@solana/kit";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { ExecutableLeg } from "../src/domain/types.js";
import { Executor } from "../src/engine/executor.js";
import { CCTP } from "../src/funding/cctp/constants.js";
import { computeMaxFee, IrisClient } from "../src/funding/cctp/iris.js";
import { buildSolanaToHyperCoreTx } from "../src/funding/cctp/solanaBurn.js";
import { HyperliquidAdapter } from "../src/rails/hyperliquid/adapter.js";
import { HlMarkets } from "../src/rails/hyperliquid/markets.js";
import { LocalEvmSigner } from "../src/signers/localEvm.js";
import { LocalSolanaSigner } from "../src/signers/localSolana.js";
import { buildDexTransferParams, dexOf } from "../src/rails/hyperliquid/dexMargin.js";
import { getAbstraction, isUnified } from "../src/rails/hyperliquid/account.js";
import { postJson } from "../src/lib/http.js";
import { scriptEnv, upsertDevWallet } from "./_env.js";

const env = scriptEnv();
if (process.env.I_UNDERSTAND_MAINNET !== "yes") throw new Error("refusing: set I_UNDERSTAND_MAINNET=yes");
if (env.HL_NETWORK !== "mainnet") throw new Error("refusing: HL_NETWORK must be mainnet");
if (!env.ALLOW_LIVE_TRADING) throw new Error("refusing: ALLOW_LIVE_TRADING must be true");
const coinIdx = process.argv.indexOf("--coin");
const coin = coinIdx > 0 ? process.argv[coinIdx + 1]! : "BTC";
const cctpIdx = process.argv.indexOf("--cctp");
const cctpAmount = cctpIdx > 0 ? Number(process.argv[cctpIdx + 1]) : 0;

const step = async (label: string) => {
  console.log(`\n>>> ${label} — starting in 5s (Ctrl-C to abort)`);
  await new Promise((r) => setTimeout(r, 5000));
};

// (a) HL round trip
let agentKey = env.DEV_HL_AGENT_PRIVATE_KEY_MAINNET as `0x${string}` | undefined;
if (!agentKey) {
  await step("approve a mainnet agent wallet for the dev account (no funds move)");
  agentKey = generatePrivateKey();
  const main = new ExchangeClient({ transport: new HttpTransport(), wallet: privateKeyToAccount(env.DEV_EVM_PRIVATE_KEY as `0x${string}`) });
  await main.approveAgent({ agentAddress: privateKeyToAccount(agentKey).address, agentName: `dev-agent valid_until ${Date.now() + 30 * 86400_000}` });
  upsertDevWallet("DEV_HL_AGENT_PRIVATE_KEY_MAINNET", agentKey);
}
// HIP-3 dex (e.g. xyz:NVDA): standard-mode accounts need margin on that dex → move 3 USDC there (own account).
const dex = dexOf(coin);
const owner = env.DEV_EVM_ADDRESS! as `0x${string}`;
const mainClient = new ExchangeClient({ transport: new HttpTransport(), wallet: privateKeyToAccount(env.DEV_EVM_PRIVATE_KEY as `0x${string}`) });
const info = (body: object) => postJson<any>("https://api.hyperliquid.xyz/info", body);
const unified = isUnified(await getAbstraction(owner, info));
if (dex && !unified) {
  const st = await info({ type: "clearinghouseState", user: owner, dex });
  if (Number(st.withdrawable) < 3) {
    await step(`move 3 USDC main dex → ${dex} dex (same account)`);
    await mainClient.sendAsset(buildDexTransferParams(await info({ type: "spotMeta" }), { owner, fromDex: "", toDex: dex, amountUsd: 3 }));
  }
}
await step(`HL mainnet: $11 ${coin} long then reduce-only close`);
const markets = new HlMarkets("mainnet");
const hl = new HyperliquidAdapter({ paperMarkets: markets, liveMarkets: markets, network: "mainnet", maxSlippageBps: 50 });
const agent = new LocalEvmSigner(agentKey);
const ex = new Executor([hl], { mode: "live", allowLive: true, signers: { evm: agent } });
const leg = (side: "long" | "short", id: string): ExecutableLeg => ({
  id, entity: coin, productId: coin, rail: "hyperliquid", assetClass: dex ? "equity" : "crypto", side, weight: 1, sources: ["mainnet-smoke"], notionalUsd: 11,
});
const open = await ex.executeLeg(leg("long", "mainnet-open"));
console.log("open:", open.error ?? open.fill);
if (open.fill && (open.fill.status === "filled" || open.fill.status === "partial")) {
  const closeLeg = leg("short", "mainnet-close");
  const q = await hl.quote({ ...closeLeg, notionalUsd: Math.max(11, open.fill.filledSize * open.fill.avgPrice) });
  const prepared = await hl.buildTx(closeLeg, { ...q, venueData: { ...(q.venueData as object), size: open.fill.filledSize } });
  (prepared.payload as { orders: { r: boolean }[] }).orders[0]!.r = true;
  console.log("close:", await hl.submit(prepared, agent));
}
console.log("positions:", await hl.positions(env.DEV_EVM_ADDRESS!));
if (dex && !unified) {
  const st = await info({ type: "clearinghouseState", user: owner, dex });
  const back = Math.floor(Number(st.withdrawable) * 1e6) / 1e6;
  if (back > 0) {
    await step(`move ${back} USDC ${dex} dex → main dex`);
    await mainClient.sendAsset(buildDexTransferParams(await info({ type: "spotMeta" }), { owner, fromDex: dex, toDex: "", amountUsd: back }));
  }
}

// (b) optional CCTP Solana → HyperCore
if (cctpAmount > 0) {
  await step(`CCTP: burn ${cctpAmount} USDC on Solana mainnet → HyperCore perps of ${env.DEV_EVM_ADDRESS}`);
  const sol = await LocalSolanaSigner.fromBase58(env.DEV_SOL_PRIVATE_KEY!);
  const rpc = createSolanaRpc(env.HELIUS_RPC_URL);
  const amount = BigInt(Math.round(cctpAmount * 1e6));
  const maxFee = computeMaxFee(amount, await new IrisClient(CCTP.iris.mainnet).fees(5, 19, { forward: true, hyperCoreDeposit: true }));
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const { txBase64 } = await buildSolanaToHyperCoreTx({ owner: sol.address, amount, maxFee, hyperCoreRecipient: env.DEV_EVM_ADDRESS!, dex: "perps" }, bh);
  const sig = await rpc.sendTransaction((await sol.signBase64(txBase64)) as never, { encoding: "base64" }).send();
  console.log("burn sig:", sig, "— poll Iris:", `${CCTP.iris.mainnet}/v2/messages/5?transactionHash=${sig}`);
}
