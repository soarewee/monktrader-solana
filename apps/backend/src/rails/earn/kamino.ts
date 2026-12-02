import type { CatalogProduct } from "../../catalog/normalize.js";
import type { ExecutableLeg, Position } from "../../domain/types.js";
import { getJson, postJson } from "../../lib/http.js";
import { sendAndConfirm, type SendOutcome } from "../../lib/solanaSend.js";
import { latestBlockhash, rebuildTransaction, rpcLookupTables } from "../../lib/solanaTx.js";
import { QuoteRejected } from "../errors.js";
import { isSolanaTxSigner, type CloseResult } from "../RailAdapter.js";
import type { Venue, VenueExecCtx, VenueQuote } from "../router/venue.js";

export const KAMINO_API = "https://api.kamino.finance";
export const KAMINO_VAULT_PROGRAM = "KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd";
export const KAMINO_FARMS_PROGRAM = "FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr";
const CACHE_TTL_MS = 60_000;
const QUOTE_TTL_MS = 30_000;

interface KVault {
  address: string;
  state: { tokenMint: string; tokenMintDecimals: number; sharesMint: string; sharesMintDecimals: number; name?: string };
}
interface KMetrics {
  apy: string;
  sharePrice: string;
  tokensPerShare: string;
  tokensInvestedUsd: string;
  tokensAvailableUsd: string;
}
interface Curated {
  vault: KVault;
  metrics: KMetrics;
}

export interface KaminoEarnOptions {
  owner: string;
  /** Curated vault addresses (KAMINO_VAULTS): only liquid, open, non-test vaults. */
  vaults: string[];
  rpcUrl?: string;
  get?: (path: string) => Promise<unknown>;
  post?: (path: string, body: unknown) => Promise<unknown>;
  send?: (signedBase64: string) => Promise<SendOutcome>;
  /** Re-issues Kamino's prebuilt tx with our blockhash and priority fee (default: decompile via RPC lookup tables). */
  rebuild?: (txBase64: string, o: { dropCloseAccount: boolean }) => Promise<string>;
  now?: () => number;
}

/** Kamino deposits use ~250k CU; a prebuilt tx without a priority fee was seen sitting unlanded (2026-12-03). */
const KAMINO_COMPUTE_UNITS = 400_000;
const KAMINO_PRIORITY_MICROLAMPORTS = 100_000;

/** Kamino Earn (kVaults): curator-managed single-asset vaults. Size = vault shares, price = USD per share. */
export class KaminoEarnVenue implements Venue {
  readonly id = "kamino" as const;
  readonly rail = "earn" as const;
  readonly executable = true;
  private readonly now: () => number;
  private cache?: { at: number; vaults: Promise<Curated[]> };

  constructor(private readonly opts: KaminoEarnOptions) {
    this.now = opts.now ?? Date.now;
  }

  private get(path: string) {
    return (this.opts.get ?? ((p) => getJson(`${KAMINO_API}${p}`)))(path);
  }
  private post(path: string, body: unknown) {
    return (this.opts.post ?? ((p, b) => postJson(`${KAMINO_API}${p}`, b)))(path, body);
  }

