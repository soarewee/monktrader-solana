import { z } from "zod";

const bool = z
  .string()
  .optional()
  .transform((v) => v === "true");

const EnvSchema = z.object({
  PRIVY_APP_ID: z.string().min(1),
  PRIVY_APP_SECRET: z.string().min(1),
  JUPITER_API_KEY: z.string().min(1),
  JUPITER_REFERRAL_ACCOUNT: z.string().optional(),
  HELIUS_RPC_URL: z.string().url(),
  SOLANA_RPC_BACKUP_URL: z.string().url().optional(),
  ALCHEMY_API_KEY: z.string().min(1),
  ARBITRUM_RPC_URL: z.string().url().optional(),
  HYPEREVM_RPC_URL: z.string().url().optional(),
  HYPEREVM_TESTNET_RPC_URL: z.string().url().optional(),
  /** Default MUST be testnet. */
  HL_NETWORK: z.enum(["testnet", "mainnet"]).default("testnet"),
  /** HIP-3 dexes legs may trade on, comma-separated (main dex always allowed). */
  /** Prediction venues treated as sponsors (comma-separated, e.g. "limitless"). */
  PREDICTION_SPONSORED_VENUES: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((d) => d.trim()).filter(Boolean))
    .pipe(z.array(z.enum(["polymarket", "limitless", "opinion"]))),
  /** How much worse (bps of all-in cost per contract) a sponsored route may be and still win. 0 = best execution first. */
  PREDICTION_MAX_SPONSOR_PREMIUM_BPS: z.coerce.number().int().min(0).max(500).default(0),
  /** Polymarket builder account (polymarket.com → Settings → Builders): relayer auth for deposit wallets/session keys. */
  POLYMARKET_BUILDER_KEY: z.string().optional(),
  POLYMARKET_BUILDER_SECRET: z.string().optional(),
  POLYMARKET_BUILDER_PASSPHRASE: z.string().optional(),
  /** bytes32 builder code attached to orders (attribution; our fee rate is set on the profile, default 0 bps). */
  POLYMARKET_BUILDER_CODE: z.string().optional(),
  /** Our builder taker fee as set on the Polymarket builder profile (bps of notional); quotes include it. */
  POLYMARKET_BUILDER_FEE_BPS: z.coerce.number().int().min(0).max(100).default(0),
  /** base64 32-byte key that encrypts per-user Polymarket session keys at rest. */
  POLYMARKET_SESSION_ENC_KEY: z.string().optional(),
  /** Limitless scoped API token (HMAC); creating user sub-accounts needs the partner `account_creation` scope. */
  LIMITLESS_TOKEN_ID: z.string().optional(),
  LIMITLESS_TOKEN_SECRET: z.string().optional(),
  /** Limitless venue exchange addresses the Privy EVM policy allows `Order` signatures for (comma-separated). */
  LIMITLESS_EXCHANGES: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((d) => d.trim()).filter(Boolean)),
  /** Opinion Open API key; Opinion is search/compare only and is skipped without a key. */
  OPINION_API_KEY: z.string().optional(),
  /** Product catalog: sync when the last one is older than this many hours (0 = never on a timer). */
  CATALOG_SYNC_HOURS: z.coerce.number().min(0).default(24),
  /** Bearer token for POST /v1/catalog/sync (manual sync). Unset = no manual trigger route. */
  CATALOG_SYNC_TOKEN: z.string().min(16).optional(),
  HL_ALLOWED_DEXES: z
    .string()
    .default("xyz,io,para")
    .transform((v) => v.split(",").map((d) => d.trim()).filter(Boolean)),
  EXECUTION_MODE: z.enum(["paper", "live"]).default("paper"),
  /** Hard kill switch for anything that moves funds. */
  ALLOW_LIVE_TRADING: bool,
  /** Allow the onboarding $10 deposit (user funds → user's own HL account) while live trading stays off. */
  ALLOW_ONBOARDING_DEPOSITS: bool,
  DEV_EVM_PRIVATE_KEY: z.string().optional(),
  DEV_SOL_PRIVATE_KEY: z.string().optional(),
  DEV_EVM_ADDRESS: z.string().optional(),
  DEV_SOL_ADDRESS: z.string().optional(),
  /** Quote currency for Jupiter swaps (USDC). A currency constant, not a product id. */
  QUOTE_MINT_USDC: z.string().default("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
  HL_BUILDER_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  HL_BUILDER_FEE_TENTHS_BP: z.coerce.number().int().min(0).max(100).optional(),
  PAPER_LEDGER_PATH: z.string().default("data/paper/ledger.json"),
  /** privy = verify Privy access tokens; dev = trust x-dev-user header (refused in production). */
  PRIVY_AUTH_PRIVATE_KEY: z.string().optional(),
  PRIVY_SIGNER_ID: z.string().optional(),
  PRIVY_POLICY_ID_EVM: z.string().optional(),
  PRIVY_POLICY_ID_SOLANA: z.string().optional(),
  PRIVY_EXTRA_SOLANA_PROGRAMS: z.string().optional(),
  AUTH_MODE: z.enum(["privy", "dev"]).default("privy"),
  DATABASE_URL: z.string().optional(),
  CORS_ORIGINS: z.string().optional(),
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().default(8787),
});

export type Env = z.infer<typeof EnvSchema>;

/** Parses process.env. Comments after values in .env are stripped by Node's loader. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const cleaned = Object.fromEntries(
    Object.entries(source).map(([k, v]) => [k, v === "" ? undefined : v?.replace(/\s+#.*$/, "").trim()]),
  );
  return EnvSchema.parse(cleaned);
}
