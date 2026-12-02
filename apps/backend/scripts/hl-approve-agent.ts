/**
 * Approves a fresh API ("agent") wallet for the dev main wallet on HL_NETWORK.
 * The agent can trade but cannot withdraw. Run once per network (approvals are not shared).
 *
 *   npx tsx scripts/hl-approve-agent.ts
 */
import { ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { scriptEnv, upsertDevWallet } from "./_env.js";

const env = scriptEnv();
const network = env.HL_NETWORK;
const mainKey = env.DEV_EVM_PRIVATE_KEY as `0x${string}` | undefined;
if (!mainKey) throw new Error("DEV_EVM_PRIVATE_KEY missing (.env.devwallets)");
const keyVar = network === "mainnet" ? "DEV_HL_AGENT_PRIVATE_KEY_MAINNET" : "DEV_HL_AGENT_PRIVATE_KEY";
const addrVar = network === "mainnet" ? "DEV_HL_AGENT_ADDRESS_MAINNET" : "DEV_HL_AGENT_ADDRESS";
if (env[keyVar]) throw new Error(`${keyVar} already exists; delete it from .env.devwallets to rotate`);

const main = privateKeyToAccount(mainKey);
const agentKey = generatePrivateKey();
const agent = privateKeyToAccount(agentKey);
const validUntil = Date.now() + 30 * 24 * 3600 * 1000;

const client = new ExchangeClient({ transport: new HttpTransport({ isTestnet: network === "testnet" }), wallet: main });
await client.approveAgent({ agentAddress: agent.address, agentName: `dev-agent valid_until ${validUntil}` });

upsertDevWallet(keyVar, agentKey);
upsertDevWallet(addrVar, agent.address);
console.log(`approved agent ${agent.address} for ${main.address} on ${network} (valid 30 days)`);
