import postgres from "postgres";

export type Db = postgres.Sql;

/** Small pool; numeric columns come back as JS numbers (amounts here are ≤ 1e6 USD with ≤ 8 dp). */
/** `idleTimeout: 0` keeps idle connections open (the catalog's lock connection sits idle for the whole sync). */
export function connectDb(url: string, opts: { max?: number; idleTimeout?: number } = {}): Db {
  return postgres(url, {
    max: opts.max ?? 5,
    idle_timeout: opts.idleTimeout ?? 30,
    onnotice: () => {},
    types: { numeric: { to: 1700, from: [1700], serialize: (x: number) => String(x), parse: (x: string) => Number(x) } },
  });
}

const MIGRATIONS: { id: number; sql: string }[] = [
  {
    id: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS paper_positions (
        id BIGSERIAL PRIMARY KEY,
        user_id TEXT NOT NULL,
        basket_id TEXT NOT NULL,
        leg_id TEXT NOT NULL,
        rail TEXT NOT NULL,
        product_id TEXT NOT NULL,
        outcome TEXT,
        side TEXT NOT NULL,
        size NUMERIC NOT NULL,
        entry_price NUMERIC NOT NULL,
        fees_usd NUMERIC NOT NULL,
        opened_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS paper_positions_user ON paper_positions (user_id, id);
      CREATE TABLE IF NOT EXISTS approvals (
        id UUID PRIMARY KEY,
        user_id TEXT NOT NULL,
        payload JSONB NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS approvals_expires ON approvals (expires_at);
      CREATE TABLE IF NOT EXISTS rebalance_locks (
        user_id TEXT PRIMARY KEY,
        locked_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS rebalance_inflight (
        user_id TEXT PRIMARY KEY,
        signature TEXT NOT NULL,
        min_credit NUMERIC NOT NULL,
        until_ms BIGINT NOT NULL
      );`,
  },
  { id: 2, sql: `ALTER TABLE rebalance_locks ADD COLUMN IF NOT EXISTS holder TEXT;` },
  {
    id: 3,
    sql: `CREATE TABLE IF NOT EXISTS onboarding_deposits (
      user_id TEXT PRIMARY KEY,
      signature TEXT,
      claimed_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );`,
  },
  { id: 4, sql: `ALTER TABLE paper_positions ADD COLUMN IF NOT EXISTS venue TEXT;` },
  {
    id: 5,
    sql: `CREATE TABLE IF NOT EXISTS polymarket_accounts (
      user_id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      deposit_wallet TEXT NOT NULL,
      session_address TEXT NOT NULL,
      session_key_enc TEXT NOT NULL,
      valid_until BIGINT,
      stage TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );`,
  },
  { id: 6, sql: `CREATE TABLE IF NOT EXISTS limitless_accounts (user_id TEXT PRIMARY KEY, eoa TEXT NOT NULL, profile_id BIGINT NOT NULL);` },
  { id: 7, sql: `ALTER TABLE polymarket_accounts ADD COLUMN IF NOT EXISTS pending_valid_until BIGINT;` },
  {
    id: 8,
    sql: `
      CREATE TABLE IF NOT EXISTS catalog_products (
        rail TEXT NOT NULL,
        product_id TEXT NOT NULL,
        source TEXT NOT NULL,
        venue TEXT NOT NULL,
        symbol TEXT NOT NULL,
        name TEXT NOT NULL,
        asset_class TEXT NOT NULL,
        kind TEXT NOT NULL,
        shortable BOOLEAN NOT NULL,
        collateral TEXT,
        issuer TEXT,
        entity_key TEXT NOT NULL,
        liquidity_usd NUMERIC NOT NULL,
        volume24h_usd NUMERIC NOT NULL,
        status TEXT NOT NULL,
        first_seen_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ NOT NULL,
        closed_at TIMESTAMPTZ,
        PRIMARY KEY (rail, product_id)
      );
      CREATE INDEX IF NOT EXISTS catalog_products_entity ON catalog_products (entity_key) WHERE status = 'active';
      CREATE TABLE IF NOT EXISTS catalog_markets (
        venue TEXT NOT NULL,
        market_id TEXT NOT NULL,
        source TEXT NOT NULL,
        event_title TEXT NOT NULL,
        title TEXT NOT NULL,
        rules TEXT NOT NULL,
        url TEXT NOT NULL,
        closes_at TIMESTAMPTZ,
        tags TEXT[] NOT NULL,
        match_keys TEXT[] NOT NULL,
        volume_usd NUMERIC NOT NULL,
        liquidity_usd NUMERIC NOT NULL,
        executable BOOLEAN NOT NULL,
        status TEXT NOT NULL,
        first_seen_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ NOT NULL,
        closed_at TIMESTAMPTZ,
        PRIMARY KEY (venue, market_id)
      );
      CREATE INDEX IF NOT EXISTS catalog_markets_active ON catalog_markets (volume_usd DESC) WHERE status = 'active';`,
  },
  {
    // Category rails: one row per (rail, venue, product) so the same perp can sit on several venues. Rows of venues
    // this build no longer trades are dropped; Jupiter spot rows move to the spot rail.
    id: 9,
    sql: `
      DELETE FROM catalog_products WHERE rail NOT IN ('jupiter-swap', 'perp', 'spot', 'earn');
      UPDATE catalog_products SET rail = 'spot' WHERE rail = 'jupiter-swap';
      ALTER TABLE catalog_products DROP CONSTRAINT IF EXISTS catalog_products_pkey;
      ALTER TABLE catalog_products ADD PRIMARY KEY (rail, venue, product_id);
      DELETE FROM catalog_markets WHERE venue <> 'jupiter';`,
  },
  {
    id: 10,
    sql: `CREATE TABLE IF NOT EXISTS terms_acceptances (
      user_id TEXT NOT NULL,
      version TEXT NOT NULL,
      accepted_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, version)
    );`,
  },
  // A stopped practice take: its rows stay, closed at a price, and no longer count as open.
  {
    id: 11,
    sql: `ALTER TABLE paper_positions
      ADD COLUMN IF NOT EXISTS closed_at BIGINT,
      ADD COLUMN IF NOT EXISTS exit_price NUMERIC,
      ADD COLUMN IF NOT EXISTS realized_pnl_usd NUMERIC;`,
  },
  // A user's takes (chat, proposal, draft or active), so they follow the account and not the browser.
  {
    id: 12,
    sql: `CREATE TABLE IF NOT EXISTS user_takes (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      updated_at BIGINT NOT NULL,
      deleted BOOLEAN NOT NULL DEFAULT FALSE,
      data JSONB,
      PRIMARY KEY (user_id, id)
    );`,
  },
  // lp and loop practice positions: the loop's leverage and the yearly rate the position earns or pays.
  {
    id: 13,
    sql: `ALTER TABLE paper_positions
      ADD COLUMN IF NOT EXISTS leverage NUMERIC,
      ADD COLUMN IF NOT EXISTS carry_apy NUMERIC;`,
  },
];

/** Idempotent; safe on every boot and across concurrently starting instances (advisory lock). */
export async function migrate(db: Db): Promise<void> {
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(727274)`;
    await tx`CREATE TABLE IF NOT EXISTS schema_migrations (id INT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    const done = new Set((await tx`SELECT id FROM schema_migrations`).map((r) => r.id as number));
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await tx.unsafe(m.sql);
      await tx`INSERT INTO schema_migrations (id) VALUES (${m.id})`;
    }
  });
}
