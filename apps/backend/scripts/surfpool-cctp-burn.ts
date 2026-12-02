/**
 * Zero-cost proof that our depositForBurnWithHook instruction is accepted by the real mainnet
 * CCTP v2 program, on a Surfpool mainnet fork with cheatcode balances.
 *   surfpool start --rpc-url $HELIUS_RPC_URL --no-tui --port 8899 &
 *   npx tsx scripts/surfpool-cctp-burn.ts
 */
import { createSolanaRpc, getBase64EncodedWireTransaction, getTransactionDecoder, getBase64Encoder } from "@solana/kit";
import { CCTP } from "../src/funding/cctp/constants.js";
import { computeMaxFee, IrisClient } from "../src/funding/cctp/iris.js";
import { buildSolanaToHyperCoreTx } from "../src/funding/cctp/solanaBurn.js";
import { associatedTokenAddress } from "../src/funding/solanaAta.js";
import { LocalSolanaSigner } from "../src/signers/localSolana.js";
import { scriptEnv } from "./_env.js";

const env = scriptEnv();
const url = process.env.SURFPOOL_URL ?? "http://127.0.0.1:8899";
const rpc = createSolanaRpc(url);
const call = async (method: string, params: unknown[]) =>
  (await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()) as any;

const signer = await LocalSolanaSigner.fromBase58(env.DEV_SOL_PRIVATE_KEY!);
const owner = signer.address;
const usdc = CCTP.solana.usdcMint.mainnet;
await call("surfnet_setAccount", [owner, { lamports: 2_000_000_000 }]);
await call("surfnet_setTokenAccount", [owner, usdc, { amount: 20_000_000 }]);
const ata = await associatedTokenAddress(owner, usdc);
const bal = async () => Number((await rpc.getTokenAccountBalance(ata as never).send()).value.amount);
const before = await bal();

const amount = 10_000_000n;
const fees = await new IrisClient(CCTP.iris.mainnet).fees(5, 19, { forward: true, hyperCoreDeposit: true });
const maxFee = computeMaxFee(amount, fees);
const { value: bh } = await rpc.getLatestBlockhash().send();
const { txBase64 } = await buildSolanaToHyperCoreTx(
  { owner, amount, maxFee, hyperCoreRecipient: env.DEV_EVM_ADDRESS!, dex: "perps" },
  bh,
);
const signed = await signer.signBase64(txBase64);
const sim = await call("simulateTransaction", [signed, { encoding: "base64", sigVerify: true }]);
if (sim.result?.value?.err) {
  console.log("SIMULATION FAILED", JSON.stringify(sim.result.value.err));
  console.log((sim.result.value.logs ?? []).slice(-15).join("\n"));
  process.exit(1);
}
const sent = await call("sendTransaction", [signed, { encoding: "base64" }]);
if (sent.error) { console.log("SEND FAILED", JSON.stringify(sent.error)); process.exit(1); }
await new Promise((r) => setTimeout(r, 1500));
const after = await bal();
console.log(JSON.stringify({ sig: sent.result, maxFee: maxFee.toString(), before, after, burned: before - after }));
if (before - after !== Number(amount)) process.exit(1);
