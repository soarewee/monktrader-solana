import type { Basket, Outcome, Rail, Side } from "./basket.js";

/**
 * Client for the finance backend (`apps/backend`): real quotes, paper execution, approval and live execution.
 * Shapes follow `apps/backend/docs/api.md`. Every `/v1` call needs the user's Privy access token; this service
 * never holds one of its own, it forwards the caller's. A backend started with `AUTH_MODE=dev` takes an
 * `x-dev-user` header instead, which is what `devUser` sends.
 */

export interface LegQuote {
  legId: string;
  rail: Rail;
  notionalUsd: number;
  quote?: {
    /** Excludes fees; `feeUsd` is separate. Prediction prices are probabilities in dollars. */
    expectedPrice: number;
    expectedSize: number;
    feeUsd: number;
    slippageBps: number;
    /** Epoch ms. A quote is only good until `expiresAt`. */
    quotedAt?: number;
    expiresAt?: number;
  };
  error?: string;
}

export interface BasketQuote {
  basketId?: string;
  legs: LegQuote[];
  totals: { notionalUsd: number; feeUsd: number };
  warnings?: string[];
}

export interface PaperResult {
  results: {
    legId: string;
    rail: Rail;
    status: string;
    fill?: { filledSize: number; avgPrice: number; feeUsd: number };
    error?: string;
    warning?: string;
  }[];
}

export interface PaperPnl {
  rows: {
    basketId: string;
    legId: string;
    side: Side;
    outcome?: Outcome;
    size: number;
    entryPrice: number;
    mark: number;
    feesUsd: number;
    pnlUsd: number;
  }[];
  totalPnlUsd: number;
}

/** The backend answered with an error. `code` is its stable error code, e.g. "unauthorized" or "live_disabled". */
export class BackendError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface Backend {
  health(): Promise<{ ok: boolean; db?: string }>;
  quote(token: string, basket: Basket): Promise<BasketQuote>;
  paper(token: string, basket: Basket): Promise<PaperResult>;
  paperPnl(token: string): Promise<PaperPnl>;
  /** One approval per basket; `execute` then places the live orders. The demo server answers `live_disabled`. */
  approve(token: string, basket: Basket): Promise<{ approvalId: string }>;
  execute(token: string, approvalId: string): Promise<unknown>;
}

export function createBackend(baseUrl: string, fetchFn: typeof fetch = fetch, options: { devUser?: string } = {}): Backend {
  const call = async <T>(path: string, token?: string, body?: unknown): Promise<T> => {
    const res = await fetchFn(new URL(path, baseUrl), {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(options.devUser ? { "x-dev-user": options.devUser } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const error = (json as { error?: { code?: string; message?: string; details?: unknown } } | undefined)?.error;
      throw new BackendError(res.status, error?.code ?? "http_error", error?.message ?? text.slice(0, 200), error?.details);
    }
    return json as T;
  };

  return {
    health: () => call("/health"),
    quote: (token, basket) => call("/v1/baskets/quote", token, basket),
    paper: (token, basket) => call("/v1/baskets/paper", token, basket),
    paperPnl: (token) => call("/v1/paper/pnl", token),
    approve: (token, basket) => call("/v1/baskets/approve", token, basket),
    execute: (token, approvalId) => call("/v1/baskets/execute", token, { approvalId }),
  };
}
