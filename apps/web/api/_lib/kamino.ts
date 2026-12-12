/**
 * Kamino Lend data for tokenized-stock loops: reserves from Kamino's public API, oracle prices from Kamino's Scope
 * prices, and each stock reserve's liquidation threshold read straight from its account on Solana mainnet (the API
 * gives the max LTV a loop can open at, but not the LTV at which it gets liquidated).
 */
import { cached, env, fetchJson } from "./http.js";

const KAMINO_API = "https://api.kamino.finance";

/** Kamino's two tokenized-stock markets. */
export const STOCK_MARKETS = [
  { market: "5wJeMrUYECGq41fxRESKALVcHnNX26TAWy4W98yULsua", name: "xStocks Market" },
  { market: "8BNUWRSibVasaAmhYpBCFpGgMisGKfVAf9ho3Cmf6vjr", name: "Sentora xStocks Market" },
];

/** Stablecoins a loop can borrow, best first. */
const STABLES: Record<string, string> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "PYUSD",
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH": "USDG",
};
const STABLE_ORDER = Object.keys(STABLES);

export interface KaminoReserve {
  reserve: string;
  liquidityToken: string;
  liquidityTokenMint: string;
  maxLtv: number;
  borrowApy: number;
  supplyApy: number;
  totalSupplyUsd: number;
  totalBorrowUsd: number;
}

export interface StockReserve extends KaminoReserve {
  market: string;
  marketName: string;
  borrow: KaminoReserve;
}

const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

async function reserves(market: string): Promise<KaminoReserve[]> {
  const rows = await cached(`kamino:${market}`, 5 * 60_000, () =>
    fetchJson<Record<string, unknown>[]>(`${KAMINO_API}/kamino-market/${market}/reserves/metrics`, { source: "Kamino" }),
  );
  return rows.map((r) => ({
    reserve: String(r.reserve),
    liquidityToken: String(r.liquidityToken),
    liquidityTokenMint: String(r.liquidityTokenMint),
    maxLtv: n(r.maxLtv),
    borrowApy: n(r.borrowApy),
    supplyApy: n(r.supplyApy),
    totalSupplyUsd: n(r.totalSupplyUsd),
    totalBorrowUsd: n(r.totalBorrowUsd),
  }));
}

/** Every stock a loop can use as collateral (max LTV above zero), with the stablecoin its market lends. */
export async function stockReserves(): Promise<StockReserve[]> {
  const out: StockReserve[] = [];
  const all = await Promise.allSettled(STOCK_MARKETS.map(async (m) => ({ ...m, rows: await reserves(m.market) })));
  for (const result of all) {
    if (result.status !== "fulfilled") continue;
    const { market, name, rows } = result.value;
    const borrow = STABLE_ORDER.map((mint) => rows.find((r) => r.liquidityTokenMint === mint)).find(Boolean);
    if (!borrow) continue;
    for (const r of rows) {
      if (r.maxLtv > 0 && !STABLES[r.liquidityTokenMint]) out.push({ ...r, market, marketName: name, borrow });
    }
  }
  if (!out.length && all.every((r) => r.status === "rejected")) throw (all[0] as PromiseRejectedResult).reason;
  return out;
}

export interface OraclePrice {
  price: number;
  live: boolean;
}

/** Kamino's oracle prices by mint: what its markets value collateral at, and so what liquidations use. */
export async function oraclePrices(): Promise<Map<string, OraclePrice>> {
  const rows = await cached("kamino:prices", 30_000, () =>
    fetchJson<{ mint: string; usdPrice: string; oracleStatus?: string }[]>(`${KAMINO_API}/prices?env=mainnet-beta&source=scope`, {
      source: "Kamino prices",
    }),
  );
  return new Map(rows.map((r) => [r.mint, { price: Number(r.usdPrice), live: r.oracleStatus === "live" }]));
}

/**
 * Offsets of `loan_to_value_pct` and `liquidation_threshold_pct` (one byte each) in a Kamino Lend reserve account
 * (program KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD, 8,624 bytes). The LTV byte is checked against the API's max
 * LTV before the threshold next to it is trusted, so a layout change gives "unknown", never a wrong number.
 */
const LTV_OFFSET = 4872;
const LIQUIDATION_OFFSET = 4873;

function decodeBase64(data: string): Uint8Array {
  const bin = atob(data);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Liquidation thresholds by reserve address, read with one getMultipleAccounts call to a Solana RPC. */
export async function liquidationLtvs(rows: Pick<KaminoReserve, "reserve" | "maxLtv">[]): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  if (!rows.length) return out;
  const rpc = env("SOLANA_RPC_URL") ?? "https://api.mainnet-beta.solana.com";
  const keys = rows.map((r) => r.reserve);
  const body = await cached(`rpc:${keys.join(",")}`, 10 * 60_000, () =>
    fetchJson<{ result?: { value?: ({ data: [string, string]; owner: string } | null)[] } }>(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [keys, { encoding: "base64" }] }),
      source: "Solana RPC",
    }),
  );
  const accounts = body.result?.value ?? [];
  rows.forEach((row, i) => {
    const account = accounts[i];
    if (!account || account.owner !== "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD") return out.set(row.reserve, null);
    const bytes = decodeBase64(account.data[0]);
    const ltvMatches = bytes[LTV_OFFSET] === Math.round(row.maxLtv * 100);
    const threshold = bytes[LIQUIDATION_OFFSET];
    out.set(row.reserve, ltvMatches && threshold > bytes[LTV_OFFSET] && threshold < 100 ? threshold / 100 : null);
  });
  return out;
}
