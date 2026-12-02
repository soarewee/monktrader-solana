# Solana Category Routers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the backend execute only on Solana, through four category routers (`perp`, `spot`, `earn`, `prediction`)
that quote every venue for a product and pin the best one.

**Architecture:** One generic `CategoryRouter` implements `RailAdapter` per category over pluggable `Venue`s. A venue
returns a `VenueQuote` with a category-specific `score` (lower is better), and the router picks with the existing
best-execution and sponsor-cap rule. The approved quote pins the venue, and execution re-quotes only that venue. The
catalog becomes per-venue rows; the agent's menu is every active product.

**Tech Stack:** TypeScript (Node 22+), Hono, zod 4, vitest, `@solana/kit` 8, `@privy-io/node`, Postgres (`postgres`),
`@ellipsis-labs/rise` (Phoenix), Jupiter/Raydium/Kamino REST.

**Spec:** `docs/superpowers/specs/2026-12-02-solana-category-routers-design.md`. Research it cites:
`docs/research/solana-venues/{perps,spot-prediction,earn,removal-inventory}.md`.

## Global Constraints

- Solana only. The only signer kind is `solana`; there is no EVM code path after Task 1.
- Rails are `perp | spot | earn | prediction` everywhere: inputs, outputs, catalog rows, stored quotes. There are no
  legacy aliases; `hyperliquid`, `jupiter-swap` and `jupiter-prediction` are rejected after Task 3.
- Best execution before sponsorship. A sponsored venue wins only if `score ≤ best.score + |best.score| ×
  MAX_SPONSOR_PREMIUM_BPS / 10_000`, and the default premium is 0.
- After approval nothing is re-picked: execution re-quotes the pinned venue only, and the drift guard (100 bps) stays.
- Quote convention: `expectedPrice` excludes fees, `feeUsd` is separate, `price·size + fee ≈ notional`.
- Shorts only on `perp`. `spot` and `earn` are long-only. `prediction` is buy yes or buy no.
- Earn legs use `assetClass: "cash"`.
- Paper is the default. Live needs `EXECUTION_MODE=live` and `ALLOW_LIVE_TRADING=true`.
- Every server-signed Solana tx passes `assertSolanaTxSafe`. Each new program id is added explicitly to
  `SOLANA_BASE_PROGRAMS`. A guard rule is never widened beyond one named instruction shape.
- No hardcoded mints or product ids. They come from venue lookups or the catalog. Program ids and the USDC quote mint
  are the exceptions.
- Live tests use the dev wallet `DFtfs1RgiwLVrwnNA7DVsAQ3AJV4Kcd54k4kv3zU6ySY` (0.1 SOL, 36 USDC) with $2–10 per test.
  The wallet must end each test with its USDC back, minus fees.
- Commits: one per task, format from `AGENTS.md` (`type(scope): subject` plus `Why:`, enforced by the hook).
  Scope is `backend` unless stated.
- Run backend commands from `apps/backend`: `npx tsc --noEmit`, `npx vitest run`. Postgres tests:
  `npm run test:pg` against Docker Postgres on `:55432`.

## Review Focus

1. **One venue down.** One venue erroring or timing out while another serves the product. Expect: the quote succeeds
   from the working venue and `alternatives` lists the error. Test in Task 2
   (`router.quote picks the healthy venue when another throws`).
2. **Venue pinned at execute.** The approved venue later prices worse than a second venue. Expect: execute still uses
   the approved venue (or fails on drift), never switches. Test in Task 2 (`executeApproved re-quotes only the pinned
   venue`).
3. **Product listed nowhere.** No executable venue lists the product, for example a perp symbol only one venue has
   with that venue down. Expect: a clear `QuoteRejected("no venue serves <rail> <productId>")`, not an empty-array
   crash. Test in Task 2.
4. **Short leg on a spot or earn rail.** Expect: basket validation rejects it before any quote. Test in Task 2
   (domain schema).
5. **Close-all with nothing open.** A user with no positions on one venue and positions on another. Expect: per-venue
   results with no throw, and closing what exists. Test in Task 2 (`closeAll isolates venue failures`) and in each
   venue task.

---

## Phase 1: remove and rebuild the base

### Task 1: Remove non-Solana venues, CCTP and EVM

Rails stay `jupiter-swap` / `jupiter-prediction` / `prediction` in this task. Only removal happens here.

**Files:**
- Delete:
  - `src/rails/hyperliquid/`
  - `src/rails/prediction/polymarket/`, `src/rails/prediction/limitless/`, `src/rails/prediction/venues/`,
    `src/rails/prediction/book.ts` (move `plainRules` and `titleKey` into `src/catalog/normalize.ts` if still used)
  - `src/funding/cctp/`, `src/funding/toPolymarket.ts`, `hyperCoreWithdraw.ts`, `rebalance.ts`, `rebalanceState.ts`,
    `transfers.ts`, `accounts.ts`
  - `src/onboarding/depositStore.ts`
  - `src/signers/localEvm.ts`
  - Scripts: `scripts/hl-*.ts`, `mainnet-smoke.ts`, `mainnet-rebalance-smoke.ts`, `surfpool-cctp-burn.ts`,
    `privy-e2e.ts`
  - Tests: every test of the deleted files, including `test/live/hyperliquid.live.test.ts`,
    `test/live/cctp.live.test.ts`, `test/pg/rebalanceState.pg.test.ts`, `test/pg/depositStore.pg.test.ts`
