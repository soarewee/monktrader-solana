import type { Env } from "../config/env.js";
import { JupiterClient } from "../rails/jupiter/client.js";
import { JupiterPredictionAdapter } from "../rails/jupiter/prediction.js";
import { JupiterSwapAdapter } from "../rails/jupiter/swap.js";
import { TokenRegistry } from "../rails/jupiter/tokens.js";
import type { RailAdapter } from "../rails/RailAdapter.js";

/** Wires every rail from env. Quotes always come from mainnet; paper and live share the same adapters. */
export function buildAdapters(env: Env, opts: { solOwner?: string } = {}): RailAdapter[] {
  const owner = opts.solOwner ?? env.DEV_SOL_ADDRESS;
  if (!owner) throw new Error("DEV_SOL_ADDRESS is required for Jupiter rails (taker pubkey)");
  const client = new JupiterClient(env.JUPITER_API_KEY);
  return [
    new JupiterSwapAdapter({
      client,
      tokens: new TokenRegistry(client),
      owner,
      quoteMint: env.QUOTE_MINT_USDC,
      rpcUrl: env.HELIUS_RPC_URL,
      referral: env.JUPITER_REFERRAL_ACCOUNT ? { account: env.JUPITER_REFERRAL_ACCOUNT, feeBps: 50 } : undefined,
      // Live: only Metis routes, whose program is in the Privy Solana allowlist (RFQ/DFlow/OKX use others).
      excludeRouters: env.EXECUTION_MODE === "live" ? "jupiterz,dflow,okx" : undefined,
    }),
    new JupiterPredictionAdapter({ client, owner }),
  ];
}
