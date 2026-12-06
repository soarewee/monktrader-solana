/** HTTP API entry.  npm run dev  (AUTH_MODE=dev for local testing without Privy tokens) */
import { existsSync } from "node:fs";
import { serve } from "@hono/node-server";
import { createApp } from "./api/app.js";
import { authenticatorFromEnv } from "./api/auth.js";
import { ledgerForUser } from "./api/userLedger.js";
import { buildAdapters, yieldVenues } from "./cli/buildAdapters.js";
import { loadEnv } from "./config/env.js";
import { privyFromEnv } from "./privy/client.js";
import { JupiterClient } from "./rails/jupiter/client.js";
import type { JupiterPredictionVenue } from "./rails/prediction/jupiter.js";
import { TokenRegistry } from "./rails/jupiter/tokens.js";
import { walletSol, walletTokenBalance } from "./funding/balances.js";
import { QuoteStore, type ApprovalStore } from "./engine/quoteStore.js";
import { connectDb, migrate } from "./db/db.js";
import { MemoryCatalogStore, PgCatalogStore } from "./catalog/store.js";
import { CatalogSyncer, defaultSources, pgCatalogLock } from "./catalog/sync.js";
import { PgPaperLedger } from "./engine/paper/pgLedger.js";
import { PgQuoteStore } from "./engine/pgQuoteStore.js";
import { assertProductionConfig, corsOriginsFromEnv } from "./serverConfig.js";
import { runSelfTest } from "./selftest.js";
import { PrivySolanaSigner, userWallets } from "./signers/privy.js";
import { LocalSolanaSigner } from "./signers/localSolana.js";
import { GuardedSolanaSigner } from "./signers/guarded.js";
import { SOLANA_BASE_PROGRAMS } from "./privy/policies.js";
import { MemoryTermsStore, PgTermsStore } from "./onboarding/terms.js";
import { MemoryTakeStore, PgTakeStore } from "./api/takeStore.js";
import { PhoenixPerpVenue } from "./rails/perp/phoenix.js";
import { PacificaPerpVenue } from "./rails/perp/pacifica.js";
import { PhoenixMidFeed } from "./rails/perp/phoenixMids.js";
import { sendAndConfirm } from "./lib/solanaSend.js";
import { postJson } from "./lib/http.js";

/** Jupiter prediction markets settle sells in JupUSD (observed 2026-11-22). */
const JUPUSD_MINT = "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD";