- Modify:
  - `src/config/env.ts`: drop `ALCHEMY_API_KEY`, `ARBITRUM_*`, `HYPEREVM_*`, `HL_*`, `POLYMARKET_*`, `LIMITLESS_*`,
    `OPINION_API_KEY`, `DEV_EVM_*`, `PRIVY_POLICY_ID_EVM`, `ALLOW_ONBOARDING_DEPOSITS`. Add
    `DEV_SOL_KEYPAIR_PATH: z.string().optional()`.
  - `src/signers/privy.ts`: remove `PrivyEvmSigner`. `userWallets` returns `{ solana?: UserWallet }`.
  - `src/privy/policies.ts`: remove the EVM policy. Drop CCTP programs from `SOLANA_BASE_PROGRAMS`.
  - `src/signers/solanaGuard.ts`: drop the CCTP branches and `hyperCoreRecipient`/`evmRecipients`.
    `SolanaGuardPolicy = { owner: string; allowedPrograms: readonly string[] }`.
  - `src/rails/RailAdapter.ts`: `Signer.kind` is `"solana"` only; remove `EvmWalletSigner`.
  - `src/cli/buildAdapters.ts`: only the Jupiter swap and Jupiter prediction adapters.
  - `src/engine/executor.ts`: `signer: "solana"` always.
  - `src/server.ts`: remove HL, Polymarket, Limitless, CCTP and Iris wiring.
  - `src/api/app.ts`: remove the routes `/v1/onboarding/deposit`, `/v1/onboarding/polymarket`,
    `/v1/polymarket/*`, `/v1/limitless/*`, `/v1/funding/polymarket`, `/v1/funding/rebalance`,
    `/v1/prediction/candidates`. Simplify `AppDeps`.
  - `src/funding/plan.ts`, `src/funding/balances.ts`
  - `src/selftest.ts`, `src/catalog/sync.ts` (drop the hyperliquid, polymarket, limitless and opinion sources),
    `src/catalog/normalize.ts` (drop `hlProducts`, the polymarket/limitless/opinion normalizers, and their types)
  - `scripts/privy-setup.ts`, `scripts/privy-update-policies.ts`: Solana policy only
  - `.env.example`
- Create: `src/onboarding/solana.ts`
- Test: `test/onboarding.test.ts` (rewrite), `test/api.test.ts`, `test/approve.test.ts`, `test/close.test.ts`,
  `test/engine.test.ts`, `test/signers.test.ts`, `test/solanaGuard.test.ts`, `test/buildAdapters.test.ts`,
  `test/catalog.*.test.ts`, `test/funding.plan.test.ts`, `test/serverConfig.test.ts`, `test/scriptsEnv.test.ts`

**Interfaces:**
- Produces:
  - `src/onboarding/solana.ts`:
    `export type SolanaStage = "needs_signer" | "needs_funding" | "ready";`
    `export const MIN_SOL = 0.01; export const MIN_USDC = 1;`
    `export function solanaStage(s: { delegated: boolean; usdc: number; sol: number }): SolanaStage`
  - `GET /v1/onboarding` returns
    `{ stage, next, address: string, usdc: number, sol: number, signerInfo: { signerId: string; policyId: string } }`.
    `next` is `signerInfo` for `needs_signer`, `{ address, minUsdc: MIN_USDC, minSol: MIN_SOL }` for
    `needs_funding`, and `null` for `ready`.
  - `AppDeps.funding.addressesFor(userId, req): Promise<{ sol: string } | null>`
  - `AppDeps.live.signersFor(userId): Promise<{ solana?: Signer } | null>`
  - `POST /v1/funding/plan` returns `{ need: { wallet: number }, have: { wallet: number }, shortUsd: number }`. Need
    is the sum of leg notionals plus fees plus 2%. Have is the wallet's USDC.

- [ ] **Step 1:** Write `test/onboarding.test.ts` with these cases:
  - `solanaStage({delegated:false, usdc:100, sol:1})` → `"needs_signer"`
  - `{delegated:true, usdc:0.5, sol:1}` → `"needs_funding"`
  - `{delegated:true, usdc:5, sol:0.005}` → `"needs_funding"`
  - `{delegated:true, usdc:5, sol:0.02}` → `"ready"`
  - API: `GET /v1/onboarding` with a delegated fake signer and fake balances returns `stage:"ready"` and
    `address` equal to the fake Solana address.
- [ ] **Step 2:** Run `npx vitest run test/onboarding.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Do the deletions and edits listed above. Fix the remaining tests by deleting cases that only
  covered removed behaviour; keep every Jupiter, paper, approve and close case.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run`. Expected: both pass. Then run
  `grep -rniE "hyperliquid|polymarket|limitless|opinion|cctp|evm" src scripts`. Expected: no hits except catalog
  comments, which you should also remove.
- [ ] **Step 5:** Commit `refactor(backend): remove Hyperliquid, Polymarket, Limitless, CCTP and EVM signing`.
  `Why:` the hackathon build executes only on Solana (user decision 2026-12-02).

### Task 2: Category router core and new domain types

**Files:**
- Modify: `src/domain/types.ts`, `src/engine/executor.ts`, `src/engine/validate.ts`,
  `src/engine/paper/ledger.ts`, `src/engine/paper/pgLedger.ts`
- Create: `src/rails/router/venue.ts`, `src/rails/router/select.ts`, `src/rails/router/router.ts`
- Delete: `src/rails/prediction/router.ts`, `select.ts`, `types.ts` (the logic moves into `router/`)
- Test: `test/router.test.ts` (new), `test/domain.test.ts` (new), `test/engine.test.ts`

**Interfaces:**
- Produces in `src/domain/types.ts`:
  - `RailSchema = z.enum(["perp","spot","earn","prediction","jupiter-swap","jupiter-prediction"])`. The two legacy
    values exist only until Task 3 removes them.
  - `VenueIdSchema = z.enum(["jupiter","raydium","phoenix","pacifica","jupiter-lend","kamino"]); type VenueId`
  - `AssetClassSchema` gains `"cash"`.
  - `BasketLeg.venue?: VenueId`, allowed on every rail, replacing the prediction-only venue.
  - Leg refinements:
    - `outcome` is required on `prediction` and only allowed there.
    - `short` is allowed only on `perp`.
    - `earn` requires `assetClass:"cash"`, and `cash` is allowed only on `earn`.
  - `Quote` gains `venue: VenueId` and `alternatives: Alternative[]`, where
    `Alternative = { venue: VenueId; score?: number; expectedPrice?: number; feeUsd?: number; error?: string }`.
  - `Position` gains `venue?: VenueId`.
  - `PaperPosition.venue?: VenueId` (ledger stores it; the column already exists).
