/** What the Stock Risk Desk's server functions (apps/web/api/desk) return. Shared by the functions and the page. */

/** One Kamino lending market where the stock is collateral and a stablecoin can be borrowed against it. */
export interface DeskLoopMarket {
  market: string;
  name: string;
  /** The Kamino reserve account of the stock, read on Solana for the liquidation threshold. */
  reserve: string;
  maxLtv: number;
  /** Read from the reserve account on Solana mainnet. Null when the account didn't match the API's max LTV. */
  liquidationLtv: number | null;
  borrowSymbol: string;
  borrowApy: number;
  supplyApy: number;
  /** Stablecoin the market still has to lend. */
  lendableUsd: number;
  /** The stock already deposited in this market. */
  depositedUsd: number;
}

export interface DeskStock {
  symbol: string;
  name: string;
  /** SPL mint on Solana. */
  mint: string;
  /** CoinGecko coin id, null when CoinGecko has no coin for this mint. */
  coinId: string | null;
  image: string | null;
  /** CoinGecko market price, across every venue it trades on. */
  price: number | null;
  change24h: number | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
  /** CoinGecko onchain price on Solana DEX pools, with their liquidity and volume. */
  dexPrice: number | null;
  dexLiquidityUsd: number | null;
  dexVolume24hUsd: number | null;
  /** Kamino's oracle price, the one its liquidations use. */
  oraclePrice: number | null;
  oracleLive: boolean;
  markets: DeskLoopMarket[];
}

export interface DeskStocksResponse {
  stocks: DeskStock[];
  updatedAt: number;
  /** Which CoinGecko access the server used: "pro" (Analyst and paid keys), "demo" or "public" (no key). */
  coingecko: "pro" | "demo" | "public";
  /** Parts that failed this time, in words, so the page can say what is missing instead of showing zeros. */
  missing: string[];
}

export interface DeskHistoryResponse {
  coinId: string;
  /** Daily closes, [time ms, USD price], oldest first. From CoinGecko's market chart. */
  prices: [number, number][];
}

export interface DeskPoolDay {
  time: number;
  /** The stock's USD close that day. */
  closeUsd: number;
  /** The stock's close in the pool's other token, null when CoinGecko didn't return it. */
  closeInPair: number | null;
  volumeUsd: number;
}

export interface DeskPool {
  address: string;
  name: string;
  /** The pool's other token. */
  pairSymbol: string;
  pairMint: string;
  tvlUsd: number;
  volume24hUsd: number;
  fees24hUsd: number;
  /** Base fee per swap, as a fraction (0.0025 is 0.25%). */
  baseFee: number;
  /** Share of fees the protocol keeps, as a fraction. */
  protocolShare: number;
  binStep: number;
  /** Last 30 days from CoinGecko's onchain pool candles, null when they couldn't be read. */
  days: DeskPoolDay[] | null;
}

export interface DeskPoolsResponse {
  mint: string;
  pools: DeskPool[];
  missing: string[];
}

export interface DeskWalletHolding {
  mint: string;
  symbol: string;
  name: string;
  amount: number;
  valueUsd: number | null;
  priceUsd: number | null;
}

export interface DeskWalletResponse {
  address: string;
  /** The wallet's tokenized stocks that the desk covers, from CoinGecko's wallet balances. */
  holdings: DeskWalletHolding[];
  /** Every token CoinGecko valued in the wallet, for the total. */
  totalUsd: number | null;
}
