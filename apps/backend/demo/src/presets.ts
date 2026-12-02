/** Example baskets as the agent would produce them (weights + real product IDs); amount comes from the user. */
export interface PresetLeg {
  id: string;
  entity: string;
  productId: string;
  rail: "hyperliquid" | "jupiter-swap" | "jupiter-prediction";
  assetClass: "crypto" | "equity" | "private" | "commodity" | "prediction";
  side: "long" | "short";
  outcome?: "yes" | "no";
  weight: number;
  why: string;
}
export interface Preset {
  id: string;
  name: string;
  prompt: string;
  thesis: string;
  legs: PresetLeg[];
}

export const PRESETS: Preset[] = [
  {
    id: "ai-bubble-pops",
    name: "AI bubble pops",
    prompt: "The AI bubble is about to burst",
    thesis: "Bet against the AI trade: short the chip leader and crypto beta, hide in gold, and hedge with a BTC drawdown market.",
    legs: [
      { id: "short-nvda", entity: "NVIDIA", productId: "xyz:NVDA", rail: "hyperliquid", assetClass: "equity", side: "short", weight: 0.35, why: "the purest AI-capex stock" },
      { id: "short-btc", entity: "Bitcoin", productId: "BTC", rail: "hyperliquid", assetClass: "crypto", side: "short", weight: 0.15, why: "risk assets sell off together" },
      { id: "long-gold", entity: "Gold", productId: "xyz:GOLD", rail: "hyperliquid", assetClass: "commodity", side: "long", weight: 0.25, why: "classic flight to safety" },
      { id: "long-tslax", entity: "Tesla (xStocks)", productId: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", rail: "jupiter-swap", assetClass: "equity", side: "long", weight: 0.1, why: "real-economy EV demand, less AI-priced" },
      { id: "yes-btc-dip", entity: "BTC dips to $50k", productId: "POLY-1339767", rail: "jupiter-prediction", assetClass: "prediction", side: "long", outcome: "yes", weight: 0.15, why: "pays out if the crash reaches crypto" },
    ],
  },
  {
    id: "bullish-elon",
    name: "Bullish on Elon",
    prompt: "I'm bullish on Elon Musk",
    thesis: "Everything Elon touches: Tesla two ways (perp + tokenized stock) and his favourite memecoin.",
    legs: [
      { id: "long-tsla-perp", entity: "Tesla", productId: "xyz:TSLA", rail: "hyperliquid", assetClass: "equity", side: "long", weight: 0.5, why: "leveraged exposure to the core company" },
      { id: "long-tslax", entity: "Tesla (xStocks)", productId: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", rail: "jupiter-swap", assetClass: "equity", side: "long", weight: 0.25, why: "spot ownership, no funding costs" },
      { id: "long-doge", entity: "Dogecoin", productId: "DOGE", rail: "hyperliquid", assetClass: "crypto", side: "long", weight: 0.25, why: "moves on every Elon tweet" },
    ],
  },
  {
    id: "btc-eth-pair",
    name: "BTC over ETH",
    prompt: "Bitcoin will outperform Ethereum",
    thesis: "Market-neutral pair trade: long BTC, short ETH in equal size — profits only from the relative move.",
    legs: [
      { id: "long-btc", entity: "Bitcoin", productId: "BTC", rail: "hyperliquid", assetClass: "crypto", side: "long", weight: 0.5, why: "the stronger asset in this view" },
      { id: "short-eth", entity: "Ethereum", productId: "ETH", rail: "hyperliquid", assetClass: "crypto", side: "short", weight: 0.5, why: "funds the long and removes market direction" },
    ],
  },
];

/** Minimum all-venue basket for live verification: one leg on each rail — use $17. */
PRESETS.push({
  id: "live-test",
  name: "Live test (all venues)",
  prompt: "Small live test across every venue",
  thesis: "One leg on each rail at the smallest sizes the venues allow — use $17: Hyperliquid BTC $10.20 (min $10), Polymarket $5.44 (min $5), Jupiter TSLAx $1.36.",
  legs: [
    { id: "long-btc", entity: "Bitcoin", productId: "BTC", rail: "hyperliquid", assetClass: "crypto", side: "long", weight: 0.6, why: "Hyperliquid perp leg (min $10)" },
    { id: "yes-btc-dip", entity: "BTC dips to $50k", productId: "POLY-1339767", rail: "jupiter-prediction", assetClass: "prediction", side: "long", outcome: "yes", weight: 0.32, why: "Polymarket leg via Jupiter (min $5)" },
    { id: "long-tslax", entity: "Tesla (xStocks)", productId: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", rail: "jupiter-swap", assetClass: "equity", side: "long", weight: 0.08, why: "Jupiter swap leg on Solana (no minimum)" },
  ],
});

export function toBasket(p: Preset, amountUsd: number) {
  return {
    id: p.id,
    notionalUsd: amountUsd,
    legs: p.legs.map(({ why, ...l }) => ({ ...l, sources: [why] })),
  };
}

export function venueLabel(l: Pick<PresetLeg, "rail" | "productId" | "assetClass">): string {
  if (l.rail === "hyperliquid") return l.productId.startsWith("xyz:") ? "Hyperliquid · stock/commodity perp (trade.xyz)" : "Hyperliquid · crypto perp";
  if (l.rail === "jupiter-swap") return l.assetClass === "equity" ? "Solana · tokenized stock (xStocks via Jupiter)" : "Solana · token swap (Jupiter)";
  return "Polymarket via Jupiter prediction markets";
}

/** Venue minimums: HL orders ≥ $10, prediction orders ≥ $5. */
export function legMinimum(l: Pick<PresetLeg, "rail">): number {
  return l.rail === "hyperliquid" ? 10 : l.rail === "jupiter-prediction" ? 5 : 1;
}