- Produces in `src/rails/router/venue.ts`:

```ts
export interface VenueQuote extends Omit<Quote, "legId" | "rail" | "sponsored" | "alternatives" | "venue"> {
  venue: VenueId;
  /** Lower is better. perp/spot: effective USD per unit incl. fees and one-off costs (short perp: negated proceeds per unit);
   *  earn: −(net APY in bps); prediction: all-in USD per contract. */
  score: number;
}
export interface VenueExecCtx { owner: string; signer: Signer }
export interface Venue {
  readonly id: VenueId;
  readonly rail: Rail;
  readonly executable: boolean;
  lists(productId: string): Promise<boolean>;
  quote(leg: ExecutableLeg): Promise<VenueQuote>;
  buildTx(leg: ExecutableLeg, q: VenueQuote): Promise<unknown>;   // payload for submit
  submit(payload: unknown, q: VenueQuote, ctx: VenueExecCtx): Promise<Omit<Fill, "legId" | "rail" | "mode" | "at">>;
  positions(owner: string): Promise<Position[]>;
  markPrice(leg: Pick<ExecutableLeg, "productId" | "outcome">): Promise<number>;
  closeAll?(ctx: VenueExecCtx, opts?: { onlyMints?: string[] }): Promise<CloseResult[]>;
  /** prediction only: market search for the catalog/agent */
  search?(query: string, limit: number): Promise<unknown[]>;
}
```

- Produces in `src/rails/router/select.ts`:
  `export interface SponsorPolicy { sponsoredVenues: readonly VenueId[]; maxSponsorPremiumBps: number }`,
  `export function selectRoute<T extends { venue: VenueId; score: number }>(qs: readonly T[], p: SponsorPolicy): T`
  (rule in Global Constraints; ties go to the earlier venue in router order).
- Produces in `src/rails/router/router.ts`:
  `export class CategoryRouter implements RailAdapter`, constructed with
  `{ rail: Rail; venues: Venue[]; sponsoredVenues?: VenueId[]; maxSponsorPremiumBps?: number; now?: () => number; quoteTtlMs?: number }`,
  plus `venue(id: VenueId): Venue | undefined`.
  - `quote(leg)`:
    1. Candidates are `leg.venue ? [that venue] : venues.filter(executable && await lists(productId))`.
    2. Run `Promise.allSettled` over the candidates' quotes, then `selectRoute`.
    3. The returned `Quote` carries `venue`, `sponsored`, and `alternatives` (every other candidate, with its score or
       error), with `venueData: { venue, vq }`.
    4. No candidates → `QuoteRejected("no venue serves <rail> <productId>")`. All failed → throw the first reason.
  - `buildTx` → `{ signer: "solana", payload: { venue, vq, tx: await venue.buildTx(leg, vq) } }`
  - `simulateFill` → paper fill from the quote, with `ref` `paper-<rail>-<venue>-<legId>-<quotedAt>`.
  - `submit(prepared, signer)` → `venue.submit(payload.tx, vq, { owner: signer.address, signer })`.
  - `positions(owner)` fans out with `allSettled` and tags each position with its `venue`.
  - `markPrice(leg & {venue?})` uses `leg.venue`, else the first venue that lists the product.
  - `closeAll(ctx, opts)` fans out with failures isolated, as `rail:<rail>, productId:"<venue>:*", status:"unknown"`.
- Executor:
  - `executeApproved(legs, approved: Map<string, Pick<Quote,"expectedPrice"|"venue">>, opts)` re-quotes each leg as
    `{ ...leg, venue: approved.venue }`.
  - Paper `executeLeg` records `venue` on the fill result. Add `venue?: VenueId` to `LegResult`, taken from the
    quote.

- [ ] **Step 1:** Write `test/domain.test.ts` with these cases:
  - Rejects `{rail:"spot", side:"short"}`.
  - Rejects `{rail:"earn", assetClass:"crypto"}`.
  - Accepts `{rail:"perp", side:"short", productId:"SOL", assetClass:"crypto"}`.
  - Rejects `outcome` on `perp`.
  - Requires `outcome` on `prediction`.
