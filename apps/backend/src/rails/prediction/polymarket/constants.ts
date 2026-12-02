/**
 * Polymarket protocol constants (Polygon mainnet), from docs.polymarket.com/resources/contracts and
 * trading/wallets-auth (2026-11-28). Protocol constants, like CCTP's — not product ids.
 */
export const POLYMARKET = {
  chainId: 137,
  relayer: "https://relayer-v2.polymarket.com",
  clob: "https://clob.polymarket.com",
  depositWalletFactory: "0x00000000000Fb5C9ADea0298D729A0CB3823Cc07",
  pUSD: "0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB",
  positionManager: "0x006F54F7f9A22e0000CC2AB60031000000ae9fEF",
  conditionalTokens: "0x4D97DCd97eC945f40cF65F87097ACe5EA0476045",
  v2Exchange: "0xe3333700cA9d93003F00f0F71f8515005F6c00Aa",
  standardExchange: "0xE111180000d2663C0091e4f400237545B87B996B",
  negRiskExchange: "0xe2222d279d744050d28e00520010520000310F59",
  negRiskAdapter: "0xd91E80cF2E7be2e162c6513ceD06f1dD0dA35296",
  /** Session keys must be valid for exactly 180 days (relayer rejects other values). */
  sessionValiditySec: 180 * 86_400,
} as const;
