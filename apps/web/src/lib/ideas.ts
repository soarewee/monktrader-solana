/**
 * The four sample ideas the app shows people who don't know what to say yet: as photo cards on the home page
 * ("What if you could just say it?") and as Users' choice on Explore, with the basket each idea holds.
 *
 * The baskets are written by hand from the catalog, not taken from the agent: on these four sayings the demo agent
 * swaps names (it puts Accenture on an IBM perp and Brent on a natural gas perp), so its raw answer is not shown as
 * an example. Every product below is listed on the venue named next to it (Phoenix and Pacifica market lists,
 * Jupiter and Raydium token mints, Polymarket's market through Jupiter Prediction, Dec 6 2026). Weights are a
 * starting point; no returns are claimed.
 */

export type IdeaSide = "long" | "short" | "yes" | "no" | "deposit";

export interface IdeaPosition {
  /** What it is, in words people know. */
  name: string;
  /** The ticker or a short label for the outcome. */
  symbol: string;
  rail: "perp" | "spot" | "prediction" | "earn";
  productId: string;
  side: IdeaSide;
  /** Where it's held: a venue id from lib/logos VENUE_LOGOS. */
  venue: string;
  /** Share of the basket, in percent. */
  weight: number;
}

export interface Idea {
  say: string;
  topic: string;
  img: string;
  /** What the monk "searches" on the home card. */
  query: string;
  /** Tickers that rise over the home card's photo. */
  picks: [string, IdeaSide][];
  /** The basket behind the idea, shown on Explore. */
  basket: IdeaPosition[];
}

export const IDEAS: Idea[] = [
  {
    say: "Trump’s party lost the midterms. Which assets move?", topic: "Politics", img: "/ideas/politics.jpg", query: "midterms",
    picks: [["TRUMP", "short"], ["GOLD", "long"], ["TLT", "long"]],
    basket: [
      { name: "Gold", symbol: "GOLD", rail: "perp", productId: "GOLD", side: "long", venue: "phoenix", weight: 40 },
      { name: "Official Trump", symbol: "TRUMP", rail: "perp", productId: "TRUMP", side: "short", venue: "pacifica", weight: 30 },
      { name: "20+ year Treasuries", symbol: "TLT", rail: "perp", productId: "TLT", side: "long", venue: "phoenix", weight: 30 },
    ],
  },
  {
    say: "Which companies get hurt as AI improves?", topic: "AI", img: "/ideas/ai.jpg", query: "AI agents",
    picks: [["CRM", "short"], ["IBM", "short"], ["NVDA", "long"]],
    basket: [
      { name: "NVIDIA", symbol: "NVDAx", rail: "spot", productId: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", side: "long", venue: "raydium", weight: 40 },
      { name: "Salesforce", symbol: "CRM", rail: "perp", productId: "CRM", side: "short", venue: "phoenix", weight: 30 },
      { name: "IBM", symbol: "IBM", rail: "perp", productId: "IBM", side: "short", venue: "phoenix", weight: 30 },
    ],
  },
  {
    say: "Oil hits a record if Hormuz doesn’t reopen.", topic: "Energy", img: "/ideas/energy.jpg", query: "Strait of Hormuz",
    picks: [["WTI", "long"], ["GOLD", "long"]],
    basket: [
      { name: "WTI crude oil", symbol: "WTI", rail: "perp", productId: "WTI", side: "long", venue: "phoenix", weight: 45 },
      { name: "Crude oil all-time high by Mar 31, 2027", symbol: "Yes", rail: "prediction", productId: "POLY-5426238", side: "yes", venue: "polymarket", weight: 30 },
      { name: "Gold", symbol: "XAU", rail: "perp", productId: "XAU", side: "long", venue: "pacifica", weight: 25 },
    ],
  },
  {
    say: "If humanoid robots go mainstream by 2030, what should I buy?", topic: "Robotics", img: "/ideas/robotics.jpg", query: "humanoid robots",
    picks: [["TSLA", "long"], ["NVDA", "long"]],
    basket: [
      { name: "Tesla", symbol: "TSLA", rail: "perp", productId: "TSLA", side: "long", venue: "phoenix", weight: 35 },
      { name: "NVIDIA", symbol: "NVDA", rail: "perp", productId: "NVDA", side: "long", venue: "phoenix", weight: 35 },
      { name: "Figure AI (pre-IPO)", symbol: "FIGUREAI", rail: "spot", productId: "PreZad18qfPtbxNpMtMuAuX2zVpvkEU8DnJx56faCWd", side: "long", venue: "jupiter", weight: 30 },
    ],
  },
];