for (const f of [".env", ".env.devwallets"]) if (existsSync(f)) process.loadEnvFile(f);
const env = loadEnv();
assertProductionConfig(env);
// Postgres when configured (production); JSON files + memory for local dev.
const db = env.DATABASE_URL ? connectDb(env.DATABASE_URL) : undefined;
if (db) await migrate(db);
const quoteStore: ApprovalStore = db ? new PgQuoteStore(db, { ttlMs: 60_000 }) : new QuoteStore({ ttlMs: 60_000 });
const privy = privyFromEnv(env);
// One WebSocket subscription carries every Phoenix mid, so marking positions spends none of Phoenix's REST budget.
const phoenixMids = new PhoenixMidFeed({ onError: (e) => console.warn(`phoenix mids stream: ${e instanceof Error ? e.message : String(e)}`) }).start();
const feeds = { phoenixMid: phoenixMids.mid };
const adapters = buildAdapters(env, { feeds });
const jup = new JupiterClient(env.JUPITER_API_KEY);
const extraPrograms = (env.PRIVY_EXTRA_SOLANA_PROGRAMS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const allowedPrograms = [...SOLANA_BASE_PROGRAMS, ...extraPrograms];

// The catalog gets its own small pool: a sync holds a lock connection for minutes and must never queue live quotes.
const catalogDb = env.DATABASE_URL ? connectDb(env.DATABASE_URL, { max: 3, idleTimeout: 0 }) : undefined;
const catalogStore = catalogDb ? new PgCatalogStore(catalogDb) : new MemoryCatalogStore();
const catalogSyncer = new CatalogSyncer({
  store: catalogStore,
  sources: () => defaultSources({ jupiterApiKey: env.JUPITER_API_KEY, kaminoVaults: env.KAMINO_VAULTS }),
  ...(catalogDb ? { lock: pgCatalogLock(catalogDb) } : {}),
  log: (m) => console.log(`[catalog] ${m}`),
});
if (db) catalogSyncer.startDaily(env.CATALOG_SYNC_HOURS);

// Local dev only (AUTH_MODE=dev, which production refuses): the dev key signs live orders behind the same guard as Privy.
const devSigner =
  env.AUTH_MODE === "dev" && env.DEV_SOL_KEYPAIR_PATH
    ? new GuardedSolanaSigner(await LocalSolanaSigner.fromKeypairFile(env.DEV_SOL_KEYPAIR_PATH), allowedPrograms)
    : undefined;
if (devSigner && env.DEV_SOL_ADDRESS && devSigner.address !== env.DEV_SOL_ADDRESS) throw new Error("DEV_SOL_KEYPAIR_PATH does not match DEV_SOL_ADDRESS");

/** The user's Solana wallet address: Privy embedded wallet, or the dev wallet in AUTH_MODE=dev. */
const solanaOf = async (userId: string): Promise<string | null> =>
  env.AUTH_MODE === "dev" ? (devSigner?.address ?? env.DEV_SOL_ADDRESS ?? null) : ((await userWallets(privy, userId)).solana?.address ?? null);

// Kamino's market list is read once at boot, so the first "Loop it" doesn't wait for ~50 markets.
const yields = yieldVenues(adapters);
yields.warm?.();

const app = createApp({
  adapters,
  auth: authenticatorFromEnv(env, privy),
  ledgerFor: db ? (userId) => new PgPaperLedger(db, userId) : ledgerForUser(),
  corsOrigins: corsOriginsFromEnv(env),
  stableSweepMints: [JUPUSD_MINT],
  healthCheck: db ? async () => (await db`SELECT 1 AS ok`).length === 1 : undefined,
  prediction: adapters.find((a) => a.rail === "prediction")?.venue("jupiter") as JupiterPredictionVenue | undefined,
  yieldVenues: yields,
  catalog: { store: catalogStore, syncer: catalogSyncer, ...(env.CATALOG_SYNC_TOKEN ? { syncToken: env.CATALOG_SYNC_TOKEN } : {}) },
  tokens: new TokenRegistry(jup),
  funding: {
    addressesFor: async (userId) => {
      const sol = await solanaOf(userId);
      return sol ? { sol } : null;
    },
    walletUsdc: (sol) => walletTokenBalance(sol, env.QUOTE_MINT_USDC, env.HELIUS_RPC_URL),
  },
  terms: db ? new PgTermsStore(db) : new MemoryTermsStore(),
  takes: db ? new PgTakeStore(db) : new MemoryTakeStore(),
  solanaRpc: (body) => postJson(env.HELIUS_RPC_URL, body),
  withdrawals: {
    phoenix: (owner) => new PhoenixPerpVenue({ owner, rpcUrl: env.HELIUS_RPC_URL }).buildWithdraw(),
    send: (signed) => sendAndConfirm(env.HELIUS_RPC_URL, signed),
    pacifica: (owner) => new PacificaPerpVenue({ owner }),
  },
  onboarding: {
    solanaSol: (sol) => walletSol(sol, env.HELIUS_RPC_URL),
    signerInfo: { signerId: env.PRIVY_SIGNER_ID ?? "", policyId: env.PRIVY_POLICY_ID_SOLANA ?? "" },
  },
  live: {
    enabled: env.EXECUTION_MODE === "live" && env.ALLOW_LIVE_TRADING,
    quoteStore,
    maxDriftBps: 100,
    adaptersFor: async (userId) => {
      const sol = await solanaOf(userId);
      return sol ? buildAdapters(env, { solOwner: sol, feeds }) : adapters;
    },
    // Server signs only with the Solana wallet the user delegated to our key quorum (policy-restricted).
    signersFor: async (userId) => {
      if (env.AUTH_MODE === "dev") return devSigner ? { solana: devSigner } : null;
      const key = env.PRIVY_AUTH_PRIVATE_KEY;
      if (!key) return null;
      const w = await userWallets(privy, userId);
      if (!w.solana?.delegated) return null;
      return { solana: new PrivySolanaSigner(privy, { walletId: w.solana.id, address: w.solana.address, authKey: key, guard: { allowedPrograms } }) };
    },
  },
});

serve({ fetch: app.fetch, port: env.PORT, hostname: "::" }, (info) =>
  console.log(`api listening on :${info.port} (auth=${env.AUTH_MODE}, mode=${env.EXECUTION_MODE}, db=${db ? "postgres" : "files"})`),
);
void runSelfTest(env);
