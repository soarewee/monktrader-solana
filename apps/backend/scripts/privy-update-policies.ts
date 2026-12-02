/**
 * Pushes the current Solana policy definition (src/privy/policies.ts) to the existing Privy policy.
 * The policy is owned by our key quorum, so the update is signed with PRIVY_AUTH_PRIVATE_KEY.
 *   npx tsx scripts/privy-update-policies.ts
 */
import { privyFromEnv } from "../src/privy/client.js";
import { buildSolanaServerPolicy } from "../src/privy/policies.js";
import { scriptEnv } from "./_env.js";

const env = scriptEnv();
const key = env.PRIVY_AUTH_PRIVATE_KEY;
if (!key || !env.PRIVY_POLICY_ID_SOLANA) throw new Error("run scripts/privy-setup.ts first");
const privy = privyFromEnv(env);
const extra = (env.PRIVY_EXTRA_SOLANA_PROGRAMS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const sol = buildSolanaServerPolicy(extra);
const s = await privy.policies().update(env.PRIVY_POLICY_ID_SOLANA, { name: sol.name, rules: sol.rules, authorization_context: { authorization_private_keys: [key] } });
const programs = (sol.rules.find((r) => r.action === "ALLOW" && r.method === "signTransaction")?.conditions[0] as { value?: string[] } | undefined)?.value?.length ?? 0;
console.log(JSON.stringify({ solana: { id: s.id, rules: s.rules.length, programs } }));
