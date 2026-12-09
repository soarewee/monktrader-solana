import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { isYieldRail } from "../domain/types.js";
import { Executor } from "../engine/executor.js";
import type { Ledger } from "../engine/paper/ledger.js";
import { MarkCache } from "../engine/paper/markCache.js";
import { markToMarket } from "../engine/paper/pnl.js";
import { type BasketLimits, BasketValidationError, PAPER_LIMITS, validateBasket } from "../engine/validate.js";
import type { TokenRegistry } from "../rails/jupiter/tokens.js";
import type { CloseResult, RailAdapter, Signer } from "../rails/RailAdapter.js";
import type { ApprovalStore } from "../engine/quoteStore.js";
import { planFunding } from "../funding/plan.js";
import { MIN_SOL, MIN_USDC, solanaStage } from "../onboarding/solana.js";
import { TERMS_TEXT, TERMS_VERSION, hasAcceptedCurrent, type TermsStore } from "../onboarding/terms.js";
import { MAX_TAKES_PER_PUT, type TakeStore, parseStoredTake } from "./takeStore.js";
import type { Authenticator } from "./auth.js";
import { ApiError, errorBody, sendError } from "./errors.js";
import { registerCatalogRoutes, type CatalogDeps } from "./catalog.js";
import { feePayerOf, topLevelPrograms } from "../lib/solanaTx.js";
import { buildSweepRound, isSolanaAddress, SWEEP_PROGRAMS, type SweepChain } from "../funding/sweep.js";
import type { SendOutcome } from "../lib/solanaSend.js";
import { PHOENIX_PROGRAM } from "../rails/perp/phoenix.js";
import { BrowserSolanaSigner, type SigningSession, SigningSessions } from "../signers/browser.js";
import type { PacificaPerpVenue } from "../rails/perp/pacifica.js";

export interface AppDeps {
  adapters: RailAdapter[];
  auth: Authenticator;
  ledgerFor: (userId: string) => Ledger;
  /** Open prediction markets to browse (the prediction router's Jupiter venue). */
  prediction?: { listOpenMarkets(category: string, limit: number): Promise<unknown[]> };
  /** Ways to put a stock to work: Meteora pools holding it (lp) and Kamino markets lending against it (loop). */
  yieldVenues?: {
    lpPools?: (mint: string, limit: number) => Promise<unknown[]>;
    loopMarkets?: (mint: string) => Promise<unknown[]>;
  };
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
    /**
     * Local development only (AUTH_MODE=dev): a key the server holds. In production this is absent and every
     * signature comes from the user's own wallet in the browser (src/signers/browser.ts).
     */
    serverSignerFor?: (userId: string) => Promise<Signer | null>;
    /** Programs a transaction may call before the user is asked to sign it (the pre-sign guard). */
    allowedPrograms: readonly string[];
    /** How long a signature request waits for the browser (default 2 min). */
    signTimeoutMs?: number;
    maxDriftBps: number;
    /** Adapters built for this user's wallets (e.g. Jupiter taker = user's Solana address). */
    adaptersFor?: (userId: string) => Promise<RailAdapter[]>;
  };
  /** First-time setup: accept the terms → hold USDC and SOL → ready. */
  onboarding?: {
    solanaSol: (sol: string) => Promise<number>;
  };
  /** Forwards one JSON-RPC request to our Solana RPC (Helius); only READ_RPC_METHODS reach it. */
  solanaRpc?: (body: unknown) => Promise<unknown>;
  /**
   * Withdrawals the server can't sign (they need a token Approve): the server builds them unsigned, the user signs in
   * the browser, and the server only relays the signed transaction to the network.
   */
  withdrawals?: {
    /** All withdrawable USDC at Phoenix back to this wallet, unsigned; null when there is none. */
    phoenix: (owner: string) => Promise<{ transaction: string; amountUsd: number } | null>;
    send: (signedBase64: string) => Promise<SendOutcome>;
    /** Pacifica withdrawals are signed messages: the server prepares the message, the user signs, the server forwards. */
    pacifica?: (owner: string) => Pick<PacificaPerpVenue, "withdrawRequest" | "submitWithdraw">;
  };
  /**
   * Emptying the Privy wallet made on login into another wallet of the user's (e.g. after they connect their own).
   * The server builds each round, the user signs in the browser, the server relays only what that wallet signed.
   */
  sweep?: {
    /** The user's Privy wallet made on login; null if they have none. */
    privyWalletOf: (userId: string) => Promise<string | null>;
    chain: SweepChain;
    send: (signedBase64: string) => Promise<SendOutcome>;
  };
  /**
   * Who accepted which version of Monktrader's terms. When set, onboarding starts at needs_terms and live execution
   * is refused until the current version is accepted. The server always sets it; tests may leave it out.
   */
  terms?: TermsStore;
  /** The user's takes, kept on the account so every device shows the same list. */
  takes?: TakeStore;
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

