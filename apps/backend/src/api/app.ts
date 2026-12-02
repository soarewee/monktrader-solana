import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { enableUnifiedAction, isUnified, onboardingStage, ONBOARDING_DEPOSIT_USD, ONBOARDING_MIN_SOL, type UserAbstraction } from "../rails/hyperliquid/account.js";
import type { DepositStore } from "../onboarding/depositStore.js";
import { isPreBroadcastFailure } from "../funding/transfers.js";
import { Executor } from "../engine/executor.js";
import type { Ledger } from "../engine/paper/ledger.js";
import { markToMarket } from "../engine/paper/pnl.js";
import { BasketValidationError, validateBasket } from "../engine/validate.js";
import type { JupiterPredictionAdapter } from "../rails/jupiter/prediction.js";
import type { TokenRegistry } from "../rails/jupiter/tokens.js";
import { isSolanaTxSigner, type CloseResult, type RailAdapter, type Signer } from "../rails/RailAdapter.js";
import { RebalanceInProgressError, type RebalanceExecutor } from "../funding/rebalance.js";
import type { ApprovalStore } from "../engine/quoteStore.js";
import { planRebalance, requiredByVenue, type TransferFees, type VenueAmounts } from "../funding/plan.js";
import { DEFAULT_ROUTES, planFunding, requiredByAccount, type AccountAmounts } from "../funding/accounts.js";
import type { Authenticator } from "./auth.js";
import type { PredictionRouter } from "../rails/prediction/router.js";
import type { OnboardingBundle as PolymarketBundle, OnboardingState as PolymarketOnboardingState } from "../rails/prediction/polymarket/onboarding.js";
import { z } from "zod";
import { ApiError, errorBody, sendError } from "./errors.js";
import { registerCatalogRoutes, type CatalogDeps } from "./catalog.js";
import { clientIp, RateLimiter, TtlCache } from "./rateLimit.js";
import type { PredictionCandidate } from "../rails/prediction/types.js";

