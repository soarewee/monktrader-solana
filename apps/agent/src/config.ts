import { readFileSync } from "node:fs";
import { type Address, type Hex, isAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { VenueCampaign } from "./ads/campaign.js";
import { universeManifest } from "./ads/decision.js";
import type { AdfiConfig, AgentDeps, QuoteDeps } from "./agent.js";
import { createBackend } from "./backend.js";
import { backendCatalog, liveCatalog } from "./catalog.js";
import { modelFromEnv } from "./model.js";
import { anySource, wikipediaSearcher } from "./research.js";
import { railsFromEnv, restrictToRails } from "./solana.js";
import { tavilySearcher } from "./tavily.js";

/**
 * Share of each venue fee paid back to the user. Waggle used 70%; the team has not set Monktrader's,
 * so it is a setting, not a rule.
 */
export const DEFAULT_USER_SHARE_BPS = 7000;

export const DEFAULT_BACKEND_URL = "https://api-production-a89525e1.up.railway.app";

export function agentFromEnv(env: NodeJS.ProcessEnv = process.env): AgentDeps {
  return {
    model: modelFromEnv(env),
    searcher: (() => {
      // Wikipedia for who founded and runs what. With a key, the web for news and what people said.
      const tavilyKey = env.MONK_TAVILY_API_KEY || env.TAVILY_API_KEY;
      return tavilyKey ? anySource(wikipediaSearcher(), tavilySearcher(tavilyKey)) : wikipediaSearcher();
    })(),
    catalog: (() => {
      const backendUrl = env.MONK_BACKEND_URL || DEFAULT_BACKEND_URL;
      const rails = railsFromEnv(env);
      // The backend's prediction search answers with Polymarket and Limitless markets, which settle on other chains.
      // Unless that rail is allowed, markets come from Jupiter's own search, which is the Solana route to them.
      const live = liveCatalog(!rails || rails.includes("prediction") ? { backendUrl } : {});
      // The backend's synced catalog first; the venues read live when it is down or empty.
      const catalog = backendCatalog({ backendUrl, fallback: live });
      return rails ? restrictToRails(catalog, rails) : catalog;
    })(),
  };
}

export function quoteDepsFromEnv(env: NodeJS.ProcessEnv = process.env): QuoteDeps {
  const file = env.MONK_CAMPAIGNS_FILE;
  const campaigns = file ? (JSON.parse(readFileSync(file, "utf8")) as VenueCampaign[]) : [];
  return {
    backend: createBackend(env.MONK_BACKEND_URL || DEFAULT_BACKEND_URL, fetch, { devUser: env.MONK_BACKEND_DEV_USER || undefined }),
    campaigns,
    userShareBps: Number(env.MONK_USER_SHARE_BPS || DEFAULT_USER_SHARE_BPS),
    adfi: adfiFromEnv(env),
  };
}

/** The day this list of venues took effect. Change it whenever the list in `universeManifest` changes. */
const UNIVERSE_VALID_FROM = "2026-11-27T00:00:00.000Z";

/**
 * Decision Records are written once we have a publisher address. A key and the settlement contract add our
 * signature; without them a record is still built and hashed, and its tag still rides in the order.
 */
export function adfiFromEnv(env: NodeJS.ProcessEnv = process.env): AdfiConfig | undefined {
  const key = env.MONK_PUBLISHER_KEY as Hex | undefined;
  const signer = key ? privateKeyToAccount(key) : undefined;
  const publisher = (env.MONK_PUBLISHER_ADDRESS as Address | undefined) ?? signer?.address;
  if (!publisher) return undefined;
  if (!isAddress(publisher)) throw new Error("MONK_PUBLISHER_ADDRESS is not an address");
  if (signer && signer.address.toLowerCase() !== publisher.toLowerCase()) {
    throw new Error("MONK_PUBLISHER_KEY does not belong to MONK_PUBLISHER_ADDRESS");
  }
  const contract = env.MONK_SETTLEMENT_CONTRACT as Address | undefined;
  const chainId = Number(env.MONK_SETTLEMENT_CHAIN_ID);
  const builderFeeBps = Number(env.MONK_HL_BUILDER_FEE_BPS || 0);
  return {
    publisher,
    manifest: universeManifest(publisher, UNIVERSE_VALID_FROM),
    signer,
    target: contract && chainId ? { chainId, contract } : undefined,
    maxSlippageBps: Number(env.MONK_MAX_SLIPPAGE_BPS || 50),
    publisherFeeBps: builderFeeBps ? { hyperliquid: builderFeeBps } : undefined,
  };
}
