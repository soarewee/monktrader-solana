/**
 * Pushes the current policy definitions (src/privy/policies.ts) to the existing Privy policies.
 * Policies are owned by our key quorum, so the update is signed with PRIVY_AUTH_PRIVATE_KEY.
 *   npx tsx scripts/privy-update-policies.ts
 */
import { privyFromEnv } from "../src/privy/client.js";
import { buildEvmServerPolicy, buildSolanaServerPolicy } from "../src/privy/policies.js";
import { scriptEnv } from "./_env.js";

const env = scriptEnv();
const key = env.PRIVY_AUTH_PRIVATE_KEY;
if (!key || !env.PRIVY_POLICY_ID_EVM || !env.PRIVY_POLICY_ID_SOLANA) throw new Error("run scripts/privy-setup.ts first");
const privy = privyFromEnv(env);
const auth = { authorization_private_keys: [key] };
const extra = (env.PRIVY_EXTRA_SOLANA_PROGRAMS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const evm = buildEvmServerPolicy({ limitlessExchanges: (process.env.LIMITLESS_EXCHANGES ?? "").split(",").map((s) => s.trim()).filter(Boolean) });
const sol = buildSolanaServerPolicy(extra);
const e = await privy.policies().update(env.PRIVY_POLICY_ID_EVM, { name: evm.name, rules: evm.rules, authorization_context: auth });
const s = await privy.policies().update(env.PRIVY_POLICY_ID_SOLANA, { name: sol.name, rules: sol.rules, authorization_context: auth });
console.log(JSON.stringify({ evm: { id: e.id, rules: e.rules.length }, solana: { id: s.id, rules: s.rules.length } }));