export interface AppDeps {
  adapters: RailAdapter[];
  auth: Authenticator;
  ledgerFor: (userId: string) => Ledger;
  prediction?: JupiterPredictionAdapter;
  /** Cross-venue prediction router (rail `prediction`); also serves `/v1/prediction/candidates`. */
  predictionRouter?: PredictionRouter;
  /** Synced product catalog (public read API + token-guarded sync trigger). */
  catalog?: CatalogDeps;
  /** Server-signed top-up of the caller's Polymarket Deposit Wallet from their Solana USDC (CCTP → bridge → pUSD). */
  fundPolymarket?: (userId: string, amountUsd: number) => Promise<{ status: string; signature?: string; bridgeAddress: string; expectedUsd: number; reason?: string }>;
  /** Live readiness per prediction venue for a user: null = ready, otherwise the reason (onboarding step missing). */
  predictionReady?: (userId: string, venue: "polymarket" | "limitless" | "opinion") => Promise<string | null>;
  /** Limitless: register the user's EOA as our partner sub-account (personal_sign in the app) + approval txs. */
  limitless?: {
    ownerFor: (userId: string) => Promise<string | null>;
    account: (userId: string) => Promise<{ profileId: number } | undefined>;
    signingMessage: () => Promise<string>;
    register: (userId: string, eoa: string, message: string, signature: string) => Promise<{ profileId: number }>;
    /** Approval txs for one market's venue (exchange + fee module differ per venue). */
    approvals: (marketSlug?: string) => Promise<{ chainId: number; to: string; value: string; data: string }[]>;
  };
  /** Polymarket direct: Deposit Wallet + session key onboarding (owner batches signed by the user in the app). */
  polymarket?: {
    ownerFor: (userId: string) => Promise<string | null>;
    onboarding: {
      state(userId: string, owner: string): Promise<PolymarketOnboardingState>;
      submitSignature(userId: string, owner: string, s: { step: PolymarketOnboardingState["stage"]; signature: string; nonce: string; deadline: number }): Promise<PolymarketOnboardingState>;
      /** All remaining owner batches at once, so the app signs them with the Hyperliquid unified step. */
      bundle?(userId: string, owner: string): Promise<PolymarketBundle>;
      submitBundle?(userId: string, owner: string, b: { deadline: number; signatures: { kind: "session" | "approvals"; signature: string }[] }): Promise<PolymarketOnboardingState>;
    };
  };
  tokens?: TokenRegistry;
  funding?: {
    addressesFor: (userId: string, req: Request) => Promise<{ evm: string; sol: string } | null>;
    balances: (addresses: { evm: string; sol: string }) => Promise<VenueAmounts>;
    fees: () => Promise<TransferFees>;
    hlMarginRatio?: number;
    rebalancer?: RebalanceExecutor;
    /** Balances on the EVM spokes (Polygon pUSD in the Polymarket deposit wallet, Base USDC); 0 when absent. */
    evmBalances?: (addresses: { evm: string; sol: string }) => Promise<Partial<Pick<AccountAmounts, "polygon" | "base">>>;
    /** CCTP fee Solana → EVM chain (Polygon/Base); defaults to the HyperCore figure. */
    cctpToEvmUsd?: number;
  };
  live?: {
    /** EXECUTION_MODE=live && ALLOW_LIVE_TRADING. */
    enabled: boolean;
    quoteStore: ApprovalStore;
    /** The user's server signers (Privy delegated wallets); null if not set up. */
    signersFor: (userId: string) => Promise<Partial<Record<Signer["kind"], Signer>> | null>;
    maxDriftBps: number;
    /** Adapters built for this user's wallets (e.g. Jupiter taker = user's Solana address). */
    adaptersFor?: (userId: string) => Promise<RailAdapter[]>;
  };
  /** First-time setup: delegate signer → fund Solana → $10 HL deposit → unified signature. Uses funding + live deps. */
  onboarding?: {
    role: (evmAddress: string) => Promise<string>;
    abstraction: (evmAddress: string) => Promise<UserAbstraction>;
    solanaUsdc: (solAddress: string) => Promise<number>;
    solanaSol: (solAddress: string) => Promise<number>;
    /** Network the server reads HL state from; deposits (CCTP → HyperCore mainnet) require "mainnet". */
    hlNetwork: "mainnet" | "testnet";
    /** ALLOW_ONBOARDING_DEPOSITS: allow the $10 onboarding deposit even while live trading is off. */
    depositsEnabled?: boolean;
    deposits: DepositStore;
    signerInfo: { signerId: string; policyIds: { evm: string; solana: string } };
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

  // Public market data for the agent: cross-venue prediction candidates with live prices. Registered before the auth
  // middleware on purpose (no user data). Search-only venues (Opinion) are left out unless asked for.
  // Each call fans out to every venue's public API: a 30 s cache per query and 30 calls/min per client IP.
  const now = deps.now ?? Date.now;
  const candidateLimiter = new RateLimiter({ max: 30, windowMs: 60_000, now });
  const candidateCache = new TtlCache<PredictionCandidate[]>({ ttlMs: 30_000, maxEntries: 500, now });
  app.get("/v1/prediction/candidates", async (c) => {
    if (!deps.predictionRouter) throw new ApiError(501, "not_configured", "prediction router not configured");
    const q = c.req.query("q")?.trim();
    if (!q) throw new ApiError(400, "bad_request", "q is required");
    const wait = candidateLimiter.take(clientIp(c.req.raw.headers));
    if (wait > 0) {
      c.header("retry-after", String(wait));
      throw new ApiError(429, "rate_limited", `too many candidate searches; retry in ${wait}s`);
    }
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 5) || 5, 1), 20);
    const router = deps.predictionRouter;
    const all = await candidateCache.get(`${limit}|${q.toLowerCase()}`, () => router.candidates(q, limit));
    const includeSearchOnly = c.req.query("includeSearchOnly") === "true";
    return c.json({ candidates: includeSearchOnly ? all : all.filter((x) => x.executable) });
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

