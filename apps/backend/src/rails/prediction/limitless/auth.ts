import { createHmac } from "node:crypto";

export interface LimitlessToken {
  tokenId: string;
  /** base64 */
  secret: string;
}

/** Scoped API token headers: base64 HMAC-SHA256 of `${iso}\n${METHOD}\n${pathWithQuery}\n${body}` (docs: authentication). */
export function limitlessHeaders(t: LimitlessToken, method: string, pathWithQuery: string, body: string, isoTimestamp: string): Record<string, string> {
  const signature = createHmac("sha256", Buffer.from(t.secret, "base64")).update(`${isoTimestamp}\n${method}\n${pathWithQuery}\n${body}`).digest("base64");
  return { "lmts-api-key": t.tokenId, "lmts-timestamp": isoTimestamp, "lmts-signature": signature };
}