- [ ] **Step 2:** Write `test/router.test.ts` with fake venues (in-memory `Venue` objects). Cases:
  - `picks the lowest score` (scores 101 vs 100 → the 100 venue; `alternatives` has the other with score 101)
  - `sponsor within premium wins` (premium 50 bps, sponsor score 100.4 vs best 100 → sponsor) and
    `sponsor beyond premium loses` (100.6 → best)
  - `router.quote picks the healthy venue when another throws` (alternatives contains `{venue, error}`)
  - `pinned venue is the only candidate` (`leg.venue` set → the other venue's `quote` is never called)
  - `no venue serves` (both `lists` false → `QuoteRejected` with message `no venue serves spot MINT`)
  - `closeAll isolates venue failures` (one throws, one returns `[closed]` → both reported)
  - `positions tags venue`
- [ ] **Step 3:** Add to `test/engine.test.ts`: `executeApproved re-quotes only the pinned venue`. Two venues; the
  approved quote is from A; at execute B is cheaper. Expect B's `quote` not called and the fill from A.
- [ ] **Step 4:** Run `npx vitest run test/domain.test.ts test/router.test.ts test/engine.test.ts`. Expected: FAIL.
- [ ] **Step 5:** Implement the types, `select.ts`, `router.ts`, `venue.ts` and the executor changes. The ledger
  stores and returns `venue`.
- [ ] **Step 6:** Run `npx tsc --noEmit && npx vitest run`. Expected: PASS.
- [ ] **Step 7:** Commit `feat(backend): add category router that quotes every venue and pins the best`.

### Task 3: Jupiter as spot and prediction venues; drop legacy rails

**Files:**
- Create: `src/rails/spot/jupiter.ts` (from `rails/jupiter/swap.ts`), `src/rails/prediction/jupiter.ts` (from
  `rails/jupiter/prediction.ts`)
- Delete: `src/rails/jupiter/swap.ts`, `src/rails/jupiter/prediction.ts`. Keep `client.ts`, `tokens.ts`,
  `predictionSchemas.ts`.
- Modify:
  - `src/domain/types.ts`: drop `jupiter-swap` and `jupiter-prediction` from `RailSchema`.
  - `src/cli/buildAdapters.ts`: returns `[new CategoryRouter({rail:"spot", venues:[jupiterSpot]}),
    new CategoryRouter({rail:"prediction", venues:[jupiterPrediction]}), new CategoryRouter({rail:"perp", venues:[]}),
    new CategoryRouter({rail:"earn", venues:[]})]`. Takes the sponsor env `SPONSORED_VENUES` and
    `MAX_SPONSOR_PREMIUM_BPS`, which replace the `PREDICTION_*` vars.
  - `src/api/app.ts`:
    - The close-all JupUSD sweep looks for rail `prediction` / `spot`.
    - `/v1/markets/prediction` calls the prediction router's Jupiter venue `search`.
  - `src/config/env.ts`
- Test: `test/jupiter.swap.test.ts`, `test/jupiter.prediction.test.ts`, `test/jupiter.assetclass.test.ts` (port to
  the venue API), `test/close.test.ts`, `test/api.test.ts`

**Interfaces:**
- Consumes: `Venue`, `VenueQuote`, `CategoryRouter` (Task 2).
- Produces:
  - `export class JupiterSpotVenue implements Venue` with `id:"jupiter"`, `rail:"spot"`, and the constructor
    options of today's `JupiterSwapOptions`. `lists(mint)` is true when `tokens.get(mint)` resolves.
    `score = notionalUsd / expectedSize` (USD per token, fees included).
  - `export class JupiterPredictionVenue implements Venue` with `id:"jupiter"`, `rail:"prediction"`.
    `score = (notionalUsd) / contracts`. `search(query, limit)` comes from `listOpenMarkets`.
  - Venue `closeAll` keeps today's behaviour, including `onlyMints`.

- [ ] **Step 1:** Port the existing swap and prediction tests to construct the venues behind a `CategoryRouter`.
  Assertions that read `quote.rail` now expect `"spot"` / `"prediction"` and `quote.venue === "jupiter"`. Add
  `spot score is USD per token incl. fees`: notional 20, size 0.278, fee 0.004 → score `20/0.278`.
- [ ] **Step 2:** Run them. Expected: FAIL (venue classes missing).
- [ ] **Step 3:** Move the code. Adapter methods become venue methods: `buildTx` returns the payload, and `submit`
  takes `(payload, vq, ctx)`.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run`. Expected: PASS.
  `grep -rn '"jupiter-swap"\|"jupiter-prediction"' src test` should return nothing.
- [ ] **Step 5:** Commit `refactor(backend): run Jupiter swap and prediction as venues behind spot and prediction routers`.

### Task 4: Catalog per venue, menu from all Solana products

**Files:**
- Modify:
  - `src/catalog/normalize.ts`:
    - `CatalogProduct.rail: Rail`, `venue: VenueId`, `kind: "perp" | "spot" | "earn"`.
    - `CatalogAssetClass` gains `"cash"`.
    - Add the `jupiterPredictionMarkets` normalizer.
    - Add Backpack issuer support in `jupiterProducts`.
  - `src/catalog/store.ts`:
    - `ProductSource = "jupiter" | "phoenix" | "pacifica" | "jupiter-lend" | "kamino"`.
    - Memory and Pg keys become `(rail, venue, product_id)`.
    - `listed()` returns all active kinds.
    - `EntityKind` gains `"cash"`.
    - `Listing` gains `kinds: ("perp"|"spot"|"earn")[]`.
  - `src/catalog/sync.ts`: sources `jupiter` (tokens), `backpack-stocks` (folded into the jupiter source), and
    `jupiter-prediction` (markets).
  - `src/db/db.ts`: migration 9 below.
  - `src/api/catalog.ts`: `KINDS` adds `"cash"`.
  - `src/rails/jupiter/tokens.ts`: `assertAssetClassMatchesTags` accepts equity = `stocks` + (`xstocks` | `ondo` |
    Backpack issuer).
- Test: `test/catalog.normalize.test.ts`, `test/catalog.store.test.ts`, `test/catalogStore.contract.ts`,
  `test/catalog.sync.test.ts`, `test/jupiter.assetclass.test.ts`, `test/pg/catalogStore.pg.test.ts`

**Interfaces:**
- Produces:
  - Migration 9:
    `ALTER TABLE catalog_products DROP CONSTRAINT catalog_products_pkey; ALTER TABLE catalog_products ADD PRIMARY KEY (rail, venue, product_id);`
    plus `UPDATE catalog_products SET rail='spot' WHERE rail='jupiter-swap'; DELETE FROM catalog_products WHERE rail='hyperliquid';`
    and `DELETE FROM catalog_markets WHERE venue <> 'jupiter';` (dead venues).
  - `listed()` returns one `Listing` per `(entityKey, assetClass)`, with `kinds` as the union of the active rows'
    kinds. Spot crypto rows count only when `liquidityUsd ≥ minCryptoLiquidityUsd`. Spot stock rows count only when
    `≥ minStockTokenLiquidityUsd` (same thresholds as `products`).
  - Backpack issuer: from `GET https://api.backpack.exchange/api/v1/assets`, collect the Solana mints of its stock
    tokens. A Jupiter verified token whose mint is in that set and that is tagged `stocks` is
    `{assetClass:"equity", issuer:"backpack"}`. `entityKey` is the symbol without the issuer suffix; read the suffix
    from the real symbol list when implementing, and record one example mint in the test fixture.
  - `jupiterPredictionMarkets(events)` → `CatalogMarket[]` with `venue:"jupiter"`, `executable:true`, and the
    `marketId` the prediction venue takes.

- [ ] **Step 1:** Tests:
  - `listed includes spot-only tokens` (a spot SOL row with liquidity 2M and no perp rows → listing
    `{ticker:"SOL", assetClass:"crypto", kinds:["spot"]}`)
  - `listed merges perp and spot kinds` (perp SOL on phoenix + spot SOL → `kinds:["perp","spot"]`)
  - `two venues same perp product coexist` (upsert phoenix SOL and pacifica SOL → `products(["SOL"],"token")` returns
    both)
  - `backpack stock token is equity` (fixture token tagged `stocks` with a mint in the Backpack set → equity,
    issuer backpack)
  - `assertAssetClassMatchesTags accepts backpack equity`
  - The pg contract runs the same cases.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx tsc --noEmit && npx vitest run`. Start Docker Postgres with
  `docker run -d --name mt-pg-test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=test -p 55432:5432 postgres:16`, then
  run `npm run test:pg`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(backend): build the catalog menu from every Solana product, one row per venue`.

### Task 5: Local dev live path and smoke checks (verification task)

**Files:**
- Modify: `src/signers/localSolana.ts`, `src/server.ts`
- Create: `src/signers/guarded.ts`, `scripts/smoke.ts`
- Test: `test/signers.test.ts`

**Interfaces:**
- Produces:
  - `LocalSolanaSigner.fromKeypairFile(path: string): Promise<LocalSolanaSigner>` (64-byte JSON array).
  - `export class GuardedSolanaSigner implements SolanaTxSigner` wraps any `SolanaTxSigner` and runs
    `assertSolanaTxSafe(tx, {owner: inner.address, allowedPrograms})` before delegating.
  - `server.ts`: when `AUTH_MODE=dev` and `DEV_SOL_KEYPAIR_PATH` is set, `signersFor` returns
    `{ solana: new GuardedSolanaSigner(local, allowed) }` and `addressesFor` returns its address. The existing
    production refusal of `AUTH_MODE=dev` stays.
  - `scripts/smoke.ts`:
    - Usage:
      `ALLOW_LIVE_TRADING=true npx tsx scripts/smoke.ts <rail> <productId> <usd> [--venue v] [--side short] [--close]`.
    - It posts a one-leg basket to a running local server (`AUTH_MODE=dev EXECUTION_MODE=live`) through
      `/v1/baskets/approve` → `/v1/baskets/execute`, and with `--close` then calls `/v1/positions/close`.
    - It prints the venue, fill and close results, plus the wallet's USDC before and after.

- [ ] **Step 1:** Test `GuardedSolanaSigner refuses a top-level token transfer` (reuse the transfer tx fixture
  in `test/solanaGuard.test.ts`) and `fromKeypairFile loads the address` (temp file from `generateKeyPair`).
- [ ] **Step 2:** Run. Expected: FAIL. Implement. Run `npx vitest run`. Expected: PASS.
- [ ] **Step 3:** Local Postgres for dev. Run
  `docker run -d --name mt-pg -e POSTGRES_PASSWORD=dev -e POSTGRES_DB=monk -p 55433:5432 postgres:16`. Put
  `DATABASE_URL=postgres://postgres:dev@localhost:55433/monk` in `.env`. Start the server with
  `AUTH_MODE=dev npx tsx src/server.ts`, then run
  `curl -X POST localhost:8787/v1/catalog/sync -H "authorization: Bearer $CATALOG_SYNC_TOKEN"`. Expected:
  `jupiter` and `jupiter-prediction` sources ok. `GET /v1/catalog/listed` has more than 100 listings, including SOL
  and NVDA (equity).
- [ ] **Step 4:** Paper check: `POST /v1/baskets/paper` (header `x-dev-user: t1`) with legs `spot SOL mint 0.5` +
  `prediction <a market id from /v1/catalog/predictions> 0.5` on $20. Expected: both filled, `venue:"jupiter"`.
- [ ] **Step 5:** Live check. Restart with `EXECUTION_MODE=live ALLOW_LIVE_TRADING=true`, then run
  `npx tsx scripts/smoke.ts spot <SOL mint> 2 --close`. Expected: a filled buy, then a closed sell, and USDC back
  within $0.05.
- [ ] **Step 6:** Commit `feat(backend): sign live orders with the dev key locally, behind the same guard`.

## Phase 2: spot comparison

### Task 6: Raydium spot venue and Jupiter fee-payer fix

**Files:**
- Create: `src/rails/spot/raydium.ts`
- Modify: `src/rails/spot/jupiter.ts`, `src/privy/policies.ts`, `src/cli/buildAdapters.ts`
- Test: `test/raydium.test.ts` (new), `test/jupiter.swap.test.ts`

**Interfaces:**
- Produces: `export class RaydiumSpotVenue implements Venue`, `id:"raydium"`, `rail:"spot"`. Built from the Trade API
  in `spot-prediction.md` §3:
  - quote: `GET https://transaction-v1.raydium.io/compute/swap-base-in?inputMint=USDC&outputMint=<mint>&amount=<raw>&slippageBps=50&txVersion=V0`
  - build: `POST /transaction/swap-base-in` with `wallet` = owner and `wrapSol:false`, `unwrapSol:false`
  - submit: sign, then send through Helius `sendTransaction` and confirm (copy the confirm helper pattern from
    `funding/balances.ts` or write `src/lib/solanaSend.ts`)
  - `lists(mint)`: quote succeeds with output > 0 (cache for 60 s)
  - same `score` formula as Jupiter
- Add Raydium's route program id (full id from `spot-prediction.md`) to `SOLANA_BASE_PROGRAMS`.
- Jupiter fix: at quote time, if the `/order` response has `signatureFeePayer` and it differs from the taker, mark the
  quote `buildable:false`. Live `buildTx` then throws
  `QuoteRejected("jupiter route needs gas sponsorship; fund the wallet with ≥0.01 SOL")`. Paper is unaffected.

- [ ] **Step 1:** Tests, with fixtures recorded from one real call each and saved under `test/fixtures/raydium/`:
  - `raydium quote maps outAmount to size and score`
  - `spot router prefers the cheaper of jupiter and raydium` (a fake Jupiter at score 100.2 vs Raydium at 100 → raydium)
  - `jupiter rejects a sponsored fee payer in live build`
- [ ] **Step 2:** Run → FAIL. Implement. Run `npx tsc --noEmit && npx vitest run` → PASS.
- [ ] **Step 3:** Live check: `npx tsx scripts/smoke.ts spot <SOL mint> 2 --venue raydium --close`. Expected: filled,
  closed, USDC back within $0.05. If Raydium's tx fails `assertSolanaTxSafe` (a top-level instruction we deny),
  report the instruction and stop. Do not widen the guard.
- [ ] **Step 4:** Commit `feat(backend): add Raydium as a second spot venue`.

## Phase 3: perps

### Task 7: Phoenix perp venue (read side: catalog, quote, paper)

**Files:**
- Create: `src/rails/perp/phoenix.ts`, `src/rails/perp/symbols.ts`
- Modify: `src/catalog/sync.ts`, `src/catalog/normalize.ts`, `src/cli/buildAdapters.ts`, `package.json` and
  `package-lock.json` (`npm install @ellipsis-labs/rise` in `apps/backend`, keep `legacy-peer-deps`)
- Test: `test/phoenix.test.ts`, `test/perp.symbols.test.ts`

**Interfaces:**
- Produces:
  - `symbols.ts`:
    `export function canonicalPerp(venue: VenueId, symbol: string): string`, an alias table `GOLD|XAU→GOLD`,
    `SILVER|XAG→SILVER`, `WTIOIL|CL|OIL→WTI`, otherwise uppercase without `-PERP`/`USD` suffixes, plus
    `export function venueSymbol(venue: VenueId, canonical: string): string | undefined`.
  - `export class PhoenixPerpVenue implements Venue`, `id:"phoenix"`, `rail:"perp"`:
    - `lists(canonical)` from the market list (cached 5 min).
    - `quote(leg)` walks the public orderbook for `notionalUsd` (long → asks, short → bids). Fee = taker 3.5 bps (read
      from the market config if the SDK exposes it). `expectedPrice` is the average fill price.
    - `score`:
      - long: `expectedPrice × (1 + feeRate) + oneOffUsd / size`
      - short: `−(expectedPrice × (1 − feeRate) − oneOffUsd / size)`
    - `oneOffUsd = withdrawFeeUsd (0.50) when idleCollateralUsd(owner) < notionalUsd, else 0`.
    - `idleCollateralUsd` reads the trader account. If unregistered it is 0. If the read fails, use 0 and still
      include the fee (worst case).
    - The catalog source `phoenix` yields `kind:"perp"`, `shortable:true` rows with `productId = canonicalPerp`,
      `entityKey = productId`, and `assetClass` from Phoenix's market category (crypto/equity/commodity/fx; skip
      others).
  - `/v1/baskets/quote` exposes the chosen venue's `oneOffUsd` in `venueData`, so the UI can explain it.