  /** Computes the user's onboarding stage and the single next action. Balances/fees are read only when needed. */
  async function onboardingState(userId: string, req: Request) {
    const ob = deps.onboarding;
    const f = deps.funding;
    if (!ob || !f) throw new ApiError(501, "not_configured", "onboarding not configured");
    const addresses = await upstream("wallets", f.addressesFor(userId, req));
    if (!addresses) throw new ApiError(404, "no_wallets", "no embedded wallets found for user");
    const [role, abstraction, signers] = await Promise.all([
      upstream("hyperliquid", ob.role(addresses.evm)),
      upstream("hyperliquid", ob.abstraction(addresses.evm)),
      upstream("privy", deps.live ? deps.live.signersFor(userId) : Promise.resolve(null)),
    ]);
    const delegated = { evm: !!signers?.evm, solana: !!signers?.solana };

    let usdc = 0;
    let sol = 0;
    let depositAmountUsd = 0;
    let depositPending = false;
    if (role === "missing") {
      const [u, s, fees, pending] = await Promise.all([
        upstream("solana rpc", ob.solanaUsdc(addresses.sol)),
        upstream("solana rpc", ob.solanaSol(addresses.sol)),
        upstream("cctp fees", f.fees()),
        ob.deposits.pending(userId),
      ]);
      usdc = u;
      sol = s;
      depositPending = pending;
      depositAmountUsd = Math.ceil((ONBOARDING_DEPOSIT_USD + fees.toHyperCoreUsd) * 100) / 100;
    } else {
      await ob.deposits.clear(userId); // HL account exists → the onboarding deposit landed
    }

    const stage = onboardingStage({ signers: delegated, hlRole: role, abstraction, solanaUsdc: usdc, requiredSolanaUsdc: depositAmountUsd, solanaSol: sol, depositPending });
    const next =
      stage === "needs_signer" ? ob.signerInfo
      : stage === "needs_funding" ? { address: addresses.sol, minUsd: depositAmountUsd, minSol: ONBOARDING_MIN_SOL }
      : stage === "needs_deposit" ? { depositUsd: ONBOARDING_DEPOSIT_USD }
      : stage === "deposit_pending" ? { message: "deposit sent — waiting for Hyperliquid to register the account" }
      : stage === "needs_signature" ? { ...enableUnifiedAction(addresses.evm), network: ob.hlNetwork }
      : stage === "unsupported_account" ? { message: `Hyperliquid role "${role}" can't be used as a trading account` }
      : null;
    // Polymarket (direct) rides along: its owner batches are signed in the same step as the HL unified signature.
    let polymarket: PolymarketBundle | { stage: "error"; message: string } | undefined;
    if (deps.polymarket?.onboarding.bundle && delegated.evm) {
      polymarket = await deps.polymarket.onboarding
        .bundle(userId, addresses.evm)
        .catch((e: unknown) => ({ stage: "error" as const, message: e instanceof Error ? e.message : String(e) }));
    }
    return {
      stage, next, addresses, depositAmountUsd,
      body: {
        stage,
        ...(polymarket ? { polymarket } : {}),
        hyperliquid: { address: addresses.evm, role, abstraction, unified: isUnified(abstraction), network: ob.hlNetwork },
        solana: { address: addresses.sol, ...(role === "missing" ? { usdc, sol } : {}) },
        signers: delegated,
        next,
      },
    };
  }

  app.get("/v1/onboarding", async (c) => c.json((await onboardingState(c.get("userId"), c.req.raw)).body));

  const PolymarketBundleBody = z.object({
    deadline: z.number().int().positive(),
    signatures: z.array(z.object({ kind: z.enum(["session", "approvals"]), signature: z.string().regex(/^0x[0-9a-fA-F]+$/) })).min(1).max(2),
  });
  app.post("/v1/onboarding/polymarket", async (c) => {
    if (!deps.polymarket?.onboarding.submitBundle) throw new ApiError(501, "not_configured", "polymarket direct not configured");
    const owner = await deps.polymarket.ownerFor(c.get("userId"));
    if (!owner) throw new ApiError(404, "no_wallets", "no EVM wallet found for user");
    const parsed = PolymarketBundleBody.safeParse(await readJson(c));
    if (!parsed.success) throw new ApiError(400, "bad_request", "expected { deadline, signatures: [{ kind, signature }] }", parsed.error.issues);
    return c.json(await deps.polymarket.onboarding.submitBundle(c.get("userId"), owner, parsed.data));
  });

