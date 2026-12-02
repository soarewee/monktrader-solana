/**
 * Testnet only (mock USDC): HyperCore testnet → Solana devnet via CCTP forwarding.
 *   npx tsx scripts/hl-testnet-withdraw-solana.ts [amount]
 */
import { CCTP } from "../src/funding/cctp/constants.js";
import { IrisClient } from "../src/funding/cctp/iris.js";
import { withdrawToSolana } from "../src/funding/hyperCoreWithdraw.js";
import { LocalEvmSigner } from "../src/signers/localEvm.js";
import { scriptEnv } from "./_env.js";

const env = scriptEnv();
if (env.HL_NETWORK !== "testnet") throw new Error("refusing: testnet only");
const amount = Number(process.argv[2] ?? "2");
const signer = new LocalEvmSigner(env.DEV_EVM_PRIVATE_KEY as `0x${string}`);
const res = await withdrawToSolana(signer, "testnet", {
  amountUsd: amount, solanaOwner: env.DEV_SOL_ADDRESS!, usdcMint: CCTP.solana.usdcMint.devnet, sourceDex: "spot",
});
console.log("HL response:", JSON.stringify(res));
console.log("Poll Iris sandbox for HyperEVM(19) burns from the CoreDepositWallet tx once its hash is known:", CCTP.iris.sandbox);
void IrisClient;
