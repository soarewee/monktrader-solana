/**
 * HIP-3 dexes (e.g. trade.xyz "xyz:") keep margin separately from the main dex for accounts in
 * standard (non-unified) mode. Moving USDC between one's own dexes is a user-signed `sendAsset`
 * (the main wallet must sign; agents and our Privy policy can't).
 */
export const dexOf = (coin: string) => (coin.includes(":") ? coin.split(":")[0]! : "");

export interface SpotMetaLite {
  tokens: { name: string; index: number; tokenId: string }[];
}

export function buildDexTransferParams(spotMeta: SpotMetaLite, p: { owner: string; fromDex: string; toDex: string; amountUsd: number }) {
  if (p.fromDex === p.toDex) throw new Error("source and destination dex are the same");
  if (!(p.amountUsd > 0)) throw new Error("amount must be positive");
  const usdc = spotMeta.tokens.find((t) => t.name === "USDC");
  if (!usdc) throw new Error("USDC not found in spotMeta");
  return {
    destination: p.owner as `0x${string}`,
    sourceDex: p.fromDex,
    destinationDex: p.toDex,
    token: `USDC:${usdc.tokenId}`,
    amount: String(Number(p.amountUsd.toFixed(6))),
  };
}
