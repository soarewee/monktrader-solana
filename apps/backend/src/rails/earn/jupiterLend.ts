import { AccountRole, type Address, type Instruction } from "@solana/kit";
import type { CatalogProduct } from "../../catalog/normalize.js";
import { compileUnsigned, latestBlockhash, type LatestBlockhash } from "../../lib/solanaTx.js";
import { ATA_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM } from "../../signers/programs.js";
import { associatedTokenAddress } from "../spot/raydium.js";
import type { ExecutableLeg, Position } from "../../domain/types.js";
import { sendAndConfirm, type SendOutcome } from "../../lib/solanaSend.js";
import { QuoteRejected } from "../errors.js";
import type { JupiterClient } from "../jupiter/client.js";
import { isSolanaTxSigner, type CloseResult } from "../RailAdapter.js";
import type { Venue, VenueExecCtx, VenueQuote } from "../router/venue.js";

export const JUPITER_LEND_PROGRAM = "jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9";
const BASE = "/lend/v1/earn";
const TOKENS_TTL_MS = 60_000;
const QUOTE_TTL_MS = 30_000;

/** One Jupiter Lend Earn market (`GET /lend/v1/earn/tokens`). Rates are bps; amounts are raw base units. */
export interface LendToken {
  address: string; // jlToken (share) mint
  symbol: string;
  decimals: number;
  assetAddress: string;
  asset: { address: string; symbol: string; decimals: number; price: string };
  convertToAssets: string; // assets per 10^decimals shares
  supplyRate: string;
  rewardsRate: string;
  totalRate: string;
  totalAssets: string;
}
interface LendPosition {
  token: LendToken;
  shares: string;
  underlyingAssets: string;
}

/** Earn is a cash product: Jupiter Lend's non-stablecoin markets (SOL) stay off it. */
const NOT_CASH = new Set(["WSOL", "SOL"]);
const isCash = (t: LendToken) => !NOT_CASH.has(t.asset.symbol.toUpperCase());

/** Earn markets for the catalog: product = the stablecoin you deposit. */
export function jupiterLendProducts(tokens: LendToken[]): CatalogProduct[] {
  return tokens.filter(isCash).map((t) => ({
    rail: "earn" as const, productId: t.assetAddress, venue: "jupiter-lend" as const, symbol: t.asset.symbol,
    name: `${t.asset.symbol} savings (Jupiter Lend, ${(Number(t.totalRate) / 100).toFixed(2)}% APY)`, assetClass: "cash" as const, kind: "earn" as const,
    shortable: false, entityKey: t.asset.symbol.toUpperCase(),
    liquidityUsd: (Number(t.totalAssets) / 10 ** t.asset.decimals) * Number(t.asset.price), volume24hUsd: 0,
  }));
}

export interface JupiterLendOptions {
  owner: string;
  /** Jupiter API (x-api-key); `get`/`post` take paths under https://api.jup.ag. */
  client?: JupiterClient;
  get?: (path: string) => Promise<unknown>;
  post?: (path: string, body: unknown) => Promise<unknown>;
  rpcUrl?: string;
  send?: (signedBase64: string) => Promise<SendOutcome>;
  blockhash?: () => Promise<LatestBlockhash>;
  now?: () => number;
}