  /** Curated vaults with live metrics; a vault that fails to load is skipped. */
  curated(): Promise<Curated[]> {
    if (this.cache && this.now() - this.cache.at < CACHE_TTL_MS) return this.cache.vaults;
    const vaults = Promise.allSettled(
      this.opts.vaults.map(async (a) => ({
        vault: { ...((await this.get(`/kvaults/vaults/${a}`)) as KVault), address: a },
        metrics: (await this.get(`/kvaults/vaults/${a}/metrics`)) as KMetrics,
      })),
    ).then((rs) => rs.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])));
    this.cache = { at: this.now(), vaults };
    return vaults;
  }

  /** The share mints of the curated vaults (so the spot venue leaves them alone). */
  async shareMints(): Promise<Set<string>> {
    return new Set((await this.curated()).map((c) => c.vault.state.sharesMint));
  }

  private async best(asset: string): Promise<Curated | undefined> {
    return (await this.curated())
      .filter((c) => c.vault.state.tokenMint === asset)
      .sort((a, b) => Number(b.metrics.apy) - Number(a.metrics.apy))[0];
  }

  async lists(asset: string): Promise<boolean> {
    return !!(await this.best(asset));
  }

  async quote(leg: ExecutableLeg): Promise<VenueQuote> {
    if (leg.assetClass !== "cash") throw new QuoteRejected("earn legs are cash");
    const c = await this.best(leg.productId);
    if (!c) throw new QuoteRejected(`no curated kamino vault for ${leg.productId}`);
    const price = Number(c.metrics.sharePrice);
    const apyBps = Number(c.metrics.apy) * 10_000;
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
      venueData: { vault: c.vault.address, apyBps, decimals: c.vault.state.tokenMintDecimals, instantlyAvailableUsd: Number(c.metrics.tokensAvailableUsd) },
    };
  }

  async buildTx(leg: ExecutableLeg, q: VenueQuote): Promise<{ transaction: string }> {
    const d = q.venueData as { vault: string; decimals: number };
    const amount = String(Number(leg.notionalUsd.toFixed(d.decimals)));
    const r = (await this.post("/ktx/kvault/deposit", { wallet: this.opts.owner, kvault: d.vault, amount })) as { transaction?: string };
    if (!r.transaction) throw new QuoteRejected("kamino returned no deposit transaction");
    return { transaction: await this.rebuild(r.transaction, false) };
  }

  private async rebuild(txBase64: string, dropCloseAccount: boolean): Promise<string> {
    if (this.opts.rebuild) return this.opts.rebuild(txBase64, { dropCloseAccount });
    const rpc = this.opts.rpcUrl ?? "";
    return rebuildTransaction(txBase64, {
      latest: await latestBlockhash(rpc), lookupTables: rpcLookupTables(rpc),
      microLamports: KAMINO_PRIORITY_MICROLAMPORTS, computeUnits: KAMINO_COMPUTE_UNITS, dropCloseAccount,
    });
  }

  private send(signed: string): Promise<SendOutcome> {
    return this.opts.send ? this.opts.send(signed) : sendAndConfirm(this.opts.rpcUrl ?? "", signed);
  }

  async submit(payload: unknown, q: VenueQuote, ctx: VenueExecCtx) {
    if (!isSolanaTxSigner(ctx.signer)) throw new Error("kamino submit requires a Solana signer");
    const out = await this.send(await ctx.signer.signBase64((payload as { transaction: string }).transaction));
    const empty = { filledSize: 0, avgPrice: 0, feeUsd: 0 };
    if (out.status === "confirmed") return { status: "filled" as const, filledSize: q.expectedSize, avgPrice: q.expectedPrice, feeUsd: 0, ref: out.signature };
    if (out.status === "unknown") return { ...empty, status: "unknown" as const, ref: out.signature, reason: "sent but not confirmed in time" };
    return { ...empty, status: "rejected" as const, ref: out.status === "failed" ? out.signature : "", reason: out.error };
  }

  /** Shares in curated vaults, staked in the farm or not (the wallet's share-token balance alone can read 0). */
  private async held(owner: string): Promise<{ c: Curated; shares: string }[]> {
    const ps = (await this.get(`/kvaults/users/${owner}/positions`)) as { vaultAddress: string; totalShares: string }[];
    const curated = await this.curated();
    return ps.flatMap((p) => {
      const c = curated.find((x) => x.vault.address === p.vaultAddress);
      return c && Number(p.totalShares) > 0 ? [{ c, shares: p.totalShares }] : [];
    });
  }

  async positions(owner: string): Promise<Position[]> {
    return (await this.held(owner)).map(({ c, shares }) => ({
      rail: this.rail, productId: c.vault.state.tokenMint, side: "long" as const, size: Number(shares),
      entryPrice: NaN, markPrice: Number(c.metrics.sharePrice), unrealizedPnlUsd: NaN,
    }));
  }

  /**
   * Live exit: withdraw every share (the API's `amount` is in shares). The full exit closes the emptied share account
   * with a top-level CloseAccount, which the rebuild drops. Exits beyond the vault's idle buffer can be delayed.
   */
  async closeAll(ctx: VenueExecCtx): Promise<CloseResult[]> {
    if (!isSolanaTxSigner(ctx.signer)) throw new Error("kamino close requires a Solana signer");
    const out: CloseResult[] = [];
    for (const { c, shares } of await this.held(ctx.owner)) {
      const productId = c.vault.state.tokenMint;
      try {
        const r = (await this.post("/ktx/kvault/withdraw", { wallet: ctx.owner, kvault: c.vault.address, amount: shares })) as { transaction?: string };
        if (!r.transaction) throw new Error("kamino returned no withdraw transaction");
        const s = await this.send(await ctx.signer.signBase64(await this.rebuild(r.transaction, true)));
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

  async markPrice(leg: Pick<ExecutableLeg, "productId">): Promise<number> {
    const c = await this.best(leg.productId);
    if (!c) throw new QuoteRejected(`no curated kamino vault for ${leg.productId}`);
    return Number(c.metrics.sharePrice);
  }
}

/** Curated Kamino vaults for the catalog; `symbolOf` names the deposited asset (its menu ticker). */
export async function kaminoProducts(venue: KaminoEarnVenue, symbolOf: (mint: string) => string | undefined): Promise<CatalogProduct[]> {
  return (await venue.curated()).flatMap((c) => {
    const symbol = symbolOf(c.vault.state.tokenMint);
    return symbol ? [{
    rail: "earn" as const, productId: c.vault.state.tokenMint, venue: "kamino" as const, symbol,
    name: `${c.vault.state.name ?? "Kamino vault"} (Kamino, ${(Number(c.metrics.apy) * 100).toFixed(2)}% APY)`, assetClass: "cash" as const, kind: "earn" as const,
    shortable: false, entityKey: symbol.toUpperCase(), liquidityUsd: Number(c.metrics.tokensInvestedUsd), volume24hUsd: 0,
  }] : [];
  });
}
