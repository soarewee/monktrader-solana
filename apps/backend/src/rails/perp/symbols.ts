/**
 * One product key per perp across venues, so the router compares the same contract. Venues spell some markets
 * differently (gold is GOLD or XAU, crude is WTIOIL or CL). Per-thousand contracts (kBONK, 1000BONK) are a different
 * unit from BONK, so they keep their own key.
 */
const ALIASES: Record<string, string> = {
  XAU: "GOLD",
  XAUUSD: "GOLD",
  XAG: "SILVER",
  XAGUSD: "SILVER",
  WTIOIL: "WTI",
  CL: "WTI",
  OIL: "WTI",
  USOIL: "WTI",
  SKHYNIX: "SKHY",
};

export function canonicalPerp(symbol: string): string {
  const s = symbol.trim().replace(/[-_](PERP|USD|USDC)$/i, "");
  const thousand = /^k[A-Z0-9]/.test(s) ? s.slice(1) : /^1000[A-Za-z]/.test(s) ? s.slice(4) : undefined;
  if (thousand) return `k${thousand.toUpperCase()}`;
  const u = s.toUpperCase();
  return ALIASES[u] ?? u;
}

/** The ticker the agent's menu shows for a perp product (kBONK trades BONK exposure). */
export function perpEntityKey(canonical: string): string {
  return canonical.startsWith("k") ? canonical.slice(1) : canonical;
}

/** The venue's own symbol for a canonical product, among the symbols it lists. */
export function venueSymbol(canonical: string, venueSymbols: readonly string[]): string | undefined {
  return venueSymbols.find((s) => canonicalPerp(s) === canonical);
}