- [ ] **Step 1:** Tests with recorded fixtures (`test/fixtures/phoenix/markets.json`, `orderbook-SOL.json`):
  - `canonicalPerp maps XAU and GOLD to GOLD`
  - `phoenix long quote walks asks`
  - `phoenix short quote walks bids and score is negated proceeds`
  - `withdraw fee counted only without idle collateral`
  - `catalog rows for phoenix are perp and shortable`
- [ ] **Step 2:** Run → FAIL. Implement (read the SDK's market and orderbook API in
  `node_modules/@ellipsis-labs/rise` before choosing calls). Run all tests → PASS.
- [ ] **Step 3:** Local check: catalog sync shows `phoenix` products. A paper basket with `perp SOL short 0.5` and
  `perp NVDA long 0.5` on $20 fills with `venue:"phoenix"`.
- [ ] **Step 4:** Commit `feat(backend): add Phoenix perps to the catalog and paper quotes`.

### Task 8: Phoenix live (register, margin, order, positions, close)

**Files:**
- Modify: `src/rails/perp/phoenix.ts`, `src/privy/policies.ts`, possibly `src/signers/solanaGuard.ts` (see Step 4)
- Test: `test/phoenix.test.ts`, `test/solanaGuard.test.ts`

**Interfaces:**
- Produces on `PhoenixPerpVenue`:
  - `buildTx(leg, vq)` returns base64 v0 txs `{ txs: string[] }`, in order:
    1. Register if needed, using `build-register-ixs` with the user's wallet as fee payer.
    2. Deposit `margin = notional/1 + fee + 2%` USDC from the user's ATA.
    3. Isolated market order (IOC, limit = `expectedPrice × (1 ± 50 bps)`).
  - `submit` signs and sends each tx in order through Helius and confirms. A failure before the order means
    `rejected`. A failure after sending the order means `unknown`, with the order signature in `ref`.
  - `positions(owner)` maps the trader account's open positions to `Position`, with the mark from the orderbook mid.
  - `closeAll(ctx)` sends a reduce-only market order per open position. Withdraw is per the decision in Step 4.
