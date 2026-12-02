import type { ExecutableLeg, Fill, Position, PreparedTx, Quote, Rail } from "../domain/types.js";

/**
 * Signs a prepared tx. Implementations: local dev key (testnet/Surfpool), later Privy server signer.
 * Adapters never hold keys themselves.
 */
export interface Signer {
  kind: "evm" | "solana";
  address: string;
  /** Returns whatever the rail needs to submit (HL: signature object, Solana: signed tx base64). */
  sign(prepared: PreparedTx): Promise<unknown>;
}

/** EVM signer exposing a viem-compatible account (local key or Privy `createViemAccount`). */
export interface EvmWalletSigner extends Signer {
  kind: "evm";
  wallet: unknown;
}

/** Solana signer that (partially) signs a base64 wire transaction (local key or Privy). */
export interface SolanaTxSigner extends Signer {
  kind: "solana";
  signBase64(txBase64: string): Promise<string>;
}

export const isEvmWalletSigner = (s: Signer): s is EvmWalletSigner =>
  s.kind === "evm" && (s as Partial<EvmWalletSigner>).wallet != null;

export const isSolanaTxSigner = (s: Signer): s is SolanaTxSigner =>
  s.kind === "solana" && typeof (s as Partial<SolanaTxSigner>).signBase64 === "function";

/**
 * Every rail implements the same pipeline:
 *   quote(leg) → buildTx(leg, quote) → (simulateFill | submit) → status → positions
 *
 * Paper and live share quote + buildTx exactly; only the final step differs.
 */
export interface RailAdapter {
  readonly rail: Rail;
  quote(leg: ExecutableLeg): Promise<Quote>;
  buildTx(leg: ExecutableLeg, quote: Quote): Promise<PreparedTx>;
  /** Paper mode: virtual fill against real market data. Must not touch the network's write path. */
  simulateFill(prepared: PreparedTx): Promise<Fill>;
  /** Live mode: sign with the provided signer and submit. */
  submit(prepared: PreparedTx, signer: Signer): Promise<Fill>;
  status(fill: Fill): Promise<Fill>;
  positions(owner: string): Promise<Position[]>;
  /** Current exit-side price for mark-to-market (paper PnL). Always from mainnet data. */
  markPrice(leg: Pick<ExecutableLeg, "productId" | "outcome" | "venue">): Promise<number>;
  /** Live: close every open position this owner holds on the rail (exit / "close all"). */
  closeAll?(ctx: { owner: string; signer: Signer }, opts?: { onlyMints?: string[] }): Promise<CloseResult[]>;
}

export interface CloseResult {
  rail: Rail;
  productId: string;
  /** closed = filled; submitted = sent, venue fills async (prediction keeper); unknown = sent, outcome unconfirmed. */
  status: "closed" | "partial" | "submitted" | "rejected" | "unknown";
  ref?: string;
  reason?: string;
}
