import { timingSafeEqual } from "node:crypto";
import type { Hono } from "hono";
import type { CatalogStore, EntityKind } from "../catalog/store.js";
import type { SyncOutcome, SyncReport } from "../catalog/sync.js";
import { ApiError } from "./errors.js";

export interface CatalogDeps {
  store: CatalogStore;
  syncer?: { running: boolean; last?: SyncReport; run(): Promise<SyncOutcome> };
  /** Bearer token for `POST /v1/catalog/sync`; without it the route doesn't exist. */
  syncToken?: string;
}

const KINDS: EntityKind[] = ["company", "token", "commodity", "macro", "cash"];
const list = (v: string | undefined): string[] => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const int = (v: string | undefined, dflt: number, min: number, max: number): number => {
  const n = Number(v ?? dflt);
  return Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), min), max) : dflt;
};
const sameToken = (given: string, want: string): boolean => {
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * Public, read-only catalog of what Monktrader can trade (no user data). Registered before the auth middleware.
 * Prices are not here: quotes always come live from the venues at quote time.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function registerCatalogRoutes(app: Hono<any>, deps: CatalogDeps, now: () => number): void {
  const { store } = deps;
  /** Operator-only routes (sync, snapshot export) need the sync token; without one configured they are closed. */
  const operator = (header: string | undefined): void => {
    const auth = header ?? "";
    if (!deps.syncToken || !auth.startsWith("Bearer ") || !sameToken(auth.slice(7), deps.syncToken)) throw new ApiError(401, "unauthorized", "bad or missing catalog token");
  };

  app.get("/v1/catalog/listed", async (c) => c.json({ listings: await store.listed() }));

  app.get("/v1/catalog/products", async (c) => {
    const tickers = list(c.req.query("tickers"));
    const kind = c.req.query("kind") as EntityKind;
    if (!tickers.length) throw new ApiError(400, "bad_request", "tickers is required (comma-separated)");
    if (tickers.length > 20) throw new ApiError(400, "bad_request", "at most 20 tickers");
    if (!KINDS.includes(kind)) throw new ApiError(400, "bad_request", `kind must be one of ${KINDS.join(", ")}`);
    return c.json({ products: await store.products(tickers, kind) });
  });

  app.get("/v1/catalog/predictions", async (c) => {
    const q = c.req.query("q") ?? "";
    // Every word is an ILIKE over the whole table: keep public searches short.
    if (q.length > 200 || q.split(/\s+/).filter(Boolean).length > 8) throw new ApiError(400, "bad_request", "q is at most 200 characters and 8 words");
    const markets = await store.predictions(q, {
      now: now(),
      tags: list(c.req.query("tags")),
      venues: list(c.req.query("venues")),
      executableOnly: c.req.query("executableOnly") === "true",
      minVolumeUsd: int(c.req.query("minVolumeUsd"), 10_000, 0, 1e12),
      limit: int(c.req.query("limit"), 20, 1, 100),
    });
    return c.json({ markets });
  });

  // Full export for building fine-tuning sets: paged (≤ 2,000 markets per page), rules only on request, operator only.
  app.get("/v1/catalog/snapshot", async (c) => {
    operator(c.req.header("authorization"));
    const raw = c.req.query("at");
    const at = raw ? new Date(raw) : new Date(now());
    if (Number.isNaN(at.getTime())) throw new ApiError(400, "bad_request", "at must be an ISO date");
    const after = c.req.query("after");
    return c.json(
      await store.snapshot(at, {
        minVolumeUsd: int(c.req.query("minVolumeUsd"), 10_000, 0, 1e12),
        limit: int(c.req.query("limit"), 2_000, 1, 2_000),
        includeRules: c.req.query("includeRules") === "true",
        ...(after ? { after } : {}),
      }),
    );
  });

  app.get("/v1/catalog/status", async (c) =>
    c.json({ counts: await store.counts(), running: deps.syncer?.running ?? false, ...(deps.syncer?.last ? { last: deps.syncer.last } : {}) }),
  );

  if (deps.syncToken && deps.syncer) {
    const { syncer } = deps;
    app.post("/v1/catalog/sync", async (c) => {
      operator(c.req.header("authorization"));
      if (syncer.running) throw new ApiError(409, "already_running", "a catalog sync is already running");
      // A full sync takes minutes; answer now and let it finish in the background (see /v1/catalog/status).
      syncer.run().catch((e) => console.error("[catalog] sync failed", e));
      return c.json({ status: "started" }, 202);
    });
  }
}
