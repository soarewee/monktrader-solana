/**
 * Zero-cost end-to-end proof of Privy server signing under our policies.
 *  EVM:    Privy server wallet (owner = our key quorum, EVM policy) becomes an HL TESTNET agent of the
 *          dev account → $11 BTC IOC open + reduce-only close through the real Executor.
 *          Then a user-signed HL action (withdraw domain) must be REFUSED by the policy.
 *  Solana: Privy server wallet (Solana policy) signs a CCTP burn on a Surfpool mainnet fork → lands.
 *          A Memo-program tx must be REFUSED (not allowlisted).
 *
 *   surfpool start --rpc-url $HELIUS_RPC_URL --no-tui --port 8899 &
 *   HL_NETWORK=testnet ALLOW_LIVE_TRADING=true npx tsx scripts/privy-e2e.ts
 */
import { ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import {
  AccountRole, appendTransactionMessageInstruction, compileTransaction, createSolanaRpc, createTransactionMessage,
  getBase64EncodedWireTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Address,
} from "@solana/kit";
import { privateKeyToAccount } from "viem/accounts";
import type { ExecutableLeg } from "../src/domain/types.js";
import { Executor } from "../src/engine/executor.js";
import { CCTP } from "../src/funding/cctp/constants.js";
import { buildSolanaToHyperCoreTx } from "../src/funding/cctp/solanaBurn.js";
import { associatedTokenAddress } from "../src/funding/solanaAta.js";
import { privyFromEnv } from "../src/privy/client.js";
import { SOLANA_BASE_PROGRAMS } from "../src/privy/policies.js";
import { HyperliquidAdapter } from "../src/rails/hyperliquid/adapter.js";
import { HlMarkets } from "../src/rails/hyperliquid/markets.js";
import { PrivyEvmSigner, PrivySolanaSigner } from "../src/signers/privy.js";
import { appendEnvKey, scriptEnv } from "./_env.js";

const env = scriptEnv();
if (env.HL_NETWORK !== "testnet" || !env.ALLOW_LIVE_TRADING) throw new Error("refusing: needs HL_NETWORK=testnet ALLOW_LIVE_TRADING=true");
const authKey = env.PRIVY_AUTH_PRIVATE_KEY!;
const signerId = env.PRIVY_SIGNER_ID!;
if (!authKey || !signerId) throw new Error("run scripts/privy-setup.ts first");
const privy = privyFromEnv(env);
const results: Record<string, string> = {};

// ---------- EVM ----------
let evmId = env.PRIVY_E2E_EVM_WALLET_ID;
let evmAddr = env.PRIVY_E2E_EVM_WALLET_ADDRESS;
if (!evmId) {
  const w = await privy.wallets().create({ chain_type: "ethereum", owner_id: signerId, policy_ids: [env.PRIVY_POLICY_ID_EVM!] });
  evmId = w.id; evmAddr = w.address;
  appendEnvKey(".env", "PRIVY_E2E_EVM_WALLET_ID", evmId);
  appendEnvKey(".env", "PRIVY_E2E_EVM_WALLET_ADDRESS", evmAddr);
  // Dev main account (local key, user-signed action) approves the Privy wallet as a testnet agent.
  const main = new ExchangeClient({ transport: new HttpTransport({ isTestnet: true }), wallet: privateKeyToAccount(env.DEV_EVM_PRIVATE_KEY as `0x${string}`) });
  await main.approveAgent({ agentAddress: evmAddr as `0x${string}`, agentName: `privy-e2e valid_until ${Date.now() + 7 * 86400_000}` });
}
const evmSigner = new PrivyEvmSigner(privy, { walletId: evmId, address: evmAddr!, authKey });
const markets = new HlMarkets("testnet");
const hl = new HyperliquidAdapter({ paperMarkets: markets, liveMarkets: markets, network: "testnet", maxSlippageBps: 100 });
const ex = new Executor([hl], { mode: "live", allowLive: true, signers: { evm: evmSigner } });
const leg = (side: "long" | "short", id: string): ExecutableLeg => ({
  id, entity: "Bitcoin", productId: "BTC", rail: "hyperliquid", assetClass: "crypto", side, weight: 1, sources: ["privy-e2e"], notionalUsd: 11,
});
const open = await ex.executeLeg(leg("long", "privy-open"));
results.hlOpen = open.fill ? `${open.fill.status} ${open.fill.filledSize}@${open.fill.avgPrice}` : `ERROR ${open.error}`;
if (open.fill?.status === "filled" || open.fill?.status === "partial") {
  const closeLeg = leg("short", "privy-close");
  const q = await hl.quote({ ...closeLeg, notionalUsd: Math.max(11, open.fill.filledSize * open.fill.avgPrice) });
  const prepared = await hl.buildTx(closeLeg, { ...q, venueData: { ...(q.venueData as object), size: open.fill.filledSize } });
  (prepared.payload as any).orders[0].r = true;
  const close = await hl.submit(prepared, evmSigner);
  results.hlClose = `${close.status} ${close.filledSize}@${close.avgPrice}${close.reason ? " " + close.reason : ""}`;
}

// Policy must refuse user-signed HL actions (HyperliquidSignTransaction domain, e.g. withdraw).
try {
  await (evmSigner.wallet as any).signTypedData({
    domain: { name: "HyperliquidSignTransaction", version: "1", chainId: 421614, verifyingContract: "0x0000000000000000000000000000000000000000" },
    types: { "HyperliquidTransaction:Withdraw": [{ name: "hyperliquidChain", type: "string" }, { name: "destination", type: "string" }, { name: "amount", type: "string" }, { name: "time", type: "uint64" }] },
    primaryType: "HyperliquidTransaction:Withdraw",
    message: { hyperliquidChain: "Testnet", destination: evmAddr, amount: "1", time: BigInt(Date.now()) },
  });
  results.evmPolicyDeniesWithdraw = "FAIL — withdraw signature was produced";
} catch (e) {
  results.evmPolicyDeniesWithdraw = `ok (refused: ${(e as Error).message.slice(0, 120)})`;
}

// Bypass attempt from the review: user-signed action with signatureChainId = 1337 matches the domain
// rules; the Agent message condition must still refuse it.
try {
  await (evmSigner.wallet as any).signTypedData({
    domain: { name: "HyperliquidSignTransaction", version: "1", chainId: 1337, verifyingContract: "0x0000000000000000000000000000000000000000" },
    types: { "HyperliquidTransaction:Withdraw": [{ name: "hyperliquidChain", type: "string" }, { name: "destination", type: "string" }, { name: "amount", type: "string" }, { name: "time", type: "uint64" }] },
    primaryType: "HyperliquidTransaction:Withdraw",
    message: { hyperliquidChain: "Testnet", destination: evmAddr, amount: "1", time: BigInt(Date.now()) },
  });
  results.evmPolicyDeniesWithdrawChainId1337 = "FAIL — withdraw signature was produced";
} catch (e) {
  results.evmPolicyDeniesWithdrawChainId1337 = `ok (refused: ${(e as Error).message.slice(0, 90)})`;
}

// ---------- Solana ----------
let solId = env.PRIVY_E2E_SOL_WALLET_ID;
let solAddr = env.PRIVY_E2E_SOL_WALLET_ADDRESS;
if (!solId) {
  const w = await privy.wallets().create({ chain_type: "solana", owner_id: signerId, policy_ids: [env.PRIVY_POLICY_ID_SOLANA!] });
  solId = w.id; solAddr = w.address;
  appendEnvKey(".env", "PRIVY_E2E_SOL_WALLET_ID", solId);
  appendEnvKey(".env", "PRIVY_E2E_SOL_WALLET_ADDRESS", solAddr);
}
const solSigner = new PrivySolanaSigner(privy, { walletId: solId, address: solAddr!, authKey, guard: { allowedPrograms: SOLANA_BASE_PROGRAMS, hyperCoreRecipient: env.DEV_EVM_ADDRESS! } });
const url = process.env.SURFPOOL_URL ?? "http://127.0.0.1:8899";
const rpc = createSolanaRpc(url);
const call = async (method: string, params: unknown[]) =>
  (await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()) as any;
const usdc = CCTP.solana.usdcMint.mainnet;
await call("surfnet_setAccount", [solAddr, { lamports: 2_000_000_000 }]);
await call("surfnet_setTokenAccount", [solAddr, usdc, { amount: 20_000_000 }]);
const ata = await associatedTokenAddress(solAddr!, usdc);
const bal = async () => Number((await rpc.getTokenAccountBalance(ata as never).send()).value.amount);
const before = await bal();
const { value: bh } = await rpc.getLatestBlockhash().send();
const { txBase64 } = await buildSolanaToHyperCoreTx(
  { owner: solAddr!, amount: 5_000_000n, maxFee: 300_000n, hyperCoreRecipient: env.DEV_EVM_ADDRESS!, dex: "perps" }, bh,
);
try {
  const signed = await solSigner.signBase64(txBase64);
  const sent = await call("sendTransaction", [signed, { encoding: "base64" }]);
  await new Promise((r) => setTimeout(r, 1500));
  results.solanaCctpBurn = sent.error ? `ERROR ${JSON.stringify(sent.error).slice(0, 200)}` : `ok burned ${before - (await bal())} (sig ${String(sent.result).slice(0, 12)}…)`;
} catch (e) {
  results.solanaCctpBurn = `ERROR ${(e as Error).message.slice(0, 200)}`;
}

// Policy layer alone (no server guard): direct SOL / SPL transfers to a foreign account must be refused.
const foreign = "11111111111111111111111111111112" as Address;
const rawSign = (b64: string) => privy.wallets().solana().signTransaction(solId!, { transaction: b64, authorization_context: { authorization_private_keys: [authKey] } });
const mkTx = (ix: any) => getBase64EncodedWireTransaction(compileTransaction(pipe(
  createTransactionMessage({ version: 0 }),
  (m) => setTransactionMessageFeePayer(solAddr as Address, m),
  (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight }, m),
  (m) => appendTransactionMessageInstruction(ix, m),
)));
const sysData = new Uint8Array(12); new DataView(sysData.buffer).setUint32(0, 2, true); new DataView(sysData.buffer).setBigUint64(4, 1_000_000n, true);
const splData = new Uint8Array(9); splData[0] = 3; new DataView(splData.buffer).setBigUint64(1, 1_000_000n, true);
for (const [name, ix] of [
  ["solanaPolicyDeniesSystemTransfer", { programAddress: CCTP.solana.systemProgram as Address, accounts: [{ address: solAddr as Address, role: AccountRole.WRITABLE_SIGNER }, { address: foreign, role: AccountRole.WRITABLE }], data: sysData }],
  ["solanaPolicyDeniesSplTransfer", { programAddress: CCTP.solana.tokenProgram as Address, accounts: [{ address: ata as Address, role: AccountRole.WRITABLE }, { address: foreign, role: AccountRole.WRITABLE }, { address: solAddr as Address, role: AccountRole.READONLY_SIGNER }], data: splData }],
] as const) {
  try {
    await rawSign(mkTx(ix));
    results[name] = "FAIL — signed";
  } catch (e) {
    results[name] = `ok (refused: ${(e as Error).message.slice(0, 90)})`;
  }
}

// Policy must refuse a non-allowlisted program (Memo).
const memoIx = { programAddress: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr" as Address, accounts: [{ address: solAddr as Address, role: AccountRole.READONLY_SIGNER }], data: new TextEncoder().encode("hi") };
const memoTx = getBase64EncodedWireTransaction(compileTransaction(pipe(
  createTransactionMessage({ version: 0 }),
  (m) => setTransactionMessageFeePayer(solAddr as Address, m),
  (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight }, m),
  (m) => appendTransactionMessageInstruction(memoIx, m),
)));
try {
  await rawSign(memoTx);
  results.solanaPolicyDeniesMemo = "FAIL — memo tx was signed";
} catch (e) {
  results.solanaPolicyDeniesMemo = `ok (refused: ${(e as Error).message.slice(0, 120)})`;
}

console.log(JSON.stringify(results, null, 2));
