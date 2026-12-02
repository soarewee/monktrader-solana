import type { Env } from "./config/env.js";

/** Refuse to boot a production server that would silently lose state or trust dev auth. */
export function assertProductionConfig(env: Env): void {
  if (env.NODE_ENV !== "production") return;
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required in production (approvals, ledger, rebalance state)");
  if (env.AUTH_MODE !== "privy") throw new Error("AUTH_MODE must be privy in production");
}

/** Allowed browser origins: CORS_ORIGINS (comma-separated) or the local frontend dev servers. */
export function corsOriginsFromEnv(env: Env): string[] {
  const list = (env.CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : ["http://localhost:3000", "http://localhost:5173"];
}
