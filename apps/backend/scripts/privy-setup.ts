/**
 * Creates the server signing identity in the Privy app (via API, app secret):
 *   P-256 authorization key → 1-of-1 key quorum (= signerId) → EVM + Solana policies owned by it.
 * Writes PRIVY_AUTH_PRIVATE_KEY / PRIVY_SIGNER_ID / PRIVY_POLICY_ID_EVM / PRIVY_POLICY_ID_SOLANA to .env.
 * Prints ids only. Refuses to run twice.
 *
 *   npx tsx scripts/privy-setup.ts
 */
import { generateP256KeyPair } from "@privy-io/node";
import { privyFromEnv } from "../src/privy/client.js";
import { buildEvmServerPolicy, buildSolanaServerPolicy } from "../src/privy/policies.js";
import { appendEnvKey, scriptEnv } from "./_env.js";

const env = scriptEnv();
if (env.PRIVY_SIGNER_ID) throw new Error("PRIVY_SIGNER_ID already set — setup already ran");
const privy = privyFromEnv(env);

const { privateKey, publicKey } = await generateP256KeyPair();
const quorum = await privy.keyQuorums().create({
  public_keys: [publicKey],
  authorization_threshold: 1,
  display_name: "narrative-agent server signer",
});
// Persist the key immediately so a later failure doesn't orphan the quorum.
appendEnvKey(".env", "PRIVY_AUTH_PRIVATE_KEY", privateKey);
appendEnvKey(".env", "PRIVY_SIGNER_ID", quorum.id);

const extra = (env.PRIVY_EXTRA_SOLANA_PROGRAMS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const evmPolicy = await privy.policies().create({ ...buildEvmServerPolicy(), owner_id: quorum.id });
appendEnvKey(".env", "PRIVY_POLICY_ID_EVM", evmPolicy.id);
const solPolicy = await privy.policies().create({ ...buildSolanaServerPolicy(extra), owner_id: quorum.id });
appendEnvKey(".env", "PRIVY_POLICY_ID_SOLANA", solPolicy.id);

console.log(JSON.stringify({ signerId: quorum.id, evmPolicy: evmPolicy.id, solanaPolicy: solPolicy.id }));
