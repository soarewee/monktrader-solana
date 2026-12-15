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

/** The same stock token on one chain: CoinGecko's onchain price there and how much liquidity its pools hold. */
export interface DeskChainVenue {
  /** CoinGecko asset platform id ("solana", "ethereum", …). */
  platform: string;
  /** CoinGecko onchain network id ("solana", "eth", …). */
  network: string;
  chain: string;
  address: string;
  price: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  /** False when CoinGecko's onchain price for this chain didn't load this time (the price is then unknown, not absent). */
  loaded: boolean;
}

/** One centralized exchange's market for the stock, from CoinGecko's tickers. */
export interface DeskExchangeVenue {
  exchange: string;
  pair: string;
  price: number | null;
  volume24hUsd: number | null;
  /** Bid-ask spread as a fraction. */
  spread: number | null;
  /** USD it takes to move the price up 2% (CoinGecko order book depth). */
  depthUpUsd: number | null;
  url: string | null;
}

/** Jupiter's quote for buying the stock on Solana with USDC: the price an order of this size fills at. */
export interface DeskFillQuote {
  amountUsd: number;
  /** USDC per token, after DEX swap fees. */
  fillPrice: number;
  priceImpact: number | null;
  /** DEXs the order is routed through. */
  route: string[];
}

export interface DeskVenuesResponse {
  coinId: string;
  /** CoinGecko market price, the reference every venue is compared with. */
  marketPrice: number | null;
  chains: DeskChainVenue[];
  exchanges: DeskExchangeVenue[];
  /** Jupiter quotes on Solana for a few order sizes; empty when Jupiter didn't answer. */
  solanaQuotes: DeskFillQuote[];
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

/** GET /api/desk/swap: Jupiter's live quote for buying a Solana token with USDC. A quote only; nothing is swapped. */
export interface DeskSwapQuote {
  mint: string;
  amountUsd: number;
  /** Tokens the order would receive. */
  tokens: number;
  /** USDC paid per token, after DEX swap fees. */
  fillPrice: number;
  /** Jupiter's USD price for the token, to compare the fill with. Null when Jupiter has none. */
  usdPrice: number | null;
  priceImpact: number | null;
  /** DEXs the order is routed through; empty for USDC itself, which needs no swap. */
  route: string[];
  quotedAt: number;
}

/** GET /api/desk/prices: Jupiter's USD price for a few Solana tokens. Tokens it doesn't price are left out. */
export interface DeskPricesResponse {
  prices: Record<string, number>;
  at: number;
}
