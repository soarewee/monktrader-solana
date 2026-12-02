/**
 * One-time onboarding action for the DEV account (what the frontend asks real users to sign):
 * switch the Hyperliquid account to unified mode so one USDC balance margins every dex (incl. trade.xyz).
 *   HL_NETWORK=mainnet npx tsx scripts/hl-enable-unified.ts
 */
import { ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import { privateKeyToAccount } from "viem/accounts";
import { postJson } from "../src/lib/http.js";
import { enableUnifiedAction, getAbstraction, isUnified } from "../src/rails/hyperliquid/account.js";
import { hlInfoUrl } from "../src/rails/hyperliquid/markets.js";
import { scriptEnv } from "./_env.js";

const env = scriptEnv();
const user = env.DEV_EVM_ADDRESS!;
const info = (b: Record<string, unknown>) => postJson(hlInfoUrl(env.HL_NETWORK), b);
const before = await getAbstraction(user, info);
console.log(`${env.HL_NETWORK} ${user}: ${before}`);
if (isUnified(before)) process.exit(0);
const client = new ExchangeClient({ transport: new HttpTransport({ isTestnet: env.HL_NETWORK === "testnet" }), wallet: privateKeyToAccount(env.DEV_EVM_PRIVATE_KEY as `0x${string}`) });
await client.userSetAbstraction(enableUnifiedAction(user).params as never);
console.log(`now: ${await getAbstraction(user, info)}`);
