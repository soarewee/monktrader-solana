# Removal inventory: venues that are not on Solana

> **Status: done (2026-12-03).** Removed from `apps/backend`: the `hyperliquid` rail (adapter, markets, dex margin,
> account), Polymarket direct, Limitless and Opinion (prediction venues, book, router), CCTP funding (Solana →
> HyperCore, Solana → Polygon), `rebalance`/`rebalanceState`/`transfers`/`hyperCoreWithdraw`/`toPolymarket`,
> `funding/accounts.ts`, the onboarding deposit store, the EVM signer (`localEvm.ts`, `PrivyEvmSigner`) and EVM Privy
> policy, the `hl-*`, `mainnet-*`, `surfpool-cctp-burn` and `privy-e2e` scripts, and their tests. Routes removed:
> `/v1/onboarding/deposit`, `/v1/onboarding/polymarket`, `/v1/polymarket/*`, `/v1/limitless/*`,
> `/v1/funding/polymarket`, `/v1/funding/rebalance`, `/v1/prediction/candidates`. Onboarding is now
> `needs_signer → needs_funding → ready`; `/v1/funding/plan` compares the basket with the wallet's USDC.
> Postgres tables of removed venues stay (migrations untouched); nothing writes them. Catalog migration 9 drops their
> rows.
>
> Where the work deviated from the plan below:
> - The backend `demo/` app was deleted, not updated.
> - The prediction router (`router.ts`, `select.ts`, `types.ts`) was not kept: it became the generic
>   `CategoryRouter` (`src/rails/router/`), one per rail: `perp`, `spot`, `earn`, `prediction`. The old rail names
>   (`hyperliquid`, `jupiter-swap`, `jupiter-prediction`, `prediction` as a router over EVM venues) are gone.
> - `rails/hyperliquid/adapter.ts` was deleted with the rest instead of being kept as a perp reference; Phoenix and
>   Pacifica were written against the `Venue` interface.
> - Agent: Decision Records stay off for Solana perps (no AdFi binding yet); `ads/hyperliquid.ts` is deleted.

Baseline before any change (2026-12-02, commit d89b209): `pnpm -r typecheck` passes, agent 92 and backend 393 unit
tests pass. Live (`test/live`) and Postgres (`test/pg`) suites were not run.

What goes: the `hyperliquid` rail, the `prediction` router (Polymarket direct, Limitless, Opinion), CCTP funding
(Solana → HyperCore, Solana → Polygon), Hyperliquid onboarding, the EVM wallet and EVM server signer.
What stays: `jupiter-swap`, `jupiter-prediction`, Privy (Solana embedded wallet + delegated server signer), paper
engine, quote/approve/execute, catalog store and sync, close-all.

## Keep as templates, not just delete

| Code | Why it's worth keeping in shape |
| --- | --- |
| `backend/src/rails/prediction/router.ts`, `select.ts`, `types.ts` | Already "one product, several venues, quote all, pick best, sponsor only within a premium cap". This is the multi-venue comparison we want for perps, spot and earn. Generalize instead of deleting |
| `backend/src/rails/hyperliquid/adapter.ts` | Perp adapter shape: deterministic client order id for reconciliation, reduce-only close, min-lot rounding, positions with mark price |
| `backend/src/funding/plan.ts` | Per-rail balance planning; becomes "USDC in wallet vs. collateral at each perp venue" |

## Must change together with the removal (or things break)

1. **Agent menu goes empty.** `catalog/store.ts` `listed()` = distinct `entity_key` where `kind = 'perp'`
   (memory store line ~135, Pg line ~237). Today almost every perp row is Hyperliquid. Rebuild the menu from Solana
   spot (xStocks/Ondo/tokens) plus the new Solana perp venues.
2. **Web wallet gate.** `web/src/screens/Take.tsx:171` requires the Hyperliquid onboarding stage `ready`;
   `GET /v1/onboarding` (`backend/src/api/app.ts` ~205–265) needs an EVM address and calls Hyperliquid. Replace with a
   Solana-only stage machine: delegate Solana signer → fund USDC + SOL → ready (plus per-venue setup when a perp venue
   needs an account/deposit).
3. **Rail enum in three places.** `backend/src/domain/types.ts` `RailSchema`, `web/src/lib/types.ts` `Rail` (+ the
   `Record<Rail, …>` in `web/src/lib/agent.ts`, labels in `format.ts`, `conversation.ts`), agent `catalog.ts` /
   `solana.ts` `SOLANA_RAILS`. Shorts are only allowed on `hyperliquid` in `BasketLegSchema` — that check must name
   the new perp rails.
