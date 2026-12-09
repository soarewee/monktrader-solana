/** Calls to the finance backend. Error handling follows frontend-guide.md §3 and §9: branch on `error.code`. */

export const API_URL = ((import.meta.env.VITE_API_URL as string | undefined) || "https://api-production-a89525e1.up.railway.app").replace(/\/$/, "");
export const AGENT_URL = ((import.meta.env.VITE_AGENT_URL as string | undefined) || "").replace(/\/$/, "");
export const PRIVY_APP_ID = (import.meta.env.VITE_PRIVY_APP_ID as string | undefined) || "";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export type TokenGetter = () => Promise<string | null>;

/** GET when `body` is undefined, POST otherwise. No client timeout: deposits and close-all can take minutes. */
export async function call<T = any>(base: string, path: string, token: string | null, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "network", "Couldn't reach the server. Check your connection and try again.");
  }
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!res.ok) {
    // Backend: { error: { code, message, details } }. Agent: { error: "code", message }.
    const err = parsed?.error;
    const code = typeof err === "string" ? err : err?.code ?? `http_${res.status}`;
    const message = (typeof err === "object" ? err?.message : parsed?.message) ?? `Request failed (${res.status})`;
    throw new ApiError(res.status, code, message, typeof err === "object" ? err?.details : parsed?.details);
  }
  return parsed as T;
}

export const backend = <T = any>(token: string | null, path: string, body?: unknown) => call<T>(API_URL, path, token, body);

/** What to tell the user for each backend error code (frontend-guide.md §9). */
export function explain(err: unknown): string {
  if (!(err instanceof ApiError)) return (err as Error)?.message ?? "Something went wrong.";
  switch (err.code) {
    case "unauthorized":
      return "Your session ended. Log in again.";
    case "basket_invalid":
      return Array.isArray(err.details) ? `The basket can't be sent: ${(err.details as string[]).join("; ")}` : err.message;
    case "no_wallets":
      return "No Solana wallet on this account yet. Connect your wallet, or log out and log in again to get one.";
    case "onboarding_required":
      return "Set up your wallet for real money first.";
    case "wallet_not_connected":
      return err.message;
    case "execution_failed":
      return err.message || "The orders could not be placed. Nothing you didn't sign was sent.";
    case "session_not_found":
      return "That order run has ended. Refresh to see your positions.";
    case "basket_partial":
      return "Some positions couldn't be priced, usually because they're under the venue minimum. Raise the amount or remove them.";
    case "approval_not_found":
      return "The price check expired. Review the prices again.";
    case "practice_only":
      return "Loops and pools run on practice money for now. Switch to practice money, or just hold those stocks.";
    case "live_disabled":
      return "Real-money trading is switched off on the server right now. Practice money still works.";
    case "wrong_stage":
    case "wrong_network":
      return "Your setup moved on. Refresh and continue from the current step.";
    case "rebalance_in_progress":
      return "A transfer is still running. Wait a moment and try again.";
    case "close_in_progress":
      return "Closing is already running. Wait for it to finish.";
    case "upstream_unavailable":
      return "A venue or wallet service is down for a moment. Try again shortly.";
    case "funding_refused":
      return err.message || "That amount is too small to send to the prediction market after fees (about $2.60 must arrive).";
    default:
      return err.message;
  }
}
