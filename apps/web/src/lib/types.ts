/**
 * Types the web app shares with the agent (apps/agent/src/basket.ts, compose.ts, agent.ts) and the finance backend
 * (apps/backend/docs/api.md). Kept by hand; if either side changes its contract, change it here too.
 */

/**
 * The backend's category rails; each picks the best venue for the product. `lp` (a Meteora pool, productId = the
 * pool) and `loop` (a Kamino Lend loop, productId = the stock) put a stock to work; practice money only for now.
 */
export type Rail = "perp" | "spot" | "earn" | "prediction" | "lp" | "loop";
/** Venues the backend routes to (a quote names the one it picked). */
export type Venue = "jupiter" | "raydium" | "phoenix" | "pacifica" | "jupiter-lend" | "kamino" | "meteora" | "kamino-lend";
export type PredictionVenue = Venue;
export type AssetClass = "equity" | "private" | "crypto" | "commodity" | "fx" | "rates" | "prediction";
export type Side = "long" | "short";
export type Outcome = "yes" | "no";

export interface BasketLeg {
  id: string;
  entity: string;
  productId: string;
  rail: Rail;
  assetClass: AssetClass;
  side: Side;
  outcome?: Outcome;
  venue?: PredictionVenue;
  /** Loop legs: exposure over the money put in (2 = $100 holds $200 of the stock). */
  leverage?: number;
  weight: number;
  sources: string[];
  decisionTag?: string;
}

export interface Basket {
  id: string;
  notionalUsd: number;
  legs: BasketLeg[];
}

export interface Evidence {
  url: string;
  title: string;
  quote: string;
}

export interface Product {
  rail: Rail;
  productId: string;
  assetClass: AssetClass;
  symbol: string;
  name: string;
  kind: "perp" | "spot";
  shortable: boolean;
  liquidityUsd?: number;
  venue?: string;
}

export interface ProposedLeg extends BasketLeg {
  why: string;
  path: string[];
  evidence: Evidence;
  productName: string;
  product?: Product;
  alternatives: Product[];
  /** An lp or loop leg made from a plain holding on this device: the holding, to go back to it. */
  held?: HeldAs;
}

/** The plain holding an lp or loop leg was made from. */
export type HeldAs = Pick<ProposedLeg, "id" | "rail" | "productId" | "productName" | "product" | "venue" | "alternatives">;

export interface DroppedLink {
  entity: string;
  side: Side;
  reason: string;
}

export interface Intent {
  theme: string;
  stance: "long" | "short" | "mixed";
  amountUsd: number | null;
  horizon: string | null;
  mode: "paper" | "live" | null;
  exclude: string[];
}

export interface Proposal {
  intent: Intent & { amountUsd: number; mode: "paper" | "live" };
  basket: Basket;
  legs: ProposedLeg[];
  dropped: DroppedLink[];
}

/** The take as read so far. Sent back with the next line, so "leave out Tesla" changes this take instead of starting a new one. */
export interface TakeState {
  intent: Intent;
}

export type TakeTurn =
  | { kind: "question"; question: string; state: TakeState; options?: string[] }
  | { kind: "proposal"; proposal: Proposal; notes: string[]; text?: string };

export type EditOp = { type: "remove" | "flip"; legId: string } | { type: "weight"; legId: string; weight: number };

/** One leg's quote from the backend (`POST /v1/baskets/quote`) or the agent's quote screen. */
export interface LegQuote {
  expectedPrice: number;
  expectedSize: number;
  feeUsd: number;
  slippageBps?: number;
  sponsored?: boolean;
  /** lp and loop legs: what the position runs on. */
  terms?: LegTerms;
}

/** The backend's `Quote.terms` (apps/backend/src/domain/types.ts). Rates are yearly fractions. */
export interface LegTerms {
  /** What the money put in earns (+) or pays (−) a year besides the price: pool fees, or deposit yield minus loan interest. */
  carryApy: number;
  leverage?: number;
  borrowApy?: number;
  supplyApy?: number;
  ltv?: number;
  maxLtv?: number;
  market?: string;
  pair?: [string, string];
  pairMints?: [string, string];
  tvlUsd?: number;
}

export interface Sponsorship {
  sponsored: true;
  advertiser: { name: string; id: string };
  disclosure: string;
  userPaybackUsd: number;
}

export interface QuoteRow {
  legId: string;
  notionalUsd?: number;
  quote?: LegQuote;
  error?: string;
  sponsored?: Sponsorship;
}

export interface QuoteView {
  legs: QuoteRow[];
  warnings: string[];
  totals: { notionalUsd: number; feeUsd: number; userPaybackUsd?: number };
  /** When the agent moved a leg to its sponsor's venue, this is the basket to execute. */
  basket?: Basket;
}

export type LegStatus = "filled" | "partial" | "pending" | "rejected" | "unknown" | "error";

export interface ExecResult {
  legId: string;
  rail: Rail;
  status: LegStatus;
  fill?: { filledSize?: number; avgPrice?: number; feeUsd?: number };
  error?: string;
  warning?: string;
}

export interface PaperRow {
  basketId: string;
  legId: string;
  rail: Rail;
  productId: string;
  outcome?: Outcome;
  /** The venue the leg filled on, when the backend's router named one. */
  venue?: string;
  side: Side;
  size: number;
  entryPrice: number;
  feesUsd: number;
  openedAt: string | number;
  mark?: number;
  pnlUsd?: number;
  /** When the backend read this price from the venue (ms). Old means the venue failed and this is its last price. */
  markAt?: number;
  /** Set on a position of a stopped take (`GET /v1/paper/closed`): the price it was closed at and when. */
  exitPrice?: number;
  closedAt?: number;
  /** Loop positions: size·entry is the whole exposure; the money put in is that over `leverage`. */
  leverage?: number;
  /** lp and loop positions: the yearly rate counted into `pnlUsd` besides the price. */
  carryApy?: number;
}

export interface LivePosition {
  rail: Rail;
  /** The venue holding it; productId "collateral" is idle margin at a perp venue. */
  venue?: Venue;
  productId: string;
  side: Side;
  size: number;
  entryPrice: number;
  markPrice: number;
  unrealizedPnlUsd: number;
}

/** Solana-only setup: accept the terms, delegate the server signer, then hold USDC and a little SOL. */
export type OnboardingStage = "needs_terms" | "needs_signer" | "needs_funding" | "ready";

export interface Onboarding {
  stage: OnboardingStage;
  /** needs_signer: { signerId, policyId }; needs_funding: { address, minUsdc, minSol }; ready: null. */
  next: any;
  address: string;
  usdc: number;
  sol: number;
  signerInfo: { signerId: string; policyId: string };
  /** The terms version the user must accept (GET /v1/terms has its text). */
  termsVersion?: string;
}

/** A take as this device remembers it. The agent keeps no conversation, so the client holds all of it. */
export interface ChatMessage {
  role: "user" | "agent";
  text: string;
  kind?: "question" | "proposal" | "error" | "note";
  options?: string[];
  at: number;
}

export interface Take {
  id: string;
  createdAt: number;
  title: string;
  messages: ChatMessage[];
  state?: TakeState;
  proposal?: Proposal;
  notes?: string[];
  amountUsd: number;
  fund: "practice" | "real";
  status: "draft" | "active";
  activatedAt?: number;
  /** When the agent request started; cleared when it answers. A reply can take minutes. */
  pending?: number;
  /** When this take last changed (ms). The account keeps the newer copy when two devices disagree. */
  updatedAt?: number;
  /** "Invest again" was pressed: the take is still running, and its page shows the amount step once more. */
  again?: boolean;
}
