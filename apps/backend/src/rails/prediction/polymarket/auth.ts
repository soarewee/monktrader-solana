import { createHmac } from "node:crypto";

export interface BuilderCreds {
  key: string;
  /** base64 */
  secret: string;
  passphrase: string;
}

/**
 * Builder API key headers for the relayer: HMAC-SHA256(base64Decode(secret), timestamp + method + path + body),
 * url-safe base64 with padding (docs.polymarket.com trading/wallets-auth "Create New Accounts").
 */
export function builderHeaders(creds: BuilderCreds, method: string, path: string, body: string, nowSec: number): Record<string, string> {
  const ts = String(Math.floor(nowSec));
  const sig = createHmac("sha256", Buffer.from(creds.secret, "base64")).update(`${ts}${method}${path}${body}`).digest("base64").replace(/\+/g, "-").replace(/\//g, "_");
  return { POLY_BUILDER_API_KEY: creds.key, POLY_BUILDER_PASSPHRASE: creds.passphrase, POLY_BUILDER_TIMESTAMP: ts, POLY_BUILDER_SIGNATURE: sig };
}
