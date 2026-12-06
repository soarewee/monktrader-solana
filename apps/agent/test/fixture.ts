import type { VenueCampaign } from "../src/ads/campaign.js";
import type { Backend, BasketQuote } from "../src/backend.js";
import type { Basket } from "../src/basket.js";
import { type Product, staticCatalog } from "../src/catalog.js";
import type { Model } from "../src/model.js";
import type { Doc, Searcher } from "../src/research.js";

/** A model that answers each step of the pipeline from a script, keyed on which prompt it was given. */
export function scriptedModel(script: {
  intent: (user: string) => unknown;
  links: unknown[];
  /** Entity name → the citation the model claims for it. */
  citations: Record<string, { doc: number | null; quote: string | null }>;
  pick?: unknown;
  /** Keywords the model gives for the prediction market search. Defaults to none, so link names are used. */
  queries?: string[];
  /** What the model answers when asked to fit its ideas to the menu. Defaults to nothing new. */
  refit?: (user: string) => unknown[];
  /** Entities whose quote the model says does not show they fit the take. Defaults to none. */
  misfits?: string[];
  /** Searches the model plans to find pages that gather the answer. Defaults to none, so nothing is discovered. */
  plan?: string[];
  /** What the model extracts from the pages those searches found. */
  found?: unknown[];
  /** How the model reads the take. Defaults to "needs no reading". */
  reading?: string;
}): Model & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async complete({ system, user }) {
      calls.push(user);
      if (system.includes("plan the web searches")) return JSON.stringify({ queries: script.plan ?? [] });
      if (system.includes("pages found for it")) return JSON.stringify({ links: script.found ?? [] });
      if (system.includes("Before any research")) return JSON.stringify({ slang: null, reading: script.reading ?? null });
      if (system.includes("structure it")) return JSON.stringify(script.intent(user));
      if (system.includes("find prediction markets")) return JSON.stringify({ queries: script.queries ?? [] });
      if (system.includes("fitting an investing basket")) return JSON.stringify({ links: script.refit?.(user) ?? [] });
      if (system.includes("research step")) return `Here you go:\n\`\`\`json\n${JSON.stringify({ links: script.links })}\n\`\`\``;
      if (system.includes("check one claimed relationship")) {
        const entity = Object.keys(script.citations).find((name) => user.includes(`→ ${name}.`));
        return JSON.stringify(entity ? script.citations[entity] : { doc: null, quote: null });
      }
      if (system.includes("last check before an asset")) {
        const misfit = (script.misfits ?? []).some((name) => user.includes(`→ ${name}\n`));
        return JSON.stringify({ shows: "what the sentence says", holds: !misfit });
      }
      if (system.includes("at most one prediction market")) {
        return JSON.stringify(script.pick ?? { marketId: null, outcome: null, why: null });
      }
      throw new Error(`unexpected prompt: ${system.slice(0, 40)}`);
    },
  };
}

export const TESLA_PAGE: Doc = {
  url: "https://en.wikipedia.org/wiki/Tesla,_Inc.",
  title: "Tesla, Inc.",
  text: "Tesla, Inc. is an American multinational automotive and clean energy company.\nElon Musk has served as CEO of Tesla since 2008 and is its largest shareholder.",
};
export const DOGE_PAGE: Doc = {
  url: "https://en.wikipedia.org/wiki/Dogecoin",
  title: "Dogecoin",
  text: "Dogecoin is a cryptocurrency created as a joke.\nElon Musk has frequently promoted Dogecoin on social media, moving its price.",
};
export const BORING_PAGE: Doc = {
  url: "https://en.wikipedia.org/wiki/The_Boring_Company",
  title: "The Boring Company",
  text: "The Boring Company is an American tunnel construction company founded by Elon Musk in 2017.",
};

export function pages(byQuery: Record<string, Doc[]>): Searcher {
  return { search: async (query) => byQuery[query] ?? [] };
}

export const TSLA_PERP: Product = {
  rail: "perp",
  productId: "xyz:TSLA",
  assetClass: "equity",
  symbol: "TSLA",
  name: "TSLA perp (trade.xyz on Hyperliquid)",
  kind: "perp",
  shortable: true,
};
export const TSLA_X: Product = {
  rail: "spot",
  productId: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
  assetClass: "equity",
  symbol: "TSLAx",
  name: "Tesla xStock (Solana, via Jupiter)",
  kind: "spot",
  shortable: false,
};
export const DOGE_PERP: Product = {
  rail: "perp",
  productId: "DOGE",
  assetClass: "crypto",
  symbol: "DOGE",
  name: "DOGE perp (Hyperliquid)",
  kind: "perp",
  shortable: true,
};
export const MCD_X: Product = {
  rail: "spot",
  productId: "test-mint-mcdx",
  assetClass: "equity",
  symbol: "MCDx",
  name: "McDonald's xStock (Solana, via Jupiter)",
  kind: "spot",
  shortable: false,
};