4. **AdFi Decision Records (agent `ads/`).** `universeManifest` lists Hyperliquid + Jupiter bindings; `ads/hyperliquid.ts`
   is the HL attestation binding (cloid tag). Records are EVM-signed (viem). Per `AGENTS.md` the format lives in the
   Agentic-AdFi repo: new venue bindings must be added there first, then copied. Decide whether the hackathon build
   keeps Decision Records at all.
5. **Server wiring.** `backend/src/server.ts` builds Polymarket/Limitless/CCTP/HL deps; `signersFor` builds an EVM
   signer; `addressesFor` returns `null` unless both EVM and Solana exist.

## Files

### Backend: delete
- `src/rails/hyperliquid/*` (keep a copy of `adapter.ts` as the perp reference until the first Solana perp lands)
- `src/rails/prediction/polymarket/*`, `limitless/*`, `venues/*`, `book.ts` (router/select/types: generalize, see above)
- `src/funding/cctp/*`, `toPolymarket.ts`, `hyperCoreWithdraw.ts`, `rebalance.ts`, `rebalanceState.ts`, `transfers.ts`
  (check `transfers.ts`/`solanaAta.ts` for Solana-only helpers worth keeping)
- `src/signers/localEvm.ts`, `PrivyEvmSigner` in `src/signers/privy.ts`, EVM policy in `src/privy/policies.ts`
- Scripts: `hl-*.ts`, `mainnet-smoke.ts`, `mainnet-rebalance-smoke.ts`, `surfpool-cctp-burn.ts`, `privy-e2e.ts` (EVM parts)
- Tests: `hyperliquid.*`, `dexMargin`, `prediction.router/venues`, `polymarket.live`, `limitless.live`, `cctp`,
  `funding.polymarket`, `rebalance`, `withdraw`, `transfers`, `live/hyperliquid.live`, `live/cctp.live`,
  `pg/rebalanceState.pg`, `env.dexes`
- DB: Polymarket/Limitless account tables and rebalance state (leave migrations in place; stop using them)

### Backend: edit
- `src/domain/types.ts` (rails, venue enum, short rule), `src/config/env.ts` (HL_*, POLYMARKET_*, LIMITLESS_*, OPINION_*,
  DEV_EVM_*), `src/cli/buildAdapters.ts`, `src/server.ts`, `src/api/app.ts` (onboarding, polymarket/limitless/funding
  routes, approve gating), `src/catalog/sync.ts` + `normalize.ts` (drop HL/Polymarket/Limitless/Opinion sources),
  `src/catalog/store.ts` (`listed()`), `src/signers/solanaGuard.ts` (drop HyperCore/EVM recipient checks),
  `src/funding/plan.ts`, `accounts.ts`, `balances.ts`, `src/engine/executor.ts` (`signer: hyperliquid ? evm : solana`),
  `src/selftest.ts`; tests `api`, `approve`, `close`, `engine`, `onboarding`, `paper`, `signers`, `buildAdapters`,
  `catalog.*`, `funding.*`, `serverConfig`, `scriptsEnv`
- `demo/` (backend's own demo screen): presets and onboarding are HL-based; delete or update last
- `CLAUDE.md`, `README.md`, `docs/api.md`, `docs/frontend-guide.md`

### Agent
- `src/catalog.ts` (live fallback reads HL perps; prediction search via backend router), `src/solana.ts`,
  `src/config.ts`, `src/basket.ts`/`compose.ts` (Limitless/HL minimums), `src/ads/decision.ts`, `src/ads/hyperliquid.ts`,
  tests `decision`, `catalog`, `menu`, `solana`, `fixture`

### Web
- `src/screens/Wallet.tsx` (HL steps, `@nktkas/hyperliquid`, Polymarket/Limitless signatures, EVM delegation),
  `Take.tsx` (wallet gate, prediction readiness), `src/lib/types.ts`, `agent.ts`, `format.ts`, `conversation.ts`,
  `auth.tsx` (`evmAddress` → Solana address), `main.tsx` (drop EVM embedded wallet), `Home.tsx` venue list and copy,
  `Explore.tsx`; drop `@nktkas/hyperliquid` and maybe `viem` from `package.json`
