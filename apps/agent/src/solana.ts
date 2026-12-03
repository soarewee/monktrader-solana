import type { AssetClass } from "./basket.js";
import type { Catalog, EntityKind, Listing } from "./catalog.js";

/**
 * This build trades on Solana only. The backend's catalog still lists every venue it can execute on, so the agent
 * narrows it here: a product or market on a rail outside `rails` never becomes a leg or an alternative route.
 *
 * `MONK_RAILS` names the rails (the backend's `rail` values) a leg may go to. When the backend attaches another
 * Solana venue (a perp venue, a lending vault), add its rail there and its products show up on the menu.
 */
export const SOLANA_RAILS = ["jupiter-swap", "jupiter-prediction"];

export function railsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] | undefined {
  const raw = (env.MONK_RAILS ?? "").trim();
  if (raw === "all") return undefined;
  return raw ? raw.split(",").map((rail) => rail.trim()).filter(Boolean) : SOLANA_RAILS;
}

const KIND_OF: Record<AssetClass, EntityKind | undefined> = {
  equity: "company",
  private: "company",
  commodity: "commodity",
  crypto: "token",
  fx: "macro",
  rates: "macro",
  prediction: undefined,
};

/** The backend takes at most 20 tickers per product lookup. */
const BATCH = 20;
const MENU_TTL_MS = 10 * 60_000;

/**
 * A stock token carries its issuer's suffix (NVDAx, NVDAon) and a token its own casing (Bonk), so a product is
 * matched to the ticker that was asked for, not read off its symbol.
 */
const sameTicker = (symbol: string, ticker: string): boolean => {
  const s = symbol.toUpperCase();
  const t = ticker.toUpperCase();
  return s === t || s === `${t}X` || s === `${t}ON`;
};

export function restrictToRails(inner: Catalog, rails: string[], now: () => number = Date.now): Catalog {
  const allowed = new Set(rails);
  let menu: { at: number; listings: Promise<Listing[]> } | undefined;

  const products: Catalog["products"] = async (tickers, kind) =>
    (await inner.products(tickers, kind)).filter((product) => allowed.has(product.rail));

  /**
   * The inner menu is every ticker some venue lists. Ours is the part of it that one of our rails lists, found by
   * asking for the products behind each ticker.
   */
  const loadMenu = async (): Promise<Listing[]> => {
    const all = await inner.listed();
    const kept: Listing[] = [];
    const kinds = new Map<EntityKind, Listing[]>();
    for (const listing of all) {
      const kind = KIND_OF[listing.assetClass];
      if (kind) kinds.set(kind, [...(kinds.get(kind) ?? []), listing]);
    }
    for (const [kind, listings] of kinds) {
      for (let i = 0; i < listings.length; i += BATCH) {
        const batch = listings.slice(i, i + BATCH);
        const found = await products(batch.map((l) => l.ticker), kind);
        kept.push(...batch.filter((l) => found.some((product) => sameTicker(product.symbol, l.ticker))));
      }
    }
    return kept;
  };

  return {
    listed() {
      if (menu && now() - menu.at < MENU_TTL_MS) return menu.listings;
      const listings = loadMenu();
      menu = { at: now(), listings };
      // A failed load must not be cached.
      listings.catch(() => {
        if (menu?.listings === listings) menu = undefined;
      });
      return listings;
    },
    products,
    async predictions(query, limit) {
      return (await inner.predictions(query, limit)).filter((market) => allowed.has(market.rail));
    },
  };
}
