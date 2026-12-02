/**
 * REAL-MONEY: move N USDC (default 5) from the dev Solana wallet to the dev HyperCore account through the
 * RebalanceExecutor (CCTP fast + Circle forwarding), and wait for the credit.
 *   I_UNDERSTAND_MAINNET=yes HL_NETWORK=mainnet npx tsx scripts/mainnet-rebalance-smoke.ts [--usd 5]
 */
import { fetchBalances } from "../src/funding/balances.js";
import { CCTP } from "../src/funding/cctp/constants.js";
import { IrisClient } from "../src/funding/cctp/iris.js";
import { RebalanceExecutor } from "../src/funding/rebalance.js";
import { solanaSenderFromRpc } from "../src/funding/transfers.js";
import { LocalSolanaSigner } from "../src/signers/localSolana.js";
import { scriptEnv } from "./_env.js";

const env = scriptEnv();
if (process.env.I_UNDERSTAND_MAINNET !== "yes") throw new Error("refusing: set I_UNDERSTAND_MAINNET=yes");
if (env.HL_NETWORK !== "mainnet") throw new Error("refusing: HL_NETWORK must be mainnet");
const usd = Number(process.argv.includes("--usd") ? process.argv[process.argv.indexOf("--usd") + 1] : "5");
const signer = await LocalSolanaSigner.fromBase58(env.DEV_SOL_PRIVATE_KEY!);
const addresses = { evm: env.DEV_EVM_ADDRESS!, sol: signer.address };
const balances = (a: typeof addresses) => fetchBalances(a, { hlNetwork: "mainnet", solanaRpcUrl: env.HELIUS_RPC_URL, usdcMint: env.QUOTE_MINT_USDC });
const iris = new IrisClient(CCTP.iris.mainnet);
const ex = new RebalanceExecutor({
  fees: () => iris.fees(5, 19, { forward: true, hyperCoreDeposit: true }),
  sender: solanaSenderFromRpc(env.HELIUS_RPC_URL),
  transferStatus: (sig) => iris.transferStatus(sig),
  usdcMint: env.QUOTE_MINT_USDC,
  timeoutMs: 180_000,
});
console.log("before:", await balances(addresses));
console.log(`>>> moving ${usd} USDC Solana → HyperCore in 5s (Ctrl-C to abort)`);
await new Promise((r) => setTimeout(r, 5000));
const t0 = Date.now();
const outcome = await ex.run("dev", { direction: "solana->hypercore", amountUsd: usd, feeUsd: 0, reason: "smoke" }, { addresses, solanaSigner: signer });
console.log("outcome:", outcome, `(${((Date.now() - t0) / 1000).toFixed(1)}s)`);
console.log("after:", await balances(addresses));