- Program ids added to `SOLANA_BASE_PROGRAMS`: Phoenix main, Flight if used, Ember if withdraw is allowed. Read the
  exact ids from the SDK constants, and confirm each one against an on-chain tx in Step 3.

- [ ] **Step 1:** Unit tests with recorded payloads:
  - `phoenix buildTx registers only when unregistered`
  - `phoenix deposit equals margin`
  - `phoenix submit reports unknown when the order tx times out`
- [ ] **Step 2:** Implement until the unit tests pass.
- [ ] **Step 3:** Live check: `npx tsx scripts/smoke.ts perp SOL 10 --close`, then
  `npx tsx scripts/smoke.ts perp SOL 10 --side short --close`. Expected: both fill on phoenix and close, and every tx
  passes `GuardedSolanaSigner`.
- [ ] **Step 4:** Withdraw decision. Decode `buildWithdrawIxs` output. If the only denied instruction is
  `Approve(delegate = Ember PDA, source = user's PhUSD ATA, amount = withdraw amount)`, add exactly that rule to
  `solanaGuard`, with a test that passes this shape and fails if any of delegate, source or amount differ. `closeAll`
  then withdraws all idle collateral back to the wallet.
  Otherwise `closeAll` leaves collateral at Phoenix, and `/v1/live/positions` reports it as
  `{venue:"phoenix", productId:"collateral", size:usd}`. Record which one was done in the commit `Notes:`.
