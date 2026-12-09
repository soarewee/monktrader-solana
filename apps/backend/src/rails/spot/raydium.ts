import { getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import type { ExecutableLeg, Position } from "../../domain/types.js";
import { getJson, postJson } from "../../lib/http.js";
import { sendAndConfirm, type SendOutcome } from "../../lib/solanaSend.js";
import { ATA_PROGRAM, TOKEN_PROGRAM } from "../../signers/programs.js";
import { QuoteRejected } from "../errors.js";
import { assertAssetClassMatchesTags, type TokenRegistry } from "../jupiter/tokens.js";
import { isSolanaTxSigner } from "../RailAdapter.js";
import type { Venue, VenueExecCtx, VenueQuote } from "../router/venue.js";

const API = "https://transaction-v1.raydium.io";
const SLIPPAGE_BPS = 50;
const QUOTE_TTL_MS = 20_000; // Raydium quotes are valid ~30 s
const USDC_DECIMALS = 6;

/** The owner's associated token account for a classic SPL mint (USDC). */
export async function associatedTokenAddress(owner: string, mint: string, tokenProgram = TOKEN_PROGRAM): Promise<string> {
  const enc = getAddressEncoder();
  const [pda] = await getProgramDerivedAddress({
    programAddress: ATA_PROGRAM as Address,
    seeds: [enc.encode(owner as Address), enc.encode(tokenProgram as Address), enc.encode(mint as Address)],
  });
  return pda;
}

interface Compute {
  success: boolean;
  msg?: string;
  data?: { outputAmount: string; priceImpactPct?: number; routePlan?: unknown[] };
}

export interface RaydiumSpotOptions {
  owner: string;
  quoteMint: string;
  /** Verifies the mint and the leg's asset class, exactly as on Jupiter (Raydium has no verified list). */
  tokens: TokenRegistry;
  rpcUrl: string;
  /** Mark price per token (Jupiter's price API). */
  mark: (mint: string) => Promise<number>;
  get?: (url: string) => Promise<unknown>;
  post?: (url: string, body: unknown) => Promise<unknown>;
  send?: (rpcUrl: string, signedBase64: string) => Promise<SendOutcome>;
  priorityMicroLamports?: number;
  now?: () => number;
}

/** Raydium Trade API as a spot venue: one route per quote, transactions we sign and land ourselves. Long-only. */
export class RaydiumSpotVenue implements Venue {
  readonly id = "raydium" as const;
  readonly rail = "spot" as const;
  readonly executable = true;
  private readonly now: () => number;

  constructor(private readonly opts: RaydiumSpotOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** Raydium routes any mint it has pools for; whether it does is learned at quote time. */
  async lists(_mint: string): Promise<boolean> {
    return true;
  }

  async quote(leg: ExecutableLeg): Promise<VenueQuote> {
    if (leg.side !== "long") throw new QuoteRejected("spot is long-only");
    const token = await this.opts.tokens.get(leg.productId);
    assertAssetClassMatchesTags(leg.assetClass, token.tags, token.symbol);
    const amount = Math.round(leg.notionalUsd * 10 ** USDC_DECIMALS);
    const qs = new URLSearchParams({ inputMint: this.opts.quoteMint, outputMint: token.mint, amount: String(amount), slippageBps: String(SLIPPAGE_BPS), txVersion: "V0" });
    const r = (await (this.opts.get ?? ((u) => getJson(u)))(`${API}/compute/swap-base-in?${qs}`)) as Compute;
    if (!r.success || !r.data) throw new QuoteRejected(`raydium: ${r.msg ?? "no route"}`);
    const size = Number(r.data.outputAmount) / 10 ** token.decimals;
    if (!(size > 0)) throw new QuoteRejected(`raydium: no output for ${token.symbol}`);
    const quotedAt = this.now();
    return {
      venue: this.id,
      score: leg.notionalUsd / size,
      productId: token.mint,
      side: "long",
      notionalUsd: leg.notionalUsd,
      // Pool fees are inside the output amount; no separate fee is charged.
      expectedPrice: leg.notionalUsd / size,
      expectedSize: size,
      feeUsd: 0,
      slippageBps: Math.abs(r.data.priceImpactPct ?? 0) * 100,
      quotedAt,
      expiresAt: quotedAt + QUOTE_TTL_MS,
      venueData: { swapResponse: r },
    };
  }

  async buildTx(_leg: ExecutableLeg, q: VenueQuote): Promise<{ transactions: string[] }> {
    const body = {
      computeUnitPriceMicroLamports: String(this.opts.priorityMicroLamports ?? 100_000),
      swapResponse: (q.venueData as { swapResponse: Compute }).swapResponse,
      txVersion: "V0",
      wallet: this.opts.owner,
      wrapSol: false,
      unwrapSol: false,
      inputAccount: await associatedTokenAddress(this.opts.owner, this.opts.quoteMint),
    };
    const r = (await (this.opts.post ?? ((u, b) => postJson(u, b)))(`${API}/transaction/swap-base-in`, body)) as { success: boolean; msg?: string; data?: { transaction: string }[] };
    if (!r.success || !r.data?.length) throw new QuoteRejected(`raydium build: ${r.msg ?? "no transaction"}`);
    return { transactions: r.data.map((d) => d.transaction) };
  }

  async submit(payload: unknown, q: VenueQuote, ctx: VenueExecCtx) {
    if (!isSolanaTxSigner(ctx.signer)) throw new Error("raydium submit requires a Solana signer");
    const send = this.opts.send ?? ((rpc, tx) => sendAndConfirm(rpc, tx));
    const empty = { filledSize: 0, avgPrice: 0, feeUsd: 0 };
    let last = "";
    for (const tx of (payload as { transactions: string[] }).transactions) {
      const out = await send(this.opts.rpcUrl, await ctx.signer.signBase64(tx));
      if (out.status === "rejected") return { ...empty, status: (last ? "unknown" : "rejected") as "unknown" | "rejected", ref: last, reason: out.error };
      if (out.status === "failed") return { ...empty, status: "rejected" as const, ref: out.signature, reason: out.error };
      if (out.status === "unknown") return { ...empty, status: "unknown" as const, ref: out.signature, reason: "sent but not confirmed in time" };
      last = out.signature;
    }
    return { status: "filled" as const, filledSize: q.expectedSize, avgPrice: q.expectedPrice, feeUsd: q.feeUsd, ref: last };
  }

  /** Spot holdings live in the user's wallet; the Jupiter venue reports and closes them, once. */
  async positions(_owner: string): Promise<Position[]> {
    return [];
  }

  async markPrice(leg: Pick<ExecutableLeg, "productId">): Promise<number> {
    return this.opts.mark(leg.productId);
  }
}
