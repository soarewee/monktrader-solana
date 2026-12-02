import { z } from "zod";
import { VenueIdSchema } from "../domain/types.js";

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
  /** Venues treated as sponsors in every category router (comma-separated venue ids, e.g. "raydium"). */
  SPONSORED_VENUES: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((d) => d.trim()).filter(Boolean))
    .pipe(z.array(VenueIdSchema)),
  /** How much worse (bps of the best score) a sponsored venue may be and still win. 0 = best execution first. */
  MAX_SPONSOR_PREMIUM_BPS: z.coerce.number().int().min(0).max(500).default(0),
  /**
   * Curated Kamino vaults (comma-separated addresses): liquid, open, non-test stablecoin vaults only. Default: Steakhouse
   * USDC (the docs' example, ~$16M, instant-exit buffer ~$100k).
   */
  KAMINO_VAULTS: z
    .string()
    .default("HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E")
    .transform((v) => v.split(",").map((d) => d.trim()).filter(Boolean)),
  /** Product catalog: sync when the last one is older than this many hours (0 = never on a timer). */
  CATALOG_SYNC_HOURS: z.coerce.number().min(0).default(24),
  /** Bearer token for POST /v1/catalog/sync (manual sync). Unset = no manual trigger route. */
  CATALOG_SYNC_TOKEN: z.string().min(16).optional(),
  EXECUTION_MODE: z.enum(["paper", "live"]).default("paper"),
  /** Hard kill switch for anything that moves funds. */
  ALLOW_LIVE_TRADING: bool,
  DEV_SOL_PRIVATE_KEY: z.string().optional(),
  DEV_SOL_ADDRESS: z.string().optional(),
  /** Local dev only (AUTH_MODE=dev): 64-byte JSON keypair that signs live orders behind the Solana guard. */
  DEV_SOL_KEYPAIR_PATH: z.string().optional(),
  /** Quote currency for Jupiter swaps (USDC). A currency constant, not a product id. */
  QUOTE_MINT_USDC: z.string().default("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
  PAPER_LEDGER_PATH: z.string().default("data/paper/ledger.json"),
  /** privy = verify Privy access tokens; dev = trust x-dev-user header (refused in production). */
  PRIVY_AUTH_PRIVATE_KEY: z.string().optional(),
  PRIVY_SIGNER_ID: z.string().optional(),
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