- [ ] **Step 5:** Run `npx tsc --noEmit && npx vitest run` → PASS. Commit
  `feat(backend): place and close Phoenix perp orders with the user's wallet`.

## Phase 4: earn

### Task 9: Jupiter Lend earn venue

**Files:**
- Create: `src/rails/earn/jupiterLend.ts`
- Modify: `src/catalog/sync.ts`, `src/catalog/normalize.ts`, `src/privy/policies.ts`, `src/cli/buildAdapters.ts`
- Test: `test/jupiterLend.test.ts`

**Interfaces:**
- Produces: `export class JupiterLendVenue implements Venue`, `id:"jupiter-lend"`, `rail:"earn"`, per `earn.md` §1
  (REST under `https://api.jup.ag/lend/v1`, Jupiter API key):
  - `productId` = underlying mint (USDC first)
  - `lists(mint)` = an earn token exists for that asset
  - `quote` returns `expectedPrice = share price in USD`, `expectedSize = shares for notional`, `feeUsd = 0`,
    `score = −netApyBps`, with `venueData.apy` included
  - `buildTx` = the deposit endpoint's base64 tx
  - `positions` = jlToken balance × share price, `entryPrice` NaN (as spot)
  - `markPrice` = share price
  - `closeAll` = withdraw all shares
  - Catalog source `jupiter-lend`: rows `kind:"earn"`, `assetClass:"cash"`, `entityKey` = asset symbol (USDC).
- Add `jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9` to `SOLANA_BASE_PROGRAMS`.

- [ ] **Step 1:** Tests with recorded fixtures:
  - `jupiter lend quote uses share price and apy score`
  - `jupiter lend deposit tx passes the guard` (decode the fixture tx and run `assertSolanaTxSafe` with the base
    programs)
  - `catalog earn row for USDC`
- [ ] **Step 2:** Run → FAIL. Implement. Run all tests → PASS.
- [ ] **Step 3:** Live check: `npx tsx scripts/smoke.ts earn <USDC mint> 5 --close`. Expected: deposit filled, then
  withdraw closed. USDC back within $0.02.
- [ ] **Step 4:** Commit `feat(backend): add Jupiter Lend as the first earn venue`.

### Task 10: Kamino earn venue

**Files:**
- Create: `src/rails/earn/kamino.ts`
- Modify: `src/config/env.ts` (`KAMINO_VAULTS`), `src/privy/policies.ts`, `src/cli/buildAdapters.ts`,
  `src/catalog/sync.ts`
- Test: `test/kamino.test.ts`

**Interfaces:**
- Produces:
  - `KAMINO_VAULTS: z.string().default("<the largest USDC kVault address from earn.md>")`, comma-separated, as the
    curated list.
  - `export class KaminoEarnVenue implements Venue`, `id:"kamino"`, `rail:"earn"`:
    - REST `https://api.kamino.finance/ktx/kvault/deposit|withdraw` (amount as a UI-decimal string)
    - `quote` picks the curated vault for the asset with the highest net APY
    - `buildTx` strips any top-level Token `CloseAccount` instruction before returning
    - `positions` include farm-staked shares
- Add both Kamino program ids from `earn.md` to `SOLANA_BASE_PROGRAMS`.

- [ ] **Step 1:** Tests:
  - `kamino withdraw strips CloseAccount` (a fixture tx with a CloseAccount → the output has none and passes the
    guard)
  - `kamino positions count farm-staked shares`
  - `earn router picks the higher net APY` (fake Jupiter Lend 3.89% vs Kamino 5% → kamino;
    `alternatives` lists jupiter-lend)
- [ ] **Step 2:** Run → FAIL. Implement. Run all tests → PASS.
- [ ] **Step 3:** Live check: `npx tsx scripts/smoke.ts earn <USDC mint> 5 --venue kamino --close`. Expected:
  deposit and full withdraw both pass the guard and USDC is back.
- [ ] **Step 4:** Commit `feat(backend): add Kamino vaults as a second earn venue`.

## Phase 5: second perp venue

### Task 11: Pacifica perp venue (only if message signing can be restricted)

**Files:**
- Create: `src/rails/perp/pacifica.ts`, `src/signers/messageGuard.ts`
- Modify: `src/rails/RailAdapter.ts` (optional `signMessage` on `SolanaTxSigner`), `src/signers/privy.ts`,
  `src/signers/localSolana.ts`, `src/signers/guarded.ts`, `src/catalog/sync.ts`, `src/cli/buildAdapters.ts`
- Test: `test/pacifica.test.ts`, `test/messageGuard.test.ts`