  app.post("/v1/onboarding/deposit", async (c) => {
    const f = deps.funding;
    const ob = deps.onboarding;
    if (!f?.rebalancer || !deps.live || !ob) throw new ApiError(501, "not_configured", "deposits not configured");
    if (!deps.live.enabled && !ob.depositsEnabled) throw new ApiError(409, "live_disabled", "live trading (and onboarding deposits) disabled on this server");
    // CCTP forwarding always credits HyperCore mainnet; reading HL state from testnet would loop deposits forever.
    if (ob.hlNetwork !== "mainnet") throw new ApiError(409, "wrong_network", "onboarding deposits require HL_NETWORK=mainnet");
    const userId = c.get("userId");
    const st = await onboardingState(userId, c.req.raw);
    if (st.stage !== "needs_deposit") throw new ApiError(409, "wrong_stage", `deposit not available in stage ${st.stage}`, { stage: st.stage, next: st.next });
    const signers = await upstream("privy", deps.live.signersFor(userId));
    const solanaSigner = signers?.solana && isSolanaTxSigner(signers.solana) ? signers.solana : undefined;
    if (!solanaSigner) throw new ApiError(409, "signer_not_set_up", "user has not delegated a Solana server signer");
    // Durable per-user marker: exactly one onboarding deposit until HL shows the account (or the marker expires).
    if (!(await ob.deposits.claim(userId))) throw new ApiError(409, "wrong_stage", "deposit already sent", { stage: "deposit_pending" });
    try {
      const outcome = await f.rebalancer.run(
        userId,
        { direction: "solana->hypercore", amountUsd: st.depositAmountUsd, feeUsd: Math.round((st.depositAmountUsd - ONBOARDING_DEPOSIT_USD) * 1e6) / 1e6, reason: "onboarding deposit" },
        { addresses: st.addresses, solanaSigner },
      );
      if (outcome.status === "failed" || outcome.status === "nothing_to_do") await ob.deposits.clear(userId); // nothing moved
      else if ("signature" in outcome) await ob.deposits.setSignature(userId, outcome.signature);
      return c.json({ outcome });
    } catch (e) {
      if (isPreBroadcastFailure(e)) await ob.deposits.clear(userId);
      if (e instanceof RebalanceInProgressError) {
        await ob.deposits.clear(userId);
        throw new ApiError(409, "rebalance_in_progress", e.message);
      }
      throw e;
    }
  });

