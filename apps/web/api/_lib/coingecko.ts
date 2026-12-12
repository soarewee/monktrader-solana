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

/** Solana DEX price, liquidity and volume per mint, from CoinGecko's onchain token price endpoint. */
export async function solanaDexPrices(mints: string[]): Promise<Map<string, DexPrice>> {
  const out = new Map<string, DexPrice>();
  for (let i = 0; i < mints.length; i += 30) {
    const batch = mints.slice(i, i + 30);
    const body = await cg<{ data?: { attributes?: Record<string, Record<string, string | null> | undefined> } }>(
      `/onchain/simple/networks/solana/token_price/${batch.join(",")}?include_24hr_vol=true&include_total_reserve_in_usd=true`,
      60_000,
    );
    const a = body.data?.attributes ?? {};
    // Keys come back as sent; read them case-insensitively in case a proxy lowercases them.
    const pick = (field: string, mint: string) => {
      const map = a[field] ?? {};
      return num(map[mint] ?? Object.entries(map).find(([k]) => k.toLowerCase() === mint.toLowerCase())?.[1]);
    };
    for (const mint of batch) {
      out.set(mint, { price: pick("token_prices", mint), liquidityUsd: pick("total_reserve_in_usd", mint), volume24hUsd: pick("h24_volume_usd", mint) });
    }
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