**Interfaces:**
- Produces:
  - `SolanaTxSigner.signMessage?(bytes: Uint8Array): Promise<Uint8Array>`. Privy uses `wallets().solana().signMessage`.
  - `assertPacificaMessageSafe(json: string)` allows only `type ∈ {create_market_order, create_order, cancel_order,
    cancel_all_orders, set_position_tpsl, approve_builder_code}`. It refuses everything else, including `withdraw`,
    `bind_agent_wallet`, `transfer_funds`, `create_api_key` and the 2fa types.
  - `PacificaPerpVenue`, `id:"pacifica"`, `rail:"perp"`:
    - REST `https://api.pacifica.fi/api/v1`
    - deposit is an on-chain tx (a single program instruction, per `perps.md`)
    - orders are signed JSON
    - `oneOffUsd` = withdraw fee $1, plus the $10 minimum-deposit shortfall when the order needs a deposit below $10
- First step decides go/no-go.

- [ ] **Step 1:** Check the Privy docs (`docs.privy.io/llms.txt`) for policy conditions on Solana `signMessage`.
  - If none exist, Pacifica relies on `assertPacificaMessageSafe` alone. Continue: the server is our code and the
    message guard runs on every signature. Record this in the commit `Notes:` as an `Open:` for the team.
  - If Privy's policy blocks `signMessage` for our quorum entirely, stop this task and report.
- [ ] **Step 2:** Tests:
  - `message guard refuses withdraw`
  - `message guard allows create_market_order`
  - `pacifica quote walks book and adds the min-deposit shortfall`
  - `perp router compares phoenix and pacifica for SOL`
- [ ] **Step 3:** Implement. Run all tests → PASS.
- [ ] **Step 4:** Live check: `npx tsx scripts/smoke.ts perp SOL 12 --venue pacifica --close` (above the $10 minimum).
  Expected: filled and closed.
- [ ] **Step 5:** Commit `feat(backend): add Pacifica as a second perp venue behind a message guard`.

## Phase 6: Privy path and policy

### Task 12: Update the Privy policy and run the Privy path end to end

**Files:**
- Modify: `scripts/privy-update-policies.ts` (Solana only)
- Possibly modify: `src/api/app.ts` (whatever the run exposes)

- [ ] **Step 1:** Run `npx tsx scripts/privy-update-policies.ts` to push `SOLANA_BASE_PROGRAMS` to
  `PRIVY_POLICY_ID_SOLANA`. Expected: it prints the program count.
- [ ] **Step 2:** Start the backend with `AUTH_MODE=privy EXECUTION_MODE=live ALLOW_LIVE_TRADING=true` and Docker
  Postgres. Start the web app (`apps/web`, `npm run dev`).
- [ ] **Step 3:** Use the `agent-browser` skill: log in at `localhost:5173` with the Privy test account
  `test-7601@privy.io`. The OTP is on the team's Privy dashboard test-accounts page; ask the user if it can't be read.
  Read the user's Solana address. Delegate the signer from the wallet screen. If the web wallet screen is still the
  Hyperliquid one, call Privy `addSigners` from the browser console instead.
- [ ] **Step 4:** Fund that address with 6 USDC and 0.01 SOL from the dev wallet (`spl-token transfer`,
  `solana transfer`). Then, with the user's access token from the browser, run `POST /v1/baskets/approve` →
  `/execute` on `{spot SOL 0.5, earn USDC 0.5}` for $5, then `POST /v1/positions/close`. Expected: both legs filled,
  then closed.
- [ ] **Step 5:** Commit any fixes as `fix(backend): …` with the run's finding in `Why:`.

## Phase 7: rename in agent and web, docs

### Task 13: Rename rails in agent and web

**Files:**
- Agent:
  - `apps/agent/src/catalog.ts`, `solana.ts` (`SOLANA_RAILS = ["perp","spot","earn","prediction"]`)
  - `basket.ts`, `compose.ts`, `config.ts`
  - `ads/decision.ts` (the `BINDING` map keys to the new rails, with `perp` unmapped)
  - tests
- Web:
  - `apps/web/src/lib/types.ts` (`Rail`)
  - `lib/agent.ts`: `VENUE_MIN_USD: Record<Rail, number> = { perp: 10, spot: 1, earn: 1, prediction: 5 }`
  - `lib/format.ts` (labels: Perp, Token, Earn, Prediction; venue names from `quote.venue`), `lib/conversation.ts`
  - `screens/Take.tsx`: the wallet gate uses the new `/v1/onboarding` stages; drop the Hyperliquid and Polymarket
    checks
  - `screens/Wallet.tsx`: replace the Hyperliquid/Polymarket/Limitless steps with the 3-stage Solana flow
    (`addSigners` for the Solana wallet only); remove `@nktkas/hyperliquid`
  - `main.tsx`: drop the EVM embedded wallet
  - `lib/auth.tsx`: expose `solAddress` instead of `evmAddress`

- [ ] **Step 1:** Rename. In the agent, the live catalog fallback (`liveCatalog`) drops its Hyperliquid reader.
- [ ] **Step 2:** Run `cd /Users/moyedeun/monktrader-solana && npx -y pnpm@9.12.0 -r typecheck && npx -y pnpm@9.12.0 -r test`.
  Expected: PASS. Run `npm run build` in `apps/web`. Expected: PASS.
- [ ] **Step 3:** Commit as two commits: `refactor(agent): use the backend's category rails` and
  `refactor(web): use category rails and the Solana-only wallet setup`.

### Task 14: Docs

**Files:**
- Modify:
  - `apps/backend/CLAUDE.md`: rewrite the rails section and gotchas for Solana. Keep the Jupiter gotchas, minus the
    two stale ones in `spot-prediction.md` §2.
  - `apps/backend/README.md`, `apps/backend/docs/api.md`, `apps/backend/docs/frontend-guide.md`,
    `apps/backend/.env.example`
  - Root `README.md`: layout table and venue list.
  - `docs/research/solana-venues/removal-inventory.md`: mark done.

- [ ] **Step 1:** Update the docs. Every route in `src/api/app.ts` must appear in `docs/api.md`, and no removed route
  may remain (check with grep).
- [ ] **Step 2:** Commit `docs(backend): document the Solana category routers and venues`.