export const CATALOG = staticCatalog(
  [
    { ...TSLA_PERP, tickers: ["TSLA"], entityKind: "company" },
    { ...TSLA_X, tickers: ["TSLA"], entityKind: "company" },
    { ...DOGE_PERP, tickers: ["DOGE"], entityKind: "token" },
    { ...MCD_X, tickers: ["MCD"], entityKind: "company" },
  ],
  [
    {
      marketId: "POLY-79049",
      rail: "prediction",
      venue: "jupiter",
      title: "Musk out as Tesla CEO before 2027?",
      rules: 'Resolves "Yes" if Elon Musk ceases to be CEO of Tesla before January 1, 2027.',
      url: "https://polymarket.com/event/musk-out-as-tesla-ceo-before-2027",
      closesAt: "2026-12-31T00:00:00.000Z",
      yesPriceUsd: 0.08,
      noPriceUsd: 0.93,
      volumeUsd: 24_904,
      keywords: ["tesla", "elon musk"],
    },
  ],
);

export const ELON_LINKS = [
  {
    entity: "Tesla",
    kind: "company",
    tickers: ["TSLA"],
    path: ["Elon Musk", "CEO of", "Tesla"],
    side: "long",
    why: "the company he runs",
    query: "Elon Musk Tesla CEO",
  },
  {
    entity: "Dogecoin",
    kind: "token",
    tickers: ["DOGE"],
    path: ["Elon Musk", "promotes", "Dogecoin"],
    side: "long",
    why: "moves on his posts",
    query: "Elon Musk Dogecoin",
  },
  {
    // The model claims a relationship and a quote that the page does not contain.
    entity: "McDonald's",
    kind: "company",
    tickers: ["MCD"],
    path: ["Elon Musk", "secretly owns", "McDonald's"],
    side: "long",
    why: "he tweeted about it once",
    query: "Elon Musk McDonald's",
  },
  {
    // Sourced, but nothing we can trade.
    entity: "The Boring Company",
    kind: "company",
    tickers: ["BORING"],
    path: ["Elon Musk", "founded", "The Boring Company"],
    side: "long",
    why: "his tunnel company",
    query: "Elon Musk Boring Company",
  },
];

export const ELON_SEARCH = pages({
  "Elon Musk Tesla CEO": [TESLA_PAGE],
  "Elon Musk Dogecoin": [DOGE_PAGE],
  "Elon Musk McDonald's": [TESLA_PAGE],
  "Elon Musk Boring Company": [BORING_PAGE],
});

export const ELON_CITATIONS = {
  Tesla: { doc: 0, quote: "Elon Musk has served as CEO of Tesla since 2008 and is its largest shareholder." },
  Dogecoin: { doc: 0, quote: "Elon Musk has frequently promoted Dogecoin on social media, moving its price." },
  "McDonald's": { doc: 0, quote: "Elon Musk is the secret majority owner of McDonald's Corporation." },
  "The Boring Company": { doc: 0, quote: "The Boring Company is an American tunnel construction company founded by Elon Musk in 2017." },
};

/** A backend that quotes each leg from a table of per-product costs. */
export function fakeBackend(
  costs: Record<string, { slippageBps: number; feeBps: number; error?: string }>,
): Backend & { quoted: Basket[] } {
  const quoted: Basket[] = [];
  const quoteOf = (basket: Basket): BasketQuote => {
    const legs = basket.legs.map((leg) => {
      const notionalUsd = basket.notionalUsd * leg.weight;
      const cost = costs[leg.productId];
      if (!cost || cost.error) return { legId: leg.id, rail: leg.rail, notionalUsd, error: cost?.error ?? "unknown product" };
      const feeUsd = (notionalUsd * cost.feeBps) / 10_000;
      return {
        legId: leg.id,
        rail: leg.rail,
        notionalUsd,
        quote: { expectedPrice: 100, expectedSize: notionalUsd / 100, feeUsd, slippageBps: cost.slippageBps },
      };
    });
    return {
      legs,
      totals: { notionalUsd: basket.notionalUsd, feeUsd: legs.reduce((sum, leg) => sum + (leg.quote?.feeUsd ?? 0), 0) },
    };
  };
  return {
    quoted,
    health: async () => ({ ok: true, db: "ok" }),
    quote: async (_token, basket) => {
      quoted.push(basket);
      return quoteOf(basket);
    },
    paper: async () => ({ results: [] }),
    paperPnl: async () => ({ rows: [], totalPnlUsd: 0 }),
    approve: async () => ({ approvalId: "apr_1" }),
    execute: async () => ({}),
  };
}

const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

export function campaign(overrides: Partial<VenueCampaign> & { id: string; rail: VenueCampaign["rail"] }): VenueCampaign {
  const { id, ...rest } = overrides;
  return {
    terms: {
      campaign_id: id,
      // Up to $5 per fill, capped at 10 bps of the fill.
      reward_per_conversion: "5000000",
      max_fee_bps: 10,
      asset: USDC,
      network: "eip155:31337",
      pay_to: "0x000000000000000000000000000000000000dEaD",
      expires_at: "2027-06-30T00:00:00.000Z",
    },
    advertiser: { name: id, id },
    // Every rail but prediction routes across several venues, so a campaign names its venue.
    ...(overrides.rail === "prediction" ? {} : { venue: ({ perp: "phoenix", spot: "jupiter", earn: "kamino", lp: "meteora", loop: "kamino-lend" } as const)[overrides.rail] }),
    budget: "100000000",
    title: `Trade on ${id}`,
    signature: "0x",
    ...rest,
  };
}

export const NOW = Date.parse("2026-11-25T00:00:00.000Z");
