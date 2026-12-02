import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { Executor } from "../engine/executor.js";
import type { Ledger } from "../engine/paper/ledger.js";
import { markToMarket } from "../engine/paper/pnl.js";
import { BasketValidationError, validateBasket } from "../engine/validate.js";
import type { TokenRegistry } from "../rails/jupiter/tokens.js";
import type { CloseResult, RailAdapter, Signer } from "../rails/RailAdapter.js";
import type { ApprovalStore } from "../engine/quoteStore.js";
import { planFunding } from "../funding/plan.js";
import { MIN_SOL, MIN_USDC, solanaStage } from "../onboarding/solana.js";
import type { Authenticator } from "./auth.js";
import { ApiError, errorBody, sendError } from "./errors.js";
import { registerCatalogRoutes, type CatalogDeps } from "./catalog.js";

export interface AppDeps {
  adapters: RailAdapter[];
  auth: Authenticator;
  ledgerFor: (userId: string) => Ledger;
  /** Open prediction markets to browse (the prediction router's Jupiter venue). */
  prediction?: { listOpenMarkets(category: string, limit: number): Promise<unknown[]> };
  /** Synced product catalog (public read API + token-guarded sync trigger). */
  catalog?: CatalogDeps;
  tokens?: TokenRegistry;
  funding?: {
    /** The user's Solana wallet (Privy embedded, or the dev key in AUTH_MODE=dev). */
    addressesFor: (userId: string, req: Request) => Promise<{ sol: string } | null>;
    /** USDC the wallet holds. */
    walletUsdc: (sol: string) => Promise<number>;
  };
  live?: {
    /** EXECUTION_MODE=live && ALLOW_LIVE_TRADING. */
    enabled: boolean;
    quoteStore: ApprovalStore;
    /** The user's server signers (Privy delegated wallets); null if not set up. */
    signersFor: (userId: string) => Promise<{ solana?: Signer } | null>;
    maxDriftBps: number;
    /** Adapters built for this user's wallets (e.g. Jupiter taker = user's Solana address). */
    adaptersFor?: (userId: string) => Promise<RailAdapter[]>;
  };
  /** First-time setup: delegate the Solana signer → hold USDC and SOL → ready. */
  onboarding?: {
    solanaSol: (sol: string) => Promise<number>;
    signerInfo: { signerId: string; policyId: string };
  };
  /** Stablecoins to convert to USDC after prediction sells (Jupiter prediction pays out in JupUSD). */
  stableSweepMints?: string[];
  sleep?: (ms: number) => Promise<void>;
  /** Resolves true when the database is reachable (omitted = no database configured). */
  healthCheck?: () => Promise<boolean>;
  /** Allowed browser origins (frontend dev servers by default). */
  corsOrigins?: string[];
  now?: () => number;
}

type Vars = { Variables: { userId: string } };

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new ApiError(400, "bad_json", "request body must be valid JSON");
  }
}

function validated(body: unknown) {
  try {
    return validateBasket(body);
  } catch (e) {
    if (e instanceof BasketValidationError) throw new ApiError(400, "basket_invalid", "basket rejected", e.issues);
    throw e;
  }
}

