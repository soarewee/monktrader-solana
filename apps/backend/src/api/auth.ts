import type { PrivyClient } from "@privy-io/node";
import type { Env } from "../config/env.js";

export type Authenticator = (req: Request) => Promise<{ userId: string } | null>;

/** Verifies the Privy access token from `Authorization: Bearer <token>` (or the privy-token cookie). */
export function privyAuthenticator(privy: PrivyClient): Authenticator {
  return async (req) => {
    const header = req.headers.get("authorization");
    const bearer = header?.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
    const cookie = req.headers
      .get("cookie")
      ?.split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith("privy-token="))
      ?.slice("privy-token=".length);
    const token = bearer || cookie;
    if (!token) return null;
    try {
      const claims = await privy.utils().auth().verifyAccessToken(token);
      return { userId: claims.user_id };
    } catch {
      return null;
    }
  };
}

/**
 * Local development only: trusts `x-dev-user`, or `Authorization: Bearer dev:<user>` (what the web app sends with
 * VITE_DEV_USER, so a browser needs no extra CORS header). Namespaced so it can never collide with a Privy DID.
 */
export function devAuthenticator(): Authenticator {
  return async (req) => {
    const bearer = /^Bearer dev:(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    const u = (req.headers.get("x-dev-user") ?? bearer)?.trim();
    return u ? { userId: `dev:${u}` } : null;
  };
}

export function authenticatorFromEnv(env: Env, privy?: PrivyClient): Authenticator {
  if (env.AUTH_MODE === "dev") {
    if (env.NODE_ENV === "production") throw new Error("AUTH_MODE=dev is refused in production");
    return devAuthenticator();
  }
  if (!privy) throw new Error("privy client required for AUTH_MODE=privy");
  return privyAuthenticator(privy);
}
