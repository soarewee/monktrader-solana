/** HTTP API entry.  npm run dev  (AUTH_MODE=dev for local testing without Privy tokens) */
import { existsSync } from "node:fs";
import { serve } from "@hono/node-server";
import { getJson } from "./lib/http.js";
import { createApp } from "./api/app.js";
import { authenticatorFromEnv } from "./api/auth.js";
import { ledgerForUser } from "./api/userLedger.js";
import { buildAdapters } from "./cli/buildAdapters.js";
import { loadEnv } from "./config/env.js";
import { privyFromEnv } from "./privy/client.js";
import { JupiterClient } from "./rails/jupiter/client.js";
import { JupiterPredictionAdapter } from "./rails/jupiter/prediction.js";
import { PredictionRouter } from "./rails/prediction/router.js";
import { MemoryPolymarketAccounts, PgPolymarketAccounts } from "./rails/prediction/polymarket/accounts.js";
import { PolymarketOnboarding } from "./rails/prediction/polymarket/onboarding.js";
import { PolymarketRelayer } from "./rails/prediction/polymarket/relayer.js";
import { polymarketLiveFor } from "./rails/prediction/polymarket/wire.js";
import { LimitlessPartnerClient, limitlessApprovalTxs, MemoryLimitlessAccounts, PgLimitlessAccounts } from "./rails/prediction/limitless/client.js";
import { limitlessLiveFor } from "./rails/prediction/limitless/wire.js";
import { fundPolymarket } from "./funding/toPolymarket.js";
import { TokenRegistry } from "./rails/jupiter/tokens.js";
import { fetchBalances } from "./funding/balances.js";
import { RebalanceExecutor } from "./funding/rebalance.js";
import { solanaSenderFromRpc } from "./funding/transfers.js";
import { CCTP } from "./funding/cctp/constants.js";
import { IrisClient } from "./funding/cctp/iris.js";
import { HYPERCORE_SOLANA_FORWARD_FEE_USDC } from "./funding/hyperCoreWithdraw.js";
import { QuoteStore, type ApprovalStore } from "./engine/quoteStore.js";
import { connectDb, migrate } from "./db/db.js";
import { MemoryCatalogStore, PgCatalogStore } from "./catalog/store.js";
import { CatalogSyncer, defaultSources, pgCatalogLock } from "./catalog/sync.js";
import { PgPaperLedger } from "./engine/paper/pgLedger.js";
import { PgQuoteStore } from "./engine/pgQuoteStore.js";
import { PgRebalanceState } from "./funding/rebalanceState.js";
import { assertProductionConfig, corsOriginsFromEnv } from "./serverConfig.js";
import { MemoryDepositStore, PgDepositStore } from "./onboarding/depositStore.js";

/** Jupiter prediction markets settle sells in JupUSD (observed 2026-11-22). */
const JUPUSD_MINT = "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD";
import { runSelfTest } from "./selftest.js";
import type { Signer } from "./rails/RailAdapter.js";
import { PrivyEvmSigner, PrivySolanaSigner, userWallets } from "./signers/privy.js";
import { SOLANA_BASE_PROGRAMS } from "./privy/policies.js";
import { getAbstraction, getUserRole } from "./rails/hyperliquid/account.js";
import { hlInfoUrl } from "./rails/hyperliquid/markets.js";
import { postJson } from "./lib/http.js";