export function createApp(deps: AppDeps) {
  const closingUsers = new Set<string>();
  const app = new Hono<Vars>();
  const byRail = new Map(deps.adapters.map((a) => [a.rail, a]));
  const paperExecutor = () => new Executor(deps.adapters, { mode: "paper", allowLive: false, now: deps.now });

  app.onError((e, c) => sendError(c, e));
  const origins = deps.corsOrigins ?? ["http://localhost:3000", "http://localhost:5173"];
  app.use("*", cors({ origin: (o) => (origins.includes(o) ? o : null), allowHeaders: ["authorization", "content-type"], allowMethods: ["GET", "POST", "OPTIONS"], maxAge: 600 }));
  app.get("/health", async (c) => {
    if (!deps.healthCheck) return c.json({ ok: true, db: "none" });
    try {
      if (await deps.healthCheck()) return c.json({ ok: true, db: "ok" });
    } catch {
      /* fall through */
    }
    return c.json({ ok: false, db: "down" }, 503);
  });

  if (deps.catalog) registerCatalogRoutes(app, deps.catalog, deps.now ?? Date.now);

  app.use("/v1/*", async (c, next) => {
    const who = await deps.auth(c.req.raw);
    if (!who) return c.json(errorBody("unauthorized", "missing or invalid credentials"), 401);
    c.set("userId", who.userId);
    await next();
  });

  app.post("/v1/baskets/quote", async (c) => {
    const { basket, legs, warnings } = validated(await readJson(c));
    const rs = await paperExecutor().quoteBasket(legs);
    const ok = rs.filter((r) => r.quote);
    return c.json({
      basketId: basket.id,
      legs: rs.map((r) => ({ legId: r.leg.id, rail: r.leg.rail, notionalUsd: r.leg.notionalUsd, ...(r.quote ? { quote: r.quote } : {}), ...(r.error ? { error: r.error } : {}) })),
      warnings,
      totals: {
        notionalUsd: ok.reduce((s, r) => s + r.leg.notionalUsd, 0),
        feeUsd: ok.reduce((s, r) => s + r.quote!.feeUsd, 0),
      },
    });
  });

  app.post("/v1/baskets/paper", async (c) => {
    const { basket, legs, warnings } = validated(await readJson(c));
    const results = await paperExecutor().executeBasket(legs);
    const recorded = await deps.ledgerFor(c.get("userId")).record(basket.id, results);
    return c.json({
      basketId: basket.id,
      results: results.map((r) => ({
        legId: r.leg.id,
        rail: r.leg.rail,
        status: r.fill?.status ?? "error",
        ...(r.fill ? { fill: r.fill } : {}),
        ...(r.error ? { error: r.error } : {}),
        ...(r.warning ? { warning: r.warning } : {}),
      })),
      warnings,
      recorded: recorded.length,
    });
  });

  /** Wraps upstream reads (Privy / HL / Helius / Iris) so an outage is a clear 503, not a generic 500. */
  async function upstream<T>(what: string, p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError(503, "upstream_unavailable", `${what} unavailable: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  app.get("/v1/onboarding", async (c) => {
    const ob = deps.onboarding;
    const f = deps.funding;
    if (!ob || !f) throw new ApiError(501, "not_configured", "onboarding not configured");
    const userId = c.get("userId");
    const addresses = await upstream("wallets", f.addressesFor(userId, c.req.raw));
    if (!addresses) throw new ApiError(404, "no_wallets", "no embedded Solana wallet found for user");
    const [signers, usdc, sol] = await Promise.all([
      upstream("privy", deps.live ? deps.live.signersFor(userId) : Promise.resolve(null)),
      upstream("solana rpc", f.walletUsdc(addresses.sol)),
      upstream("solana rpc", ob.solanaSol(addresses.sol)),
    ]);
    const stage = solanaStage({ delegated: !!signers?.solana, usdc, sol });
    const next = stage === "needs_signer" ? ob.signerInfo : stage === "needs_funding" ? { address: addresses.sol, minUsdc: MIN_USDC, minSol: MIN_SOL } : null;
    return c.json({ stage, next, address: addresses.sol, usdc, sol, signerInfo: ob.signerInfo });
  });

  app.post("/v1/baskets/approve", async (c) => {
    const live = deps.live;
    if (!live) throw new ApiError(501, "not_configured", "live execution not configured");
    const { basket, legs, warnings } = validated(await readJson(c));
    const adapters = live.adaptersFor ? await live.adaptersFor(c.get("userId")) : deps.adapters;
    const rs = await new Executor(adapters, { mode: "paper", allowLive: false, now: deps.now }).quoteBasket(legs);
    const failed = rs.filter((r) => r.error);
    // A basket is approved whole or not at all — dropping a leg can leave a long without its hedge.
    if (failed.length) throw new ApiError(409, "basket_partial", "some legs could not be quoted", failed.map((r) => ({ legId: r.leg.id, error: r.error })));
    const quotes = new Map(rs.map((r) => [r.leg.id, r.quote!] as const));
    const { approvalId, expiresAt } = await live.quoteStore.put(c.get("userId"), basket, legs, quotes);
    return c.json({
      basketId: basket.id,
      approvalId,
      expiresAt,
      maxDriftBps: live.maxDriftBps,
      legs: rs.map((r) => ({ legId: r.leg.id, rail: r.leg.rail, notionalUsd: r.leg.notionalUsd, ...(r.quote ? { quote: r.quote } : {}), ...(r.error ? { error: r.error } : {}) })),
      warnings,
    });
  });

  app.post("/v1/baskets/execute", async (c) => {
    const live = deps.live;
    if (!live) throw new ApiError(501, "not_configured", "live execution not configured");
    const body = (await readJson(c)) as { approvalId?: unknown };
    if (typeof body?.approvalId !== "string") throw new ApiError(400, "bad_request", "approvalId is required");
    if (!live.enabled) throw new ApiError(409, "live_disabled", "live trading is disabled on this server");
    // Resolve signers before consuming the single-use approval.
    const signers = await live.signersFor(c.get("userId"));
    if (!signers) throw new ApiError(409, "signer_not_set_up", "user has not delegated a server signer");
    const approved = await live.quoteStore.take(c.get("userId"), body.approvalId);
    if (!approved) throw new ApiError(404, "approval_not_found", "approval not found, expired, or already used");
    const adapters = live.adaptersFor ? await live.adaptersFor(c.get("userId")) : deps.adapters;
    const ex = new Executor(adapters, { mode: "live", allowLive: true, signers, now: deps.now });
    const results = await ex.executeApproved(approved.legs, approved.quotes, { maxDriftBps: live.maxDriftBps });
    return c.json({
      basketId: approved.basket.id,
      results: results.map((r) => ({
        legId: r.leg.id,
        rail: r.leg.rail,
        status: r.fill?.status ?? "error",
        ...(r.fill ? { fill: r.fill } : {}),
        ...(r.error ? { error: r.error } : {}),
      })),
    });
  });

  app.get("/v1/live/positions", async (c) => {
    const f = deps.funding;
    if (!f) throw new ApiError(501, "not_configured", "funding not configured");
    const userId = c.get("userId");
    const addresses = await upstream("wallets", f.addressesFor(userId, c.req.raw));
    if (!addresses) throw new ApiError(404, "no_wallets", "no embedded wallets found for user");
    const adapters = deps.live?.adaptersFor ? await deps.live.adaptersFor(userId) : deps.adapters;
    const positions = (
      await Promise.all(adapters.map((a) => a.positions(addresses.sol).catch(() => [])))
    ).flat();
    return c.json({ positions });
  });

  /** Live exit: close every open position on every rail with the user's delegated signers. */
  app.post("/v1/positions/close", async (c) => {
    const live = deps.live;
    const f = deps.funding;
    if (!live || !f) throw new ApiError(501, "not_configured", "live execution not configured");
    if (!live.enabled) throw new ApiError(409, "live_disabled", "live trading is disabled on this server");
    const userId = c.get("userId");
    const addresses = await upstream("wallets", f.addressesFor(userId, c.req.raw));
    if (!addresses) throw new ApiError(404, "no_wallets", "no embedded wallets found for user");
    const signers = await upstream("privy", live.signersFor(userId));
    if (!signers) throw new ApiError(409, "signer_not_set_up", "user has not delegated a server signer");
    // One close per user at a time: a double-click or client retry must not start a second sell run
    // (two concurrent sweeps would both try to sell the full balance). Single API instance → in-process lock.
    if (closingUsers.has(userId)) throw new ApiError(409, "close_in_progress", "a close-all for this user is already running");
    closingUsers.add(userId);
    try {
      const adapters = live.adaptersFor ? await live.adaptersFor(userId) : deps.adapters;
      const results: CloseResult[] = [];
      for (const a of adapters) {
        if (!a.closeAll) continue;
        const signer = signers.solana;
        if (!signer) {
          results.push({ rail: a.rail, productId: "*", status: "rejected", reason: "no solana signer" });
          continue;
        }
        // A rail failing must not hide the trades other rails already made, nor block exiting them.
        try {
          results.push(...(await a.closeAll({ owner: addresses.sol, signer })));
        } catch (e) {
          results.push({ rail: a.rail, productId: "*", status: "unknown", reason: e instanceof Error ? e.message : String(e) });
        }
      }

      // Prediction sells fill asynchronously and pay out in JupUSD: wait (≤60 s) for the positions to clear,
      // then convert the proceeds to USDC so the user ends up in the currency every buy path spends.
      const submitted = results.filter((r) => r.rail === "prediction" && r.status === "submitted").map((r) => r.productId);
      const pred = adapters.find((a) => a.rail === "prediction");
      const swap = adapters.find((a) => a.rail === "spot");
      const sweepMints = deps.stableSweepMints ?? [];
      if (submitted.length && pred && swap?.closeAll && sweepMints.length && signers.solana) {
        const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
        let cleared = false;
        for (let i = 0; i < 12 && !cleared; i++) {
          const open = await pred.positions(addresses.sol).catch(() => null);
          cleared = !!open && !open.some((p) => submitted.includes(p.productId));
          if (!cleared) await sleep(5_000);
        }
        if (cleared) {
          await sleep(2_000); // let the JupUSD transfer settle
          try {
            results.push(...(await swap.closeAll({ owner: addresses.sol, signer: signers.solana }, { onlyMints: sweepMints })));
          } catch (e) {
            results.push({ rail: "spot", productId: sweepMints.join(","), status: "unknown", reason: `JupUSD conversion failed: ${e instanceof Error ? e.message : String(e)}` });
          }
        } else {
          results.push({ rail: "spot", productId: sweepMints.join(","), status: "unknown", reason: "prediction sell still filling; JupUSD proceeds will be converted on the next close" });
        }
      }
      return c.json({ results });
    } finally {
      closingUsers.delete(userId);
    }
  });

  app.get("/v1/paper/positions", async (c) => c.json({ positions: await deps.ledgerFor(c.get("userId")).all() }));

  app.get("/v1/paper/pnl", async (c) => {
    const positions = await deps.ledgerFor(c.get("userId")).all();
    const r = await markToMarket(positions, (p) => {
      const a = byRail.get(p.rail);
      if (!a) throw new Error(`no adapter for ${p.rail}`);
      return a.markPrice({ productId: p.productId, outcome: p.outcome, ...(p.venue ? { venue: p.venue } : {}) });
    });
    return c.json(r);
  });

  app.get("/v1/markets/prediction", async (c) => {
    if (!deps.prediction) throw new ApiError(501, "not_configured", "prediction markets not configured");
    const limit = Math.min(Number(c.req.query("limit") ?? 20) || 20, 100);
    return c.json({ markets: await deps.prediction.listOpenMarkets(c.req.query("category") ?? "all", limit) });
  });

  app.post("/v1/funding/plan", async (c) => {
    const f = deps.funding;
    if (!f) throw new ApiError(501, "not_configured", "funding not configured");
    const { legs } = validated(await readJson(c));
    const addresses = await f.addressesFor(c.get("userId"), c.req.raw);
    if (!addresses) throw new ApiError(404, "no_wallets", "no wallets found for user");
    const quotes = await paperExecutor().quoteBasket(legs);
    const qmap = new Map(quotes.flatMap((r) => (r.quote ? [[r.leg.id, r.quote] as const] : [])));
    const usdc = await upstream("solana rpc", f.walletUsdc(addresses.sol));
    return c.json(planFunding(legs, qmap, usdc));
  });

  app.get("/v1/tokens/search", async (c) => {
    if (!deps.tokens) throw new ApiError(501, "not_configured", "token search not configured");
    const q = c.req.query("q")?.trim();
    if (!q) throw new ApiError(400, "bad_request", "q is required");
    return c.json({ tokens: await deps.tokens.searchVerified(q) });
  });

  return app;
}
