/**
 * CoinGecko API client for the desk. The key stays on the server: it is read from COINGECKO_API_KEY here and never
 * sent to the browser. COINGECKO_API_PLAN picks the host: "pro" (default, the hackathon's Analyst key and paid
 * plans) or "demo". With no key it falls back to the keyless public API, where onchain and wallet endpoints refuse.
 */
import { cached, env, fetchJson } from "./http.js";

export type CoingeckoAccess = "pro" | "demo" | "public";

export function access(): CoingeckoAccess {
  if (!env("COINGECKO_API_KEY")) return "public";
  return env("COINGECKO_API_PLAN")?.toLowerCase() === "demo" ? "demo" : "pro";
}

function request(path: string): { url: string; headers: Record<string, string> } {
  const key = env("COINGECKO_API_KEY");
  const mode = access();
  const base = mode === "pro" ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
  const headers: Record<string, string> = { accept: "application/json" };
  if (key) headers[mode === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = key;
  return { url: base + path, headers };
}

/** GET a CoinGecko path (with its query), cached `ttlMs` on this instance. */
export function cg<T>(path: string, ttlMs: number): Promise<T> {
  return cached(`cg:${path}`, ttlMs, () => {
    const { url, headers } = request(path);
    return fetchJson<T>(url, { headers, source: "CoinGecko" });
  });
}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Solana mint → CoinGecko coin id, from the coin list with platforms. The list is large, so it is kept 12 hours. */
export async function coinIdsByMint(mints: string[]): Promise<Map<string, string>> {
  const list = await cg<{ id: string; platforms?: Record<string, string> }[]>("/coins/list?include_platform=true", 12 * 3600_000);
  const wanted = new Set(mints);
  const out = new Map<string, string>();
  for (const coin of list) {
    const mint = coin.platforms?.solana;
    // Wrapped copies of a stock share nothing with the mint, so the first coin listing the mint is the stock itself.
    if (mint && wanted.has(mint) && !out.has(mint)) out.set(mint, coin.id);
  }
  return out;
}

export interface CoinMarket {
  id: string;
  name: string;
  image: string | null;
  price: number | null;
  change24h: number | null;
  volume24h: number | null;
  marketCap: number | null;
}

/** Price, 24 h change, volume and market cap for coins, from /coins/markets. */
export async function coinMarkets(ids: string[]): Promise<Map<string, CoinMarket>> {
  const out = new Map<string, CoinMarket>();
  if (!ids.length) return out;
  const rows = await cg<Record<string, unknown>[]>(
    `/coins/markets?vs_currency=usd&ids=${ids.map(encodeURIComponent).join(",")}&per_page=250&price_change_percentage=24h`,
    60_000,
  );
  for (const r of rows) {
    out.set(String(r.id), {
      id: String(r.id),
      name: String(r.name ?? r.id),
      image: typeof r.image === "string" ? r.image : null,
      price: num(r.current_price),
      change24h: num(r.price_change_percentage_24h),
      volume24h: num(r.total_volume),
      marketCap: num(r.market_cap),
    });
  }
  return out;
}

export interface DexPrice {
  price: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
}

/** DEX price, liquidity and volume per token address on one onchain network (CoinGecko's network id, e.g. "solana",
 *  "eth", "bsc"), from CoinGecko's onchain token price endpoint. */
export async function dexPrices(network: string, addresses: string[]): Promise<Map<string, DexPrice>> {
  const out = new Map<string, DexPrice>();
  for (let i = 0; i < addresses.length; i += 30) {
    const batch = addresses.slice(i, i + 30);
    const body = await cg<{ data?: { attributes?: Record<string, Record<string, string | null> | undefined> } }>(
      `/onchain/simple/networks/${encodeURIComponent(network)}/token_price/${batch.map(encodeURIComponent).join(",")}?include_24hr_vol=true&include_total_reserve_in_usd=true`,
      60_000,
    );
    const a = body.data?.attributes ?? {};
    // EVM addresses come back lowercased, so read the keys case-insensitively.
    const pick = (field: string, address: string) => {
      const map = a[field] ?? {};
      return num(map[address] ?? Object.entries(map).find(([k]) => k.toLowerCase() === address.toLowerCase())?.[1]);
    };
    for (const address of batch) {
      out.set(address, { price: pick("token_prices", address), liquidityUsd: pick("total_reserve_in_usd", address), volume24hUsd: pick("h24_volume_usd", address) });
    }
  }
  return out;
}

/** Solana DEX price, liquidity and volume per mint. */
export const solanaDexPrices = (mints: string[]) => dexPrices("solana", mints);

/** CoinGecko asset platform → its onchain network id and a readable name. Covers the chains tokenized stocks are
 *  issued on and the larger ones around them; a platform not listed here is skipped. Ids from CoinGecko's
 *  onchain networks list (`coingecko_asset_platform_id`). */
export const CHAINS: Record<string, [network: string, label: string]> = {
  solana: ["solana", "Solana"],
  ethereum: ["eth", "Ethereum"],
  "binance-smart-chain": ["bsc", "BNB Chain"],
  "arbitrum-one": ["arbitrum", "Arbitrum"],
  mantle: ["mantle", "Mantle"],
  "the-open-network": ["ton", "TON"],
  base: ["base", "Base"],
  "polygon-pos": ["polygon_pos", "Polygon"],
  avalanche: ["avax", "Avalanche"],
  "optimistic-ethereum": ["optimism", "Optimism"],
  tron: ["tron", "Tron"],
  ink: ["ink", "Ink"],
  linea: ["linea", "Linea"],
  sonic: ["sonic", "Sonic"],
  unichain: ["unichain", "Unichain"],
  hyperevm: ["hyperevm", "HyperEVM"],
  plasma: ["plasma", "Plasma"],
  sui: ["sui-network", "Sui"],
  aptos: ["aptos", "Aptos"],
  berachain: ["berachain", "Berachain"],
};

export interface CoinDetail {
  /** Contract address per CoinGecko asset platform. */
  platforms: Record<string, string>;
  /** Token decimals per asset platform, where CoinGecko lists them. */
  decimals: Record<string, number>;
  price: number | null;
}

/** A coin's contract and decimals on every chain and its market price, from /coins/{id}. */
export async function coinDetail(coinId: string): Promise<CoinDetail> {
  const body = await cg<{
    platforms?: Record<string, string | null>;
    detail_platforms?: Record<string, { decimal_place?: number | null } | null>;
    market_data?: { current_price?: { usd?: number } };
  }>(`/coins/${encodeURIComponent(coinId)}?localization=false&tickers=false&market_data=true&community_data=false&developer_data=false&sparkline=false`, 5 * 60_000);
  const platforms: Record<string, string> = {};
  for (const [k, v] of Object.entries(body.platforms ?? {})) if (k && v) platforms[k] = v;
  const decimals: Record<string, number> = {};
  for (const [k, v] of Object.entries(body.detail_platforms ?? {})) {
    const d = v?.decimal_place;
    if (k && typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 18) decimals[k] = d;
  }
  return { platforms, decimals, price: num(body.market_data?.current_price?.usd) };
}

export interface ExchangeTicker {
  exchange: string;
  exchangeId: string;
  pair: string;
  price: number | null;
  volume24hUsd: number | null;
  /** Bid-ask spread as a fraction (0.001 is 0.1%). */
  spread: number | null;
  /** USD it takes to move the price up 2%, CoinGecko's order book depth. */
  depthUpUsd: number | null;
  url: string | null;
}

const USD_QUOTES = /^(USD|USDT|USDC|USD1|USDG|FDUSD|PYUSD)$/;

/** The coin's largest centralized-exchange markets against dollars, from /coins/{id}/tickers with depth. DEX tickers
 *  (their base or target is a contract address), stale and anomalous ones are left out; one market per exchange. */
export async function exchangeTickers(coinId: string, limit = 6): Promise<ExchangeTicker[]> {
  const body = await cg<{ tickers?: Record<string, unknown>[] }>(`/coins/${encodeURIComponent(coinId)}/tickers?depth=true&order=volume_desc`, 2 * 60_000);
  const seen = new Set<string>();
  const out: ExchangeTicker[] = [];
  for (const t of body.tickers ?? []) {
    const base = String(t.base ?? "");
    const target = String(t.target ?? "");
    const market = (t.market ?? {}) as { name?: string; identifier?: string };
    const id = String(market.identifier ?? market.name ?? "");
    if (base.length > 15 || !USD_QUOTES.test(target) || t.is_stale || t.is_anomaly || !id || seen.has(id)) continue;
    seen.add(id);
    const spreadPct = num(t.bid_ask_spread_percentage);
    out.push({
      exchange: String(market.name ?? id),
      exchangeId: id,
      pair: `${base}/${target}`,
      price: num((t.converted_last as { usd?: unknown } | undefined)?.usd),
      volume24hUsd: num((t.converted_volume as { usd?: unknown } | undefined)?.usd),
      spread: spreadPct === null ? null : spreadPct / 100,
      depthUpUsd: num(t.cost_to_move_up_usd),
      url: typeof t.trade_url === "string" ? t.trade_url : null,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Daily closes for a coin over `days`, oldest first. */
export async function dailyCloses(coinId: string, days: number): Promise<[number, number][]> {
  const body = await cg<{ prices?: [number, number][] }>(
    `/coins/${encodeURIComponent(coinId)}/market_chart?vs_currency=usd&days=${days}&interval=daily`,
    3600_000,
  );
  return (body.prices ?? []).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] > 0);
}

type Ohlcv = [number, number, number, number, number, number];

/** A pool's daily candles from CoinGecko onchain, for `token` priced in `currency` ("usd" or the pool's other token). */
export async function poolDays(pool: string, token: string, currency: "usd" | "token", limit: number): Promise<Ohlcv[]> {
  const body = await cg<{ data?: { attributes?: { ohlcv_list?: Ohlcv[] } } }>(
    `/onchain/networks/solana/pools/${pool}/ohlcv/day?aggregate=1&limit=${limit}&currency=${currency}&token=${token}&include_empty_intervals=true`,
    30 * 60_000,
  );
  return [...(body.data?.attributes?.ohlcv_list ?? [])].sort((a, b) => a[0] - b[0]);
}

export interface WalletBalance {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  balance: number | null;
  priceUsd: number | null;
  valueUsd: number | null;
}

/** A Solana wallet's top holdings with USD values, from CoinGecko's wallet balances endpoint. */
export async function walletBalances(address: string): Promise<{ totalUsd: number | null; balances: WalletBalance[] }> {
  const body = await cg<{ data?: { attributes?: { total_value_usd?: string; balances?: Record<string, unknown>[] } } }>(
    `/onchain/wallets/${address}/balances?networks=solana`,
    60_000,
  );
  const a = body.data?.attributes ?? {};
  const balances = (a.balances ?? []).map((b) => {
    const decimals = num(b.decimals) ?? 0;
    const raw = num(b.balance_raw);
    return {
      address: String(b.address ?? ""),
      symbol: String(b.symbol ?? ""),
      name: String(b.name ?? ""),
      decimals,
      balance: num(b.balance) ?? (raw === null ? null : raw / 10 ** decimals),
      priceUsd: num(b.price_usd),
      valueUsd: num(b.value_usd),
    };
  });
  return { totalUsd: num(a.total_value_usd), balances };
}