for (const f of [".env", ".env.devwallets"]) if (existsSync(f)) process.loadEnvFile(f);
const env = loadEnv();
assertProductionConfig(env);
// Postgres when configured (production); JSON files + memory for local dev.
const db = env.DATABASE_URL ? connectDb(env.DATABASE_URL) : undefined;
if (db) await migrate(db);
const quoteStore: ApprovalStore = db ? new PgQuoteStore(db, { ttlMs: 60_000 }) : new QuoteStore({ ttlMs: 60_000 });
const privy = privyFromEnv(env);
const adapters = buildAdapters(env);
const jup = new JupiterClient(env.JUPITER_API_KEY);
const iris = new IrisClient(CCTP.iris.mainnet);
const hlInfo = (body: Record<string, unknown>) => postJson(hlInfoUrl(env.HL_NETWORK), body);
const extraPrograms = (env.PRIVY_EXTRA_SOLANA_PROGRAMS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

// Polymarket direct: needs the builder account + a session-key encryption key; otherwise read/paper only.
const pmCreds =
  env.POLYMARKET_BUILDER_KEY && env.POLYMARKET_BUILDER_SECRET && env.POLYMARKET_BUILDER_PASSPHRASE && env.POLYMARKET_SESSION_ENC_KEY
    ? { key: env.POLYMARKET_BUILDER_KEY, secret: env.POLYMARKET_BUILDER_SECRET, passphrase: env.POLYMARKET_BUILDER_PASSPHRASE, encKey: env.POLYMARKET_SESSION_ENC_KEY }
    : undefined;
const pmAccounts = db ? new PgPolymarketAccounts(db) : new MemoryPolymarketAccounts();
const pmOnboarding = pmCreds ? new PolymarketOnboarding({ relayer: new PolymarketRelayer(pmCreds), accounts: pmAccounts, encKey: pmCreds.encKey }) : undefined;

// Limitless: partner token (HMAC). USDC + CTF on Base are protocol constants (docs: smart-contracts).
const LM_BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const LM_CTF = "0xC9c98965297Bc527861c898329Ee280632B76e18";
const lmClient = env.LIMITLESS_TOKEN_ID && env.LIMITLESS_TOKEN_SECRET ? new LimitlessPartnerClient({ tokenId: env.LIMITLESS_TOKEN_ID, secret: env.LIMITLESS_TOKEN_SECRET }) : undefined;
const lmAccounts = db ? new PgLimitlessAccounts(db) : new MemoryLimitlessAccounts();
/** The user's Polymarket bridge EVM deposit address (Circle-minted Polygon USDC sent here becomes pUSD in their wallet). */
const polymarketBridgeAddress = async (depositWallet: string): Promise<string> => {
  const r = (await postJson("https://bridge.polymarket.com/deposit", { address: depositWallet }, {
    headers: env.POLYMARKET_BUILDER_CODE ? { "X-Builder-Code": env.POLYMARKET_BUILDER_CODE } : {},
  })) as { address?: { evm?: string } };
  if (!r.address?.evm) throw new Error("polymarket bridge returned no EVM deposit address");
  return r.address.evm;
};
const evmOwner = async (userId: string) => (env.AUTH_MODE === "dev" ? (env.DEV_EVM_ADDRESS ?? null) : ((await userWallets(privy, userId)).evm?.address ?? null));

// The catalog gets its own small pool: a sync holds a lock connection for minutes and must never queue live quotes.
const catalogDb = env.DATABASE_URL ? connectDb(env.DATABASE_URL, { max: 3, idleTimeout: 0 }) : undefined;
const catalogStore = catalogDb ? new PgCatalogStore(catalogDb) : new MemoryCatalogStore();
const catalogSyncer = new CatalogSyncer({
  store: catalogStore,
  sources: () => defaultSources({ dexes: env.HL_ALLOWED_DEXES, jupiterApiKey: env.JUPITER_API_KEY, opinionApiKey: env.OPINION_API_KEY }),
  ...(catalogDb ? { lock: pgCatalogLock(catalogDb) } : {}),
  log: (m) => console.log(`[catalog] ${m}`),
});
// In-memory (no DATABASE_URL) the catalog would hold ~150k markets in RAM: sync on a timer only with Postgres.
if (db) catalogSyncer.startDaily(env.CATALOG_SYNC_HOURS);

const app = createApp({
  adapters,
  auth: authenticatorFromEnv(env, privy),
  ledgerFor: db ? (userId) => new PgPaperLedger(db, userId) : ledgerForUser(),
  corsOrigins: corsOriginsFromEnv(env),
  stableSweepMints: [JUPUSD_MINT],
  healthCheck: db ? async () => (await db`SELECT 1 AS ok`).length === 1 : undefined,
  prediction: adapters.find((a): a is JupiterPredictionAdapter => a.rail === "jupiter-prediction"),
  predictionRouter: adapters.find((a): a is PredictionRouter => a.rail === "prediction"),
  catalog: { store: catalogStore, syncer: catalogSyncer, ...(env.CATALOG_SYNC_TOKEN ? { syncToken: env.CATALOG_SYNC_TOKEN } : {}) },
  ...(pmOnboarding && env.PRIVY_AUTH_PRIVATE_KEY
    ? {
        fundPolymarket: async (userId: string, amountUsd: number) => {
          const w = await userWallets(privy, userId);
          if (!w.solana?.delegated || !w.evm) throw new Error("delegate the Solana server signer and create the EVM wallet first");
          const solana = w.solana;
          await pmOnboarding.state(userId, w.evm.address); // deploys the Deposit Wallet if needed (no user signature)
          const acct = (await pmAccounts.get(userId))!;
          return fundPolymarket(
            { owner: solana.address, depositWallet: acct.depositWallet, amountUsd },
            {
              bridgeAddress: polymarketBridgeAddress,
              fees: () => iris.fees(CCTP.domains.solana, CCTP.domains.polygon, { forward: true }),
              sender: solanaSenderFromRpc(env.HELIUS_RPC_URL),
              transferStatus: (sig) => iris.transferStatus(sig),
              signerFor: (evmRecipients) =>
                new PrivySolanaSigner(privy, {
                  walletId: solana.id, address: solana.address, authKey: env.PRIVY_AUTH_PRIVATE_KEY!,
                  guard: { allowedPrograms: [...SOLANA_BASE_PROGRAMS, ...extraPrograms], evmRecipients },
                }),
            },
          );
        },
      }
    : {}),
  predictionReady: async (userId, venue) => {
    if (venue === "polymarket") {
      if (!pmCreds) return "polymarket live trading is not configured on this server";
      const a = await pmAccounts.get(userId);
      const fresh = a?.stage === "ready" && a.validUntil != null && a.validUntil - Date.now() / 1000 > 86_400;
      return fresh ? null : "polymarket onboarding required (GET /v1/polymarket/onboarding)";
    }
    if (venue === "limitless") {
      if (!lmClient) return "limitless live trading is not configured on this server";
      return (await lmAccounts.get(userId)) ? null : "limitless onboarding required (GET /v1/limitless/onboarding)";
    }
    return `${venue} is search-only`;
  },
  ...(lmClient
    ? {
        limitless: {
          ownerFor: evmOwner,
          account: (userId: string) => lmAccounts.get(userId),
          signingMessage: () => lmClient.signingMessage(),
          register: async (userId: string, eoa: string, message: string, signature: string) => {
            const { profileId } = await lmClient.createSubAccount(eoa, message, signature);
            await lmAccounts.put({ userId, eoa, profileId });
            return { profileId };
          },
          approvals: async (slug?: string) => {
            if (!slug) return [];
            const m = (await getJson(`https://api.limitless.exchange/markets/${encodeURIComponent(slug)}`)) as { venue?: { exchange: string; feeModule?: string | null } };
            return m.venue ? limitlessApprovalTxs({ usdc: LM_BASE_USDC, ctf: LM_CTF, exchange: m.venue.exchange, feeModule: m.venue.feeModule ?? null }) : [];
          },
        },
      }
    : {}),
  ...(pmOnboarding
    ? {
        polymarket: {
          ownerFor: evmOwner,
          onboarding: pmOnboarding,
        },
      }
    : {}),
  tokens: new TokenRegistry(jup),
  funding: {
    // Dev: x-dev-evm / x-dev-sol headers or the dev wallets. Privy users are resolved in live wiring (userWallets).
    addressesFor: async (userId, req) => {
      if (env.AUTH_MODE !== "dev") {
        const w = await userWallets(privy, userId);
        return w.evm && w.solana ? { evm: w.evm.address, sol: w.solana.address } : null;
      }
      const evm = req.headers.get("x-dev-evm") ?? env.DEV_EVM_ADDRESS;
      const sol = req.headers.get("x-dev-sol") ?? env.DEV_SOL_ADDRESS;
      return evm && sol ? { evm, sol } : null;
    },
    balances: (a) => fetchBalances(a, { hlNetwork: env.HL_NETWORK, solanaRpcUrl: env.HELIUS_RPC_URL, usdcMint: env.QUOTE_MINT_USDC }),
    rebalancer: new RebalanceExecutor({
      fees: () => iris.fees(CCTP.domains.solana, CCTP.domains.hyperEvm, { forward: true, hyperCoreDeposit: true }),
      sender: solanaSenderFromRpc(env.HELIUS_RPC_URL),
      transferStatus: (sig) => iris.transferStatus(sig),
      usdcMint: env.QUOTE_MINT_USDC,
      ...(db ? { state: new PgRebalanceState(db) } : {}),
    }),
    fees: async () => {
      const f = await iris.fees(CCTP.domains.solana, CCTP.domains.hyperEvm, { forward: true, hyperCoreDeposit: true });
      // Fast fee is bps of the amount; 1 bp on ≤$1,000 MVP baskets adds ≤ $0.10.
      return { toHyperCoreUsd: Number(f.forwardFeeHigh) / 1e6 + 0.1, toSolanaUsd: HYPERCORE_SOLANA_FORWARD_FEE_USDC, minTransferUsd: 1 };
    },
  },
  onboarding: {
    role: (addr) => getUserRole(addr, hlInfo),
    abstraction: (addr) => getAbstraction(addr, hlInfo),
    solanaUsdc: async (sol) => {
      const r = await postJson<{ result?: { value: { account: { data: { parsed: { info: { tokenAmount: { uiAmount: number | null } } } } } }[] } }>(env.HELIUS_RPC_URL, {
        jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner", params: [sol, { mint: env.QUOTE_MINT_USDC }, { encoding: "jsonParsed" }],
      });
      return (r.result?.value ?? []).reduce((s, a) => s + (a.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0);
    },
    solanaSol: async (sol) => {
      const r = await postJson<{ result?: { value: number } }>(env.HELIUS_RPC_URL, { jsonrpc: "2.0", id: 1, method: "getBalance", params: [sol] });
      return (r.result?.value ?? 0) / 1e9;
    },
    hlNetwork: env.HL_NETWORK,
    depositsEnabled: env.ALLOW_ONBOARDING_DEPOSITS,
    deposits: db ? new PgDepositStore(db) : new MemoryDepositStore(),
    signerInfo: { signerId: env.PRIVY_SIGNER_ID ?? "", policyIds: { evm: env.PRIVY_POLICY_ID_EVM ?? "", solana: env.PRIVY_POLICY_ID_SOLANA ?? "" } },
  },
  live: {
    enabled: env.EXECUTION_MODE === "live" && env.ALLOW_LIVE_TRADING,
    quoteStore,
    maxDriftBps: 100,
    adaptersFor: async (userId) => {
      if (env.AUTH_MODE === "dev") return adapters;
      const w = await userWallets(privy, userId);
      const prediction =
        pmCreds || lmClient
          ? {
              userId,
              ...(pmCreds ? { polymarket: polymarketLiveFor(userId, { accounts: pmAccounts, encKey: pmCreds.encKey, builderCode: env.POLYMARKET_BUILDER_CODE }) } : {}),
              ...(lmClient ? { limitless: limitlessLiveFor(userId, { accounts: lmAccounts, postOrder: (b) => lmClient.postOrder(b) }) } : {}),
            }
          : undefined;
      return w.solana ? buildAdapters(env, { solOwner: w.solana.address, ...(prediction ? { prediction } : {}) }) : adapters;
    },
    // Server signs only with wallets the user delegated to our key quorum (policy-restricted).
    signersFor: async (userId) => {
      const key = env.PRIVY_AUTH_PRIVATE_KEY;
      if (!key || env.AUTH_MODE === "dev") return null;
      const w = await userWallets(privy, userId);
      const out: Partial<Record<Signer["kind"], Signer>> = {};
      if (w.evm?.delegated) out.evm = new PrivyEvmSigner(privy, { walletId: w.evm.id, address: w.evm.address, authKey: key });
      if (w.solana?.delegated) {
        out.solana = new PrivySolanaSigner(privy, {
          walletId: w.solana.id, address: w.solana.address, authKey: key,
          guard: { allowedPrograms: [...SOLANA_BASE_PROGRAMS, ...extraPrograms], ...(w.evm ? { hyperCoreRecipient: w.evm.address } : {}) },
        });
      }
      return Object.keys(out).length ? out : null;
    },
  },
});

serve({ fetch: app.fetch, port: env.PORT, hostname: "::" }, (info) =>
  console.log(`api listening on :${info.port} (auth=${env.AUTH_MODE}, mode=${env.EXECUTION_MODE}, hl=${env.HL_NETWORK}, db=${db ? "postgres" : "files"})`),
);
void runSelfTest(env);
