/**
 * Live testnet round trip through the real Executor: open an $11 BTC long, then close it.
 *
 *   HL_NETWORK=testnet ALLOW_LIVE_TRADING=true npx tsx scripts/hl-testnet-smoke.ts
 */
import type { ExecutableLeg } from "../src/domain/types.js";
import { Executor } from "../src/engine/executor.js";
import { HyperliquidAdapter } from "../src/rails/hyperliquid/adapter.js";
import { HlMarkets } from "../src/rails/hyperliquid/markets.js";
import { LocalEvmSigner } from "../src/signers/localEvm.js";
import { scriptEnv } from "./_env.js";

const env = scriptEnv();
if (env.HL_NETWORK !== "testnet") throw new Error("refusing: HL_NETWORK must be testnet");
if (!env.ALLOW_LIVE_TRADING) throw new Error("refusing: ALLOW_LIVE_TRADING must be true");
const agentKey = env.DEV_HL_AGENT_PRIVATE_KEY as `0x${string}` | undefined;
const owner = env.DEV_EVM_ADDRESS;
if (!agentKey || !owner) throw new Error("run scripts/hl-approve-agent.ts first");

// Live mode prices off the same network it trades on.
const markets = new HlMarkets("testnet");
const adapter = new HyperliquidAdapter({ paperMarkets: markets, liveMarkets: markets, network: "testnet", maxSlippageBps: 100 });
const ex = new Executor([adapter], { mode: "live", allowLive: true, signers: { evm: new LocalEvmSigner(agentKey) } });

const leg = (side: "long" | "short", id: string): ExecutableLeg => ({
  id, entity: "Bitcoin", productId: "BTC", rail: "hyperliquid", assetClass: "crypto", side, weight: 1, sources: ["smoke"], notionalUsd: 11,
});

const open = await ex.executeLeg(leg("long", "smoke-open"));
console.log("open:", open.error ?? open.fill);
if (open.fill?.status !== "filled" && open.fill?.status !== "partial") process.exit(1);

console.log("positions after open:", await adapter.positions(owner));

// Close: same size, opposite side, reduce-only.
const closeLeg = leg("short", "smoke-close");
const q = await adapter.quote({ ...closeLeg, notionalUsd: open.fill.filledSize * open.fill.avgPrice });
const prepared = await adapter.buildTx(closeLeg, { ...q, venueData: { ...(q.venueData as object), size: open.fill.filledSize } });
(prepared.payload as any).orders[0].r = true;
const close = await adapter.submit(prepared, new LocalEvmSigner(agentKey));
console.log("close:", close);
console.log("positions after close:", await adapter.positions(owner));