/** Chain reads a wallet UI needs; nothing that sends, scans whole programs, or costs heavy RPC credits. */
const READ_RPC_METHODS = new Set([
  "getAccountInfo", "getBalance", "getBlockHeight", "getEpochInfo", "getFeeForMessage", "getGenesisHash",
  "getLatestBlockhash", "getMinimumBalanceForRentExemption", "getMultipleAccounts", "getRecentPrioritizationFees",
  "getSignatureStatuses", "getSlot", "getTokenAccountBalance", "getTokenAccountsByOwner", "isBlockhashValid",
  "simulateTransaction",
]);

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new ApiError(400, "bad_json", "request body must be valid JSON");
  }
}

function validated(body: unknown, limits?: BasketLimits) {
  try {
    return validateBasket(body, limits);
  } catch (e) {
    if (e instanceof BasketValidationError) throw new ApiError(400, "basket_invalid", "basket rejected", e.issues);
    throw e;
  }
}

/** A practice take is stopped only at a price read this recently. */
const CLOSE_MAX_MARK_AGE_MS = 60_000;

export function createApp(deps: AppDeps) {
  const closingUsers = new Set<string>();
  const sessions = new SigningSessions({ timeoutMs: deps.live?.signTimeoutMs });
  const app = new Hono<Vars>();
  const byRail = new Map(deps.adapters.map((a) => [a.rail, a]));
  // Shared by all users: a product is marked at most once per couple of seconds however often Refresh is pressed.
  const marks = new MarkCache();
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

  // Public market data (no user data), like the catalog: what an lp or loop leg on this stock would run on.
  const mintParam = (v: string | undefined): string => {
    if (!v || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) throw new ApiError(400, "bad_request", "mint is required");
    return v;
  };
  app.get("/v1/lp/pools", async (c) => {
    const lp = deps.yieldVenues?.lpPools;
    if (!lp) throw new ApiError(501, "not_configured", "lp not configured");
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 6) || 6, 1), 20);
    return c.json({ pools: await lp(mintParam(c.req.query("mint")), limit) });
  });
  app.get("/v1/loop/markets", async (c) => {
    const loop = deps.yieldVenues?.loopMarkets;
    if (!loop) throw new ApiError(501, "not_configured", "loop not configured");
    return c.json({ markets: await loop(mintParam(c.req.query("mint"))) });
  });

  app.use("/v1/*", async (c, next) => {
    const who = await deps.auth(c.req.raw);
    if (!who) return c.json(errorBody("unauthorized", "missing or invalid credentials"), 401);
    c.set("userId", who.userId);
    await next();
  });

  app.post("/v1/baskets/quote", async (c) => {
    // A quote moves nothing, so it takes the practice cap; approving a live basket re-checks at the live cap.
    const { basket, legs, warnings } = validated(await readJson(c), PAPER_LIMITS);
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
    const { basket, legs, warnings } = validated(await readJson(c), PAPER_LIMITS);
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
    const [usdc, sol] = await Promise.all([
      upstream("solana rpc", f.walletUsdc(addresses.sol)),
      upstream("solana rpc", ob.solanaSol(addresses.sol)),
    ]);
    const terms = deps.terms ? await hasAcceptedCurrent(deps.terms, userId) : true;
    const stage = solanaStage({ terms, usdc, sol });
    const next = stage === "needs_funding" ? { address: addresses.sol, minUsdc: MIN_USDC, minSol: MIN_SOL } : null;
    return c.json({ stage, next, address: addresses.sol, usdc, sol, termsVersion: TERMS_VERSION });
  });

  // Privy's in-browser signing screen reads the chain (simulate, blockhash, balances). The browser can't use our RPC
  // key and the public RPC refuses browser origins, so logged-in users get a read-only pass-through.
  app.post("/v1/solana/rpc", async (c) => {
    if (!deps.solanaRpc) throw new ApiError(501, "not_configured", "solana rpc not configured");
    const body = (await readJson(c)) as { id?: unknown; method?: unknown };
    if (typeof body?.method !== "string" || !READ_RPC_METHODS.has(body.method)) {
      return c.json({ jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32601, message: "method not allowed" } });
    }
    return c.json((await upstream("solana rpc", deps.solanaRpc(body))) as object);
  });

  async function walletOf(c: Context<Vars>): Promise<string> {
    const f = deps.funding;
    if (!f) throw new ApiError(501, "not_configured", "funding not configured");
    const addresses = await upstream("wallets", f.addressesFor(c.get("userId"), c.req.raw));
    if (!addresses) throw new ApiError(404, "no_wallets", "no embedded Solana wallet found for user");
    return addresses.sol;
  }

  // Not gated on live trading or the terms: a user can always take their own money back.
  app.post("/v1/withdrawals/phoenix", async (c) => {
    const w = deps.withdrawals;
    if (!w) throw new ApiError(501, "not_configured", "withdrawals not configured");
    const built = await upstream("phoenix", w.phoenix(await walletOf(c)));
    if (!built) throw new ApiError(404, "nothing_to_withdraw", "no withdrawable USDC at Phoenix");
    return c.json({ venue: "phoenix", ...built });
  });

  app.post("/v1/withdrawals/phoenix/submit", async (c) => {
    const w = deps.withdrawals;
    if (!w) throw new ApiError(501, "not_configured", "withdrawals not configured");
    const body = (await readJson(c)) as { transaction?: unknown };
    if (typeof body?.transaction !== "string") throw new ApiError(400, "bad_request", "transaction is required");
    // Only a Phoenix transaction the user's own wallet pays for: this route is not a general relay.
    const owner = await walletOf(c);
    if (feePayerOf(body.transaction) !== owner || !topLevelPrograms(body.transaction).includes(PHOENIX_PROGRAM)) {
      throw new ApiError(400, "not_a_withdrawal", "not a Phoenix transaction signed by your wallet");
    }
    return c.json(await w.send(body.transaction));
  });

  app.post("/v1/withdrawals/pacifica", async (c) => {
    const pac = deps.withdrawals?.pacifica;
    if (!pac) throw new ApiError(501, "not_configured", "withdrawals not configured");
    const req = await upstream("pacifica", pac(await walletOf(c)).withdrawRequest());
    if (!req) throw new ApiError(404, "nothing_to_withdraw", "no withdrawable USDC at Pacifica (or less than its $1 fee)");
    return c.json({ venue: "pacifica", ...req });
  });

  app.post("/v1/withdrawals/pacifica/submit", async (c) => {
    const pac = deps.withdrawals?.pacifica;
    if (!pac) throw new ApiError(501, "not_configured", "withdrawals not configured");
    const b = (await readJson(c)) as { amount?: unknown; timestamp?: unknown; expiryWindow?: unknown; signature?: unknown };
    if (typeof b?.amount !== "string" || !/^\d+(\.\d{1,6})?$/.test(b.amount) || typeof b.timestamp !== "number"
      || typeof b.expiryWindow !== "number" || typeof b.signature !== "string" || !b.signature) {
      throw new ApiError(400, "bad_request", "amount (decimal string), timestamp, expiryWindow and signature are required");
    }
    // Sent for the logged-in user's own account; Pacifica checks the signature against that account.
    const w = { amount: b.amount, timestamp: b.timestamp, expiryWindow: b.expiryWindow, signature: b.signature };
    return c.json(await upstream("pacifica", pac(await walletOf(c)).submitWithdraw(w)));
  });

  // Not gated on live trading or the terms: a user can always take their own money back.
  async function privyWalletOf(c: Context<Vars>): Promise<string> {
    const s = deps.sweep;
    if (!s) throw new ApiError(501, "not_configured", "sweep not configured");
    const from = await upstream("privy", s.privyWalletOf(c.get("userId")));
    if (!from) throw new ApiError(404, "no_wallets", "this account has no Monktrader (Privy) wallet");
    return from;
  }

  app.post("/v1/wallet/sweep", async (c) => {
    const from = await privyWalletOf(c);
    const body = (await readJson(c)) as { to?: unknown };
    if (!isSolanaAddress(body?.to)) throw new ApiError(400, "bad_request", "to must be a Solana address");
    if (body.to === from) throw new ApiError(400, "bad_request", "to is the wallet being emptied");
    const round = await upstream("solana rpc", buildSweepRound(deps.sweep!.chain, from, body.to));
    return c.json({ from, to: body.to, ...round });
  });

  app.post("/v1/wallet/sweep/submit", async (c) => {
    const from = await privyWalletOf(c);
    const body = (await readJson(c)) as { transaction?: unknown };
    if (typeof body?.transaction !== "string") throw new ApiError(400, "bad_request", "transaction is required");
    // Only a transaction the user's Privy wallet pays for, calling only token and system programs: not a general relay.
    if (feePayerOf(body.transaction) !== from || !topLevelPrograms(body.transaction).every((p) => SWEEP_PROGRAMS.includes(p))) {
      throw new ApiError(400, "not_a_sweep", "not a transfer signed by your Monktrader wallet");
    }
    return c.json(await upstream("solana rpc", deps.sweep!.send(body.transaction)));
  });

  // The user's own takes. `owner` lets a browser notice that another account logged in and drop what it held.
  app.get("/v1/takes", async (c) => {
    if (!deps.takes) throw new ApiError(501, "not_configured", "takes store not configured");
    return c.json({ owner: c.get("userId"), takes: await deps.takes.list(c.get("userId")) });
  });

  app.post("/v1/takes", async (c) => {
    if (!deps.takes) throw new ApiError(501, "not_configured", "takes store not configured");
    const body = (await readJson(c)) as { takes?: unknown };
    if (!Array.isArray(body?.takes) || body.takes.length > MAX_TAKES_PER_PUT) throw new ApiError(400, "bad_request", `takes must be a list of at most ${MAX_TAKES_PER_PUT}`);
    const parsed = body.takes.map(parseStoredTake);
    if (parsed.some((t) => !t)) throw new ApiError(400, "bad_request", "each take needs an id, updatedAt and a data object under the size limit");
    await deps.takes.put(c.get("userId"), parsed as NonNullable<(typeof parsed)[number]>[]);
    return c.json({ saved: parsed.length });
  });

  app.get("/v1/terms", (c) => c.json({ version: TERMS_VERSION, text: TERMS_TEXT }));

  app.post("/v1/onboarding/terms", async (c) => {
    if (!deps.terms) throw new ApiError(501, "not_configured", "terms not configured");
    const body = (await readJson(c)) as { version?: unknown };
    if (typeof body?.version !== "string") throw new ApiError(400, "bad_request", "version is required");
    // The client must have shown the text it is accepting; an old tab can't accept text it never displayed.
    if (body.version !== TERMS_VERSION) throw new ApiError(409, "terms_outdated", `the current terms are version ${TERMS_VERSION}; reload and read them`);
    await deps.terms.accept(c.get("userId"), TERMS_VERSION, deps.now?.());
    return c.json({ version: TERMS_VERSION, accepted: true });
  });

  app.post("/v1/baskets/approve", async (c) => {
    const live = deps.live;
    if (!live) throw new ApiError(501, "not_configured", "live execution not configured");
    const { basket, legs, warnings } = validated(await readJson(c));
    // lp and loop legs are practice only; refuse here so a basket is never approved with a leg that can't be placed.
    const practiceOnly = legs.filter((l) => isYieldRail(l.rail));
    if (practiceOnly.length) throw new ApiError(409, "practice_only", "lp and loop legs run in practice only for now", practiceOnly.map((l) => ({ legId: l.id, rail: l.rail })));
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
    if (deps.terms && !(await hasAcceptedCurrent(deps.terms, c.get("userId")))) {
      throw new ApiError(409, "terms_not_accepted", "accept the current terms of service before trading live");
    }
    // Resolve the signer before consuming the single-use approval.
    const userId = c.get("userId");
    const { session, signer } = await signerFor(c);
    const approved = await live.quoteStore.take(userId, body.approvalId);
    if (!approved) {
      session.fail("approval not found");
      throw new ApiError(404, "approval_not_found", "approval not found, expired, or already used");
    }
    const adapters = live.adaptersFor ? await live.adaptersFor(userId) : deps.adapters;
    const ex = new Executor(adapters, { mode: "live", allowLive: true, signers: { solana: signer }, now: deps.now });
    run(session, async () => {
      const results = await ex.executeApproved(approved.legs, approved.quotes, { maxDriftBps: live.maxDriftBps });
      return {
        basketId: approved.basket.id,
        results: results.map((r) => ({
          legId: r.leg.id,
          rail: r.leg.rail,
          status: r.fill?.status ?? "error",
          ...(r.fill ? { fill: r.fill } : {}),
          ...(r.error ? { error: r.error } : {}),
        })),
      };
    });
    return reply(c, session, { basketId: approved.basket.id });
  });

  /**
   * The signer for one live run. Production: the user's wallet in the browser, through a signing session. Local dev:
   * the server's dev key (the session then never asks for anything).
   */
  async function signerFor(c: Context<Vars>): Promise<{ session: SigningSession; signer: Signer }> {
    const live = deps.live!;
    const userId = c.get("userId");
    const server = live.serverSignerFor ? await live.serverSignerFor(userId) : null;
    const owner = server?.address ?? (await walletOf(c));
    const session = sessions.create(userId, owner);
    return { session, signer: server ?? new BrowserSolanaSigner(session, live.allowedPrograms) };
  }

  /** Runs a live job in the background; its signature requests and result are read through the session. */
  function run(session: SigningSession, job: () => Promise<unknown>, after?: () => void): void {
    void job()
      .then((r) => session.finish(r), (e) => session.fail(e instanceof Error ? e.message : String(e)))
      .finally(() => after?.());
  }

  /**
   * Answers once the job either finishes (no signature needed, e.g. the dev key) or asks for its first signature.
   * Then the browser polls GET /v1/signing/:id, signs, and posts the signatures back.
   */
  async function reply(c: Context<Vars>, session: SigningSession, extra: Record<string, unknown> = {}) {
    await session.settledOrAsking();
    if (session.status === "failed") throw new ApiError(502, "execution_failed", session.error ?? "live run failed");
    if (session.status === "done") return c.json({ ...extra, sessionId: session.id, status: "done", ...(session.result as object) });
    return c.json({ ...extra, sessionId: session.id, status: "signing", requests: session.requests() });
  }

  app.get("/v1/signing/:id", (c) => {
    const s = sessions.get(c.req.param("id"), c.get("userId"));
    if (!s) throw new ApiError(404, "session_not_found", "signing session not found or expired");
    return c.json({
      sessionId: s.id,
      status: s.status === "running" ? "signing" : s.status,
      requests: s.requests(),
      ...(s.status === "done" ? { result: s.result } : {}),
      ...(s.error ? { error: s.error } : {}),
    });
  });

  app.post("/v1/signing/:id", async (c) => {
    const s = sessions.get(c.req.param("id"), c.get("userId"));
    if (!s) throw new ApiError(404, "session_not_found", "signing session not found or expired");
    const body = (await readJson(c)) as { signatures?: unknown; declined?: unknown };
    const sigs = Array.isArray(body?.signatures) ? body.signatures : [];
    const declined = Array.isArray(body?.declined) ? body.declined : [];
    let accepted = 0;
    const refused: string[] = [];
    for (const x of sigs as { id?: unknown; signedTransaction?: unknown; signature?: unknown }[]) {
      const value = typeof x?.signedTransaction === "string" ? x.signedTransaction : typeof x?.signature === "string" ? x.signature : null;
      if (typeof x?.id !== "string" || !value) throw new ApiError(400, "bad_request", "each signature needs an id and signedTransaction or signature (base64)");
      if (s.answer(x.id, value)) accepted++;
      else refused.push(x.id);
    }
    for (const id of declined) if (typeof id === "string") s.decline(id);
    return c.json({ accepted, refused });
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

  /** Live exit: close every open position on every rail; the user signs each order in the browser. */
  app.post("/v1/positions/close", async (c) => {
    const live = deps.live;
    const f = deps.funding;
    if (!live || !f) throw new ApiError(501, "not_configured", "live execution not configured");
    if (!live.enabled) throw new ApiError(409, "live_disabled", "live trading is disabled on this server");
    const userId = c.get("userId");
    const addresses = await upstream("wallets", f.addressesFor(userId, c.req.raw));
    if (!addresses) throw new ApiError(404, "no_wallets", "no embedded wallets found for user");
    // One close per user at a time: a double-click or client retry must not start a second sell run
    // (two concurrent sweeps would both try to sell the full balance). Single API instance → in-process lock.
    if (closingUsers.has(userId)) throw new ApiError(409, "close_in_progress", "a close-all for this user is already running");
    closingUsers.add(userId);
    let started = false;
    try {
      const { session, signer } = await signerFor(c);
      run(session, async () => {
        const adapters = live.adaptersFor ? await live.adaptersFor(userId) : deps.adapters;
        const results: CloseResult[] = [];
        for (const a of adapters) {
          if (!a.closeAll) continue;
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
        if (submitted.length && pred && swap?.closeAll && sweepMints.length) {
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
              results.push(...(await swap.closeAll({ owner: addresses.sol, signer }, { onlyMints: sweepMints })));
            } catch (e) {
              results.push({ rail: "spot", productId: sweepMints.join(","), status: "unknown", reason: `JupUSD conversion failed: ${e instanceof Error ? e.message : String(e)}` });
            }
          } else {
            results.push({ rail: "spot", productId: sweepMints.join(","), status: "unknown", reason: "prediction sell still filling; JupUSD proceeds will be converted on the next close" });
          }
        }
        return { results };
      }, () => closingUsers.delete(userId));
      started = true;
      return await reply(c, session);
    } finally {
      if (!started) closingUsers.delete(userId);
    }
  });

  app.get("/v1/paper/positions", async (c) => c.json({ positions: await deps.ledgerFor(c.get("userId")).all() }));

  app.get("/v1/paper/pnl", async (c) => {
    const positions = await deps.ledgerFor(c.get("userId")).all();
    const r = await markToMarket(positions, (p) => {
      const a = byRail.get(p.rail);
      if (!a) throw new Error(`no adapter for ${p.rail}`);
      return marks.get(`${p.rail}|${p.venue ?? ""}|${p.productId}|${p.outcome ?? ""}`, () =>
        a.markPrice({ productId: p.productId, outcome: p.outcome, ...(p.venue ? { venue: p.venue } : {}) }));
    }, (deps.now ?? Date.now)());
    return c.json(r);
  });

  // Stop a practice take: close every open position of the basket at the current mark and fix its result.
  app.post("/v1/paper/baskets/close", async (c) => {
    const body = (await readJson(c)) as { basketId?: unknown; allowUnpriced?: unknown };
    if (typeof body?.basketId !== "string" || !body.basketId) throw new ApiError(400, "bad_request", "basketId is required");
    const allowUnpriced = body.allowUnpriced === true;
    const ledger = deps.ledgerFor(c.get("userId"));
    const open = (await ledger.all()).filter((p) => p.basketId === body.basketId);
    if (open.length === 0) throw new ApiError(404, "not_found", "no open practice positions for this basket");
    const keyOf = (p: { rail: string; venue?: string; productId: string; outcome?: string }) => `${p.rail}|${p.venue ?? ""}|${p.productId}|${p.outcome ?? ""}`;
    const now = (deps.now ?? Date.now)();
    // All or nothing: a take is not half stopped, and it is not closed at a price that is minutes old. A product
    // that no venue prices any more would keep its take open for ever, so the user may ask again with
    // `allowUnpriced`: those positions close at the last price we have, or at what was paid when there is none.
    const prices = new Map<string, number>();
    const unpriced: string[] = [];
    for (const p of open) {
      const a = byRail.get(p.rail);
      const m = await (a ? marks.get(keyOf(p), () => a.markPrice({ productId: p.productId, outcome: p.outcome, ...(p.venue ? { venue: p.venue } : {}) })) : Promise.reject(new Error("no adapter"))).catch(() => undefined);
      if (!m || now - m.at > CLOSE_MAX_MARK_AGE_MS) {
        if (!allowUnpriced) throw new ApiError(503, "no_price", `no current price for ${p.legId}; nothing was closed, try again in a moment`);
        unpriced.push(p.legId);
      }
      prices.set(keyOf(p), m?.price ?? p.entryPrice);
    }
    const rows = await ledger.close(body.basketId, (p) => prices.get(keyOf(p))!, now);
    return c.json({ basketId: body.basketId, closedAt: now, rows, totalPnlUsd: rows.reduce((s, r) => s + r.pnlUsd, 0), unpriced: [...new Set(unpriced)] });
  });

  app.get("/v1/paper/closed", async (c) => c.json({ rows: await deps.ledgerFor(c.get("userId")).closed() }));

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
