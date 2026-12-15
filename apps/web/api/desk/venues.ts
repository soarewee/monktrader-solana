/**
 * GET /api/desk/venues?coin=<CoinGecko coin id>: where the same stock token trades. Its contract on every chain
 * CoinGecko lists, with CoinGecko's onchain price and pool liquidity on each, its largest centralized-exchange markets
 * with spread and order book depth, and Jupiter quotes for buying it on Solana at a few order sizes. The page ranks
 * the venues by what an order would actually pay.
 */
import type { DeskChainVenue, DeskFillQuote, DeskVenuesResponse } from "../../src/lib/deskTypes.js";
import { CHAINS, coinDetail, dexPrices, exchangeTickers } from "../_lib/coingecko.js";
import { fail, json } from "../_lib/http.js";
import { buyQuote } from "../_lib/jupiter.js";

/** Order sizes quoted on Solana, in USD. The page's amount chips use the same ones. */
const ORDER_SIZES = [1_000, 5_000, 10_000, 50_000];

const why = (err: unknown) => (err instanceof Error ? err.message.slice(0, 120) : "failed");

export async function GET(request: Request): Promise<Response> {
  const coinId = new URL(request.url).searchParams.get("coin") ?? "";
  if (!/^[a-z0-9-]{2,80}$/.test(coinId)) return json({ error: "coin must be a CoinGecko coin id" }, 0, 400);
  try {
    const missing: string[] = [];
    const [coin, exchanges] = await Promise.all([
      coinDetail(coinId),
      exchangeTickers(coinId).catch((err) => {
        missing.push(`CoinGecko exchange tickers (${why(err)})`);
        return [];
      }),
    ]);

    const listed = Object.entries(coin.platforms).filter(([platform]) => CHAINS[platform]);
    const failed: string[] = [];
    let failedWhy = "";
    const mint = coin.platforms.solana;
    const decimals = coin.decimals.solana;
    const [chains, solanaQuotes] = await Promise.all([
      Promise.all(
        listed.map(async ([platform, address]): Promise<DeskChainVenue> => {
          const [network, chain] = CHAINS[platform];
          let d = null;
          let loaded = true;
          try {
            d = (await dexPrices(network, [address])).get(address) ?? null;
          } catch (err) {
            loaded = false;
            failed.push(chain);
            failedWhy ||= why(err);
          }
          return { platform, network, chain, address, price: d?.price ?? null, liquidityUsd: d?.liquidityUsd ?? null, volume24hUsd: d?.volume24hUsd ?? null, loaded };
        }),
      ),
      mint && decimals !== undefined
        ? Promise.all(ORDER_SIZES.map((size) => buyQuote(mint, decimals, size).catch(() => null))).then((quotes) => {
            const ok: DeskFillQuote[] = quotes.filter((q) => q !== null).map(({ amountUsd, fillPrice, priceImpact, route }) => ({ amountUsd, fillPrice, priceImpact, route }));
            if (ok.length < ORDER_SIZES.length) missing.push(`Jupiter quotes for ${ORDER_SIZES.length - ok.length} order size${ok.length === ORDER_SIZES.length - 1 ? "" : "s"}`);
            return ok;
          })
        : Promise.resolve([] as DeskFillQuote[]),
    ]);
    // One entry naming every chain that failed, with the first reason in brackets (the page shows the part before it).
    if (failed.length) missing.push(`CoinGecko onchain prices for ${failed.join(", ")} (${failedWhy})`);
    // Solana first, then the deepest pools.
    chains.sort((a, b) => Number(b.platform === "solana") - Number(a.platform === "solana") || (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1));

    const body: DeskVenuesResponse = { coinId, marketPrice: coin.price, chains, exchanges, solanaQuotes, missing };
    // A partial answer is cached briefly so the next visitor gets a fresh try.
    return json(body, missing.length ? 10 : 60);
  } catch (err) {
    return fail(err);
  }
}
