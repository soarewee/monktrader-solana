/**
 * Types the web app shares with the agent (apps/agent/src/basket.ts, compose.ts, agent.ts) and the finance backend
 * (apps/backend/docs/api.md). Kept by hand; if either side changes its contract, change it here too.
 */

export type Rail = "hyperliquid" | "jupiter-swap" | "jupiter-prediction" | "prediction";
export type PredictionVenue = "polymarket" | "limitless";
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
}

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

export interface TakeState {
  intent: Intent;
  asked: boolean;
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
  side: Side;
  size: number;
  entryPrice: number;
  feesUsd: number;
  openedAt: string | number;
  mark?: number;
  pnlUsd?: number;
}

export interface LivePosition {
  rail: Rail;
  productId: string;
  side: Side;
  size: number;
  entryPrice: number;
  markPrice: number;
  unrealizedPnlUsd: number;
}

export type OnboardingStage =
  | "needs_signer"
  | "needs_funding"
  | "needs_deposit"
  | "deposit_pending"
  | "needs_signature"
  | "ready"
  | "unsupported_account";

export interface PolymarketSignature {
  kind: "session" | "approvals";
  nonce: string;
  typedData: { domain: Record<string, unknown>; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> };
}

export interface Onboarding {
  stage: OnboardingStage;
  hyperliquid: { address: string; role: string; abstraction: string; unified: boolean; network?: string };
  solana: { address: string; usdc?: number; sol?: number };
  signers: { evm: boolean; solana: boolean };
  next: any;
  polymarket?: { stage: string; signatures?: PolymarketSignature[]; deadline?: number; depositWallet?: string };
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
}