  app.post("/v1/baskets/approve", async (c) => {
    const live = deps.live;
    if (!live) throw new ApiError(501, "not_configured", "live execution not configured");
    const { basket, legs, warnings } = validated(await readJson(c));
    // Any Hyperliquid leg needs a funded, unified HL account with a delegated signer.
    if (deps.onboarding && legs.some((l) => l.rail === "hyperliquid")) {
      const st = await onboardingState(c.get("userId"), c.req.raw);
      if (st.stage !== "ready") {
        throw new ApiError(409, "onboarding_required", `finish onboarding first (${st.stage})`, { stage: st.stage, next: st.next });
      }
    }
    // Prediction-router legs: every venue must be onboarded and the user must have an EVM server signer, checked
    // before approval — otherwise phase 2 would fill the other legs and reject this one (an unhedged basket).
    const predVenues = [...new Set(legs.filter((l) => l.rail === "prediction" && l.venue).map((l) => l.venue!))];
    if (predVenues.length) {
      const signers = await live.signersFor(c.get("userId"));
      if (!signers?.evm) throw new ApiError(409, "onboarding_required", "delegate an EVM server signer first", { venue: predVenues[0], stage: "signer" });
      for (const venue of predVenues) {
        const reason = deps.predictionReady ? await deps.predictionReady(c.get("userId"), venue) : `${venue} live trading is not configured`;
        if (reason) throw new ApiError(409, "onboarding_required", reason, { venue });
      }
    }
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

  /** The user's live positions on every rail (read-only; works in paper mode too). */
  const polymarketOwner = async (userId: string) => {
    if (!deps.polymarket) throw new ApiError(501, "not_configured", "polymarket direct not configured");
    const owner = await deps.polymarket.ownerFor(userId);
    if (!owner) throw new ApiError(404, "no_wallets", "no EVM wallet found for user");
    return { pm: deps.polymarket, owner };
  };
  app.get("/v1/polymarket/onboarding", async (c) => {
    const { pm, owner } = await polymarketOwner(c.get("userId"));
    return c.json(await pm.onboarding.state(c.get("userId"), owner));
  });
  const PolymarketSignBody = z.object({
    step: z.enum(["sign_session", "sign_approvals"]),
    signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
    nonce: z.string().min(1),
    deadline: z.number().int().positive(),
  });
  app.post("/v1/polymarket/onboarding", async (c) => {
    const { pm, owner } = await polymarketOwner(c.get("userId"));
    const parsed = PolymarketSignBody.safeParse(await readJson(c));
    if (!parsed.success) throw new ApiError(400, "bad_request", "expected { step, signature, nonce, deadline }", parsed.error.issues);
    return c.json(await pm.onboarding.submitSignature(c.get("userId"), owner, parsed.data));
  });

  const limitlessOwner = async (userId: string) => {
    if (!deps.limitless) throw new ApiError(501, "not_configured", "limitless not configured");
    const owner = await deps.limitless.ownerFor(userId);
    if (!owner) throw new ApiError(404, "no_wallets", "no EVM wallet found for user");
    return { lm: deps.limitless, owner };
  };
  app.get("/v1/limitless/onboarding", async (c) => {
    const { lm } = await limitlessOwner(c.get("userId"));
    const acct = await lm.account(c.get("userId"));
    if (acct) return c.json({ stage: "ready", profileId: acct.profileId, approvals: await lm.approvals(c.req.query("market") ?? undefined) });
    return c.json({ stage: "sign_message", message: await lm.signingMessage() });
  });
  const LimitlessRegisterBody = z.object({ message: z.string().min(1), signature: z.string().regex(/^0x[0-9a-fA-F]+$/) });
  app.post("/v1/limitless/onboarding", async (c) => {
    const { lm, owner } = await limitlessOwner(c.get("userId"));
    const parsed = LimitlessRegisterBody.safeParse(await readJson(c));
    if (!parsed.success) throw new ApiError(400, "bad_request", "expected { message, signature }", parsed.error.issues);
    const { profileId } = await lm.register(c.get("userId"), owner, parsed.data.message, parsed.data.signature);
    return c.json({ stage: "ready", profileId, approvals: await lm.approvals(c.req.query("market") ?? undefined) });
  });

  app.get("/v1/live/positions", async (c) => {
    const f = deps.funding;
    if (!f) throw new ApiError(501, "not_configured", "funding not configured");
    const userId = c.get("userId");
    const addresses = await upstream("wallets", f.addressesFor(userId, c.req.raw));
    if (!addresses) throw new ApiError(404, "no_wallets", "no embedded wallets found for user");
    const adapters = deps.live?.adaptersFor ? await deps.live.adaptersFor(userId) : deps.adapters;
    const positions = (
      await Promise.all(adapters.map((a) => a.positions(a.rail === "hyperliquid" ? addresses.evm : addresses.sol).catch(() => [])))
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
        const evmRail = a.rail === "hyperliquid";
        const signer = evmRail ? signers.evm : signers.solana;
        if (!signer) {
          results.push({ rail: a.rail, productId: "*", status: "rejected", reason: `no ${evmRail ? "evm" : "solana"} signer` });
          continue;
        }
        // A rail failing must not hide the trades other rails already made, nor block exiting them.
        try {
          results.push(...(await a.closeAll({ owner: evmRail ? addresses.evm : addresses.sol, signer })));
        } catch (e) {
          results.push({ rail: a.rail, productId: "*", status: "unknown", reason: e instanceof Error ? e.message : String(e) });
        }
      }

      // Prediction sells fill asynchronously and pay out in JupUSD: wait (≤60 s) for the positions to clear,
      // then convert the proceeds to USDC so the user ends up in the currency every buy path spends.
      const submitted = results.filter((r) => r.rail === "jupiter-prediction" && r.status === "submitted").map((r) => r.productId);
      const pred = adapters.find((a) => a.rail === "jupiter-prediction");
      const swap = adapters.find((a) => a.rail === "jupiter-swap");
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
            results.push({ rail: "jupiter-swap", productId: sweepMints.join(","), status: "unknown", reason: `JupUSD conversion failed: ${e instanceof Error ? e.message : String(e)}` });
          }
        } else {
          results.push({ rail: "jupiter-swap", productId: sweepMints.join(","), status: "unknown", reason: "prediction sell still filling; JupUSD proceeds will be converted on the next close" });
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
    const [balances, fees] = await Promise.all([f.balances(addresses), f.fees()]);
    const need = requiredByVenue(legs, qmap, { hlMarginRatio: f.hlMarginRatio ?? 1, bufferPct: 0.02 });
    const evm: Partial<Pick<AccountAmounts, "polygon" | "base">> = f.evmBalances ? await f.evmBalances(addresses).catch(() => ({})) : {};
    const have: AccountAmounts = { solana: balances.solana, hypercore: balances.hypercore, polygon: evm.polygon ?? 0, base: evm.base ?? 0 };
    const needAll = requiredByAccount(legs, qmap, { hlMarginRatio: f.hlMarginRatio ?? 1, bufferPct: 0.02 });
    const routes = DEFAULT_ROUTES({ cctpToHyperCoreUsd: fees.toHyperCoreUsd, cctpToEvmUsd: f.cctpToEvmUsd ?? fees.toHyperCoreUsd, hyperCoreToSolanaUsd: fees.toSolanaUsd });
    return c.json({
      need, balances, fees, steps: planRebalance(need, balances, fees),
      accounts: { need: needAll, have, plan: planFunding(needAll, have, routes) },
    });
  });

  app.post("/v1/funding/polymarket", async (c) => {
    if (!deps.fundPolymarket || !deps.live) throw new ApiError(501, "not_configured", "polymarket funding not configured");
    if (!deps.live.enabled) throw new ApiError(409, "live_disabled", "live trading is disabled on this server");
    const body = z.object({ amountUsd: z.number().positive().max(1000) }).safeParse(await readJson(c));
    if (!body.success) throw new ApiError(400, "bad_request", "expected { amountUsd } (0 < amount ≤ 1000)", body.error.issues);
    try {
      return c.json(await deps.fundPolymarket(c.get("userId"), body.data.amountUsd));
    } catch (e) {
      throw new ApiError(409, "funding_refused", e instanceof Error ? e.message : String(e));
    }
  });

  app.post("/v1/funding/rebalance", async (c) => {
    const f = deps.funding;
    const live = deps.live;
    if (!f?.rebalancer || !live) throw new ApiError(501, "not_configured", "rebalancing not configured");
    const { legs } = validated(await readJson(c));
    if (!live.enabled) throw new ApiError(409, "live_disabled", "live trading is disabled on this server");
    const userId = c.get("userId");
    const addresses = await f.addressesFor(userId, c.req.raw);
    if (!addresses) throw new ApiError(404, "no_wallets", "no wallets found for user");
    const quotes = await paperExecutor().quoteBasket(legs);
    const qmap = new Map(quotes.flatMap((r) => (r.quote ? [[r.leg.id, r.quote] as const] : [])));
    const [balances, fees] = await Promise.all([f.balances(addresses), f.fees()]);
    const need = requiredByVenue(legs, qmap, { hlMarginRatio: f.hlMarginRatio ?? 1, bufferPct: 0.02 });
    const steps = planRebalance(need, balances, fees);
    const step = steps[0];
    const signers = await live.signersFor(userId);
    const solanaSigner = signers?.solana && isSolanaTxSigner(signers.solana) ? signers.solana : undefined;
    if (step && !("skip" in step) && step.direction === "solana->hypercore" && !solanaSigner) {
      throw new ApiError(409, "signer_not_set_up", "user has not delegated a Solana server signer");
    }
    try {
      const outcome = await f.rebalancer.run(userId, step, { addresses, solanaSigner });
      return c.json({ plan: { need, balances, fees, steps }, outcome });
    } catch (e) {
      if (e instanceof RebalanceInProgressError) throw new ApiError(409, "rebalance_in_progress", e.message);
      throw e;
    }
  });

  app.get("/v1/tokens/search", async (c) => {
    if (!deps.tokens) throw new ApiError(501, "not_configured", "token search not configured");
    const q = c.req.query("q")?.trim();
    if (!q) throw new ApiError(400, "bad_request", "q is required");
    return c.json({ tokens: await deps.tokens.searchVerified(q) });
  });

  return app;
}