interface ApiIx {
  programId: string;
  data: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
}
const fromApiIx = (i: ApiIx): Instruction => ({
  programAddress: i.programId as Address,
  data: new Uint8Array(Buffer.from(i.data, "base64")),
  accounts: i.accounts.map((k) => ({
    address: k.pubkey as Address,
    role: k.isSigner ? (k.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : k.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
  })),
});

/** Create the owner's associated token account for `mint` if missing (ATA CreateIdempotent; a no-op when it exists). */
async function createAtaIdempotent(owner: string, mint: string, tokenProgram = TOKEN_PROGRAM): Promise<Instruction> {
  const ata = await associatedTokenAddress(owner, mint, tokenProgram);
  return {
    programAddress: ATA_PROGRAM as Address,
    data: new Uint8Array([1]),
    accounts: [
      { address: owner as Address, role: AccountRole.WRITABLE_SIGNER },
      { address: ata as Address, role: AccountRole.WRITABLE },
      { address: owner as Address, role: AccountRole.READONLY },
      { address: mint as Address, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM as Address, role: AccountRole.READONLY },
      { address: tokenProgram as Address, role: AccountRole.READONLY },
    ],
  };
}

/**
 * Jupiter Lend Earn: deposit a stablecoin, receive jlToken shares that grow in value. Size = shares, price = value of
 * one share in USD, so a paper position marked at the live share price earns the real yield. No fees.
 */
export class JupiterLendVenue implements Venue {
  readonly id = "jupiter-lend" as const;
  readonly rail = "earn" as const;
  readonly executable = true;
  private readonly now: () => number;
  private cache?: { at: number; tokens: Promise<LendToken[]> };

  constructor(private readonly opts: JupiterLendOptions) {
    this.now = opts.now ?? Date.now;
  }

  private get(path: string): Promise<unknown> {
    if (this.opts.get) return this.opts.get(path);
    const [p, q] = path.split("?");
    return this.opts.client!.get(p!, Object.fromEntries(new URLSearchParams(q ?? "")));
  }
  private post(path: string, body: unknown): Promise<unknown> {
    return this.opts.post ? this.opts.post(path, body) : this.opts.client!.post(path, body);
  }

  private tokens(): Promise<LendToken[]> {
    if (this.cache && this.now() - this.cache.at < TOKENS_TTL_MS) return this.cache.tokens;
    const tokens = this.get(`${BASE}/tokens`) as Promise<LendToken[]>;
    this.cache = { at: this.now(), tokens };
    tokens.catch(() => (this.cache = undefined));
    return tokens;
  }
  private async market(asset: string): Promise<LendToken | undefined> {
    return (await this.tokens()).find((t) => t.assetAddress === asset && isCash(t));
  }
  private static sharePrice(t: LendToken): number {
    return (Number(t.convertToAssets) / 10 ** t.decimals) * Number(t.asset.price);
  }

  /** The jlToken (share) mints, so the spot venue leaves them to this venue. */
  async shareMints(): Promise<Set<string>> {
    return new Set((await this.tokens()).map((t) => t.address));
  }

  async lists(asset: string): Promise<boolean> {
    return !!(await this.market(asset));
  }

  async quote(leg: ExecutableLeg): Promise<VenueQuote> {
    if (leg.assetClass !== "cash") throw new QuoteRejected("earn legs are cash");
    const t = await this.market(leg.productId);
    if (!t) throw new QuoteRejected(`jupiter lend has no earn market for ${leg.productId}`);
    const price = JupiterLendVenue.sharePrice(t);
    const apyBps = Number(t.totalRate);
    const quotedAt = this.now();
    return {
      venue: this.id,
      score: -apyBps,
      productId: leg.productId,
      side: "long",
      notionalUsd: leg.notionalUsd,
      expectedPrice: price,
      expectedSize: leg.notionalUsd / price,
      feeUsd: 0,
      slippageBps: 0,
      quotedAt,
      expiresAt: quotedAt + QUOTE_TTL_MS,
      venueData: { apyBps, supplyBps: Number(t.supplyRate), rewardsBps: Number(t.rewardsRate), shareMint: t.address, assetDecimals: t.asset.decimals },
    };
  }

  /**
   * The deposit needs the wallet's jlToken account to exist (the program does not create it: AccountNotInitialized on a
   * fresh wallet, seen 2026-12-03), so the tx creates it idempotently first. We compile it ourselves from the
   * instructions endpoint.
   */
  async buildTx(leg: ExecutableLeg, q: VenueQuote): Promise<{ transaction: string }> {
    const d = q.venueData as { assetDecimals: number; shareMint: string };
    const r = (await this.post(`${BASE}/deposit-instructions`, { asset: leg.productId, amount: String(Math.round(leg.notionalUsd * 10 ** d.assetDecimals)), signer: this.opts.owner })) as { instructions?: ApiIx[] };
    if (!r.instructions?.length) throw new QuoteRejected("jupiter lend returned no deposit instructions");
    const latest = await (this.opts.blockhash ?? (() => latestBlockhash(this.opts.rpcUrl ?? "")))();
    return { transaction: compileUnsigned(this.opts.owner, latest, [await createAtaIdempotent(this.opts.owner, d.shareMint), ...r.instructions.map(fromApiIx)]) };
  }

  private send(signed: string): Promise<SendOutcome> {
    return this.opts.send ? this.opts.send(signed) : sendAndConfirm(this.opts.rpcUrl ?? "", signed);
  }

  async submit(payload: unknown, q: VenueQuote, ctx: VenueExecCtx) {
    if (!isSolanaTxSigner(ctx.signer)) throw new Error("jupiter lend submit requires a Solana signer");
    const out = await this.send(await ctx.signer.signBase64((payload as { transaction: string }).transaction));
    const empty = { filledSize: 0, avgPrice: 0, feeUsd: 0 };
    if (out.status === "confirmed") return { status: "filled" as const, filledSize: q.expectedSize, avgPrice: q.expectedPrice, feeUsd: 0, ref: out.signature };
    if (out.status === "unknown") return { ...empty, status: "unknown" as const, ref: out.signature, reason: "sent but not confirmed in time" };
    return { ...empty, status: "rejected" as const, ref: out.status === "failed" ? out.signature : "", reason: out.error };
  }

  private async held(owner: string): Promise<LendPosition[]> {
    const ps = (await this.get(`${BASE}/positions?users=${owner}`)) as LendPosition[];
    return ps.filter((p) => Number(p.shares) > 0);
  }

  async positions(owner: string): Promise<Position[]> {
    return (await this.held(owner)).map((p) => ({
      rail: this.rail, productId: p.token.assetAddress, side: "long" as const, size: Number(p.shares) / 10 ** p.token.decimals,
      entryPrice: NaN, markPrice: JupiterLendVenue.sharePrice(p.token), unrealizedPnlUsd: NaN,
    }));
  }

  async markPrice(leg: Pick<ExecutableLeg, "productId">): Promise<number> {
    const t = await this.market(leg.productId);
    if (!t) throw new QuoteRejected(`jupiter lend has no earn market for ${leg.productId}`);
    return JupiterLendVenue.sharePrice(t);
  }

  /** Live exit: redeem every share back to the stablecoin. Large exits can be limited by Jupiter's withdrawal curve. */
  async closeAll(ctx: VenueExecCtx): Promise<CloseResult[]> {
    if (!isSolanaTxSigner(ctx.signer)) throw new Error("jupiter lend close requires a Solana signer");
    const out: CloseResult[] = [];
    for (const p of await this.held(ctx.owner)) {
      const productId = p.token.assetAddress;
      try {
        const r = (await this.post(`${BASE}/redeem`, { asset: productId, signer: ctx.owner, shares: p.shares })) as { transaction?: string };
        if (!r.transaction) throw new Error("no redeem transaction returned");
        const s = await this.send(await ctx.signer.signBase64(r.transaction));
        out.push(s.status === "confirmed"
          ? { rail: this.rail, productId, status: "closed", ref: s.signature }
          : s.status === "unknown"
            ? { rail: this.rail, productId, status: "unknown", ref: s.signature, reason: "sent but not confirmed in time" }
            : { rail: this.rail, productId, status: "rejected", ref: s.status === "failed" ? s.signature : "", reason: s.error });
      } catch (e) {
        out.push({ rail: this.rail, productId, status: "unknown", reason: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  }
}
