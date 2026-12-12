/**
 * GET /api/desk/stocks: every tokenized stock that can be looped on Kamino, with three prices side by side
 * (CoinGecko market, CoinGecko Solana DEX, Kamino oracle) and each market's loop terms.
 */
import type { DeskLoopMarket, DeskStock, DeskStocksResponse } from "../../src/lib/deskTypes.js";
import { access, coinIdsByMint, coinMarkets, solanaDexPrices } from "../_lib/coingecko.js";
import { fail, json } from "../_lib/http.js";
import { liquidationLtvs, oraclePrices, stockReserves } from "../_lib/kamino.js";

const settled = async <T>(missing: string[], label: string, p: Promise<T>, fallback: T): Promise<T> => {
  try {
    return await p;
  } catch (err) {
    missing.push(`${label} (${err instanceof Error ? err.message.slice(0, 120) : "failed"})`);
    return fallback;
  }
};

export async function GET(): Promise<Response> {
  try {
    const missing: string[] = [];
    const reserves = await stockReserves();
    const mints = [...new Set(reserves.map((r) => r.liquidityTokenMint))];

    const [oracle, thresholds, ids, dex] = await Promise.all([
      settled(missing, "Kamino oracle prices", oraclePrices(), new Map()),
      settled(missing, "Liquidation thresholds from Solana", liquidationLtvs(reserves), new Map()),
      settled(missing, "CoinGecko coin ids", coinIdsByMint(mints), new Map<string, string>()),
      settled(missing, "CoinGecko Solana DEX prices", solanaDexPrices(mints), new Map()),
    ]);
    const markets = await settled(missing, "CoinGecko market prices", coinMarkets([...new Set(ids.values())]), new Map());

    const stocks: DeskStock[] = mints.map((mint) => {
      const rows = reserves.filter((r) => r.liquidityTokenMint === mint);
      const coinId = ids.get(mint) ?? null;
      const market = coinId ? markets.get(coinId) : undefined;
      const d = dex.get(mint);
      const o = oracle.get(mint);
      const loopMarkets: DeskLoopMarket[] = rows
        .map((r) => ({
          market: r.market,
          name: r.marketName,
          reserve: r.reserve,
          maxLtv: r.maxLtv,
          liquidationLtv: thresholds.get(r.reserve) ?? null,
          borrowSymbol: r.borrow.liquidityToken,
          borrowApy: r.borrow.borrowApy,
          supplyApy: r.supplyApy,
          lendableUsd: Math.max(0, r.borrow.totalSupplyUsd - r.borrow.totalBorrowUsd),
          depositedUsd: r.totalSupplyUsd,
        }))
        .sort((a, b) => b.maxLtv - a.maxLtv || a.borrowApy - b.borrowApy);
      return {
        symbol: rows[0].liquidityToken,
        name: market?.name ?? rows[0].liquidityToken,
        mint,
        coinId,
        image: market?.image ?? null,
        price: market?.price ?? null,
        change24h: market?.change24h ?? null,
        volume24hUsd: market?.volume24h ?? null,
        marketCapUsd: market?.marketCap ?? null,
        dexPrice: d?.price ?? null,
        dexLiquidityUsd: d?.liquidityUsd ?? null,
        dexVolume24hUsd: d?.volume24hUsd ?? null,
        oraclePrice: o?.price ?? null,
        oracleLive: o?.live ?? false,
        markets: loopMarkets,
      };
    });
    stocks.sort((a, b) => b.markets.reduce((s, m) => s + m.depositedUsd, 0) - a.markets.reduce((s, m) => s + m.depositedUsd, 0));

    const body: DeskStocksResponse = { stocks, updatedAt: Date.now(), coingecko: access(), missing };
    return json(body, 60);
  } catch (err) {
    return fail(err);
  }
}
