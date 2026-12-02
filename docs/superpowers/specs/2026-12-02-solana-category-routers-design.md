# Solana category routers (backend)

Date: 2026-12-02. Scope: `apps/backend` only. Research: `docs/research/solana-venues/` (`perps.md`,
`spot-prediction.md`, `earn.md`, `removal-inventory.md`).

## Why

This fork is Monktrader's entry for the Busan Blockchain Hackathon, so every order must execute on Solana. The user
also wants several venues behind each product, so the backend can compare them and send each order to the best one.
Hyperliquid, direct Polymarket, Limitless, Opinion, CCTP funding and the EVM signer go away.

## How it should work

The agent picks **products** from one catalog of everything we can trade, for example "SOL spot", "SOL perp short",
"NVDA perp", "USDC earn", or a prediction market. It never picks a venue. For each leg, the backend's router for that
category quotes every venue that serves the product, picks the best one for the user, and pins it in the quote. The
user approves that quote, and execution goes to the pinned venue. Nothing is re-picked after approval.

```
agent ──leg {rail: perp, productId: "SOL", side: short}──▶ PerpRouter
                                                             ├─ Phoenix.quote  ─┐
                                                             └─ Pacifica.quote ─┴─▶ select (best all-in cost,
                                                                                    sponsor only within cap)
                                                             ◀── Quote {venue: phoenix, alternatives: [...]}
approve (quote stored) ──▶ execute ──▶ Phoenix.submit (Privy server signer, Solana)
```

## Goals

1. Four category rails, each a router over pluggable venues: `perp`, `spot`, `earn`, `prediction`.
2. Venues:
   - `perp`: Phoenix, then Pacifica.
   - `spot`: Jupiter, Raydium.
   - `earn`: Jupiter Lend, then Kamino.
   - `prediction`: Jupiter only, for now.
3. A catalog menu built from Solana sources: spot tokens (including issuer stock tokens), perp markets, earn assets
   and prediction markets.
4. Onboarding with only Solana steps: delegate the Solana signer, fund USDC and SOL, then ready. Per-venue setup (for
   example Phoenix account registration) happens inside the flow without extra user steps where the venue allows it.
5. Everything is verified locally first: unit tests, paper runs against mainnet data, then small live runs with the
   dev wallet. Railway comes after.

## Non-goals

- Agent and web features. Only their rail names and labels are renamed (phase 7) so they keep compiling and showing
  the right venue; no new UI or agent behaviour.
- Revenue setup: referral accounts, builder codes, partner programs. Leave hooks (fee bps in env), don't register.
- Fixing Jupiter Prediction's known issues (the 2% fee, instant Forecast fills, the Korea buy block). It moves into
  the router unchanged.
- AdFi Decision Records. They stay off. The optional `decisionTag` field stays in the leg schema.
- The backend's `demo/` screen. Delete it or leave it broken; it isn't used.

## Anti-goals (failure even if it works)

- The router picks a venue that costs the user more than another executable venue for the same product, except for a
  sponsor within `MAX_SPONSOR_PREMIUM_BPS` (default 0). This is AGENTS.md's best-execution rule.
- The server key gains any ability to move user funds out: transfers, approvals to third parties, withdrawals to
  addresses that aren't the user's. Privy policy and `solanaGuard` stay the last line of defence. New programs are
  allowlisted one by one.
- A partially executed basket because one venue wasn't set up. Readiness is checked at approve time, as today.
- Live trading on by default. Paper stays the default.

## Constraints

- Solana only. The signer is the user's Privy embedded Solana wallet, delegated to our key quorum (already created in
  the new Privy app: `PRIVY_SIGNER_ID`, `PRIVY_POLICY_ID_SOLANA`). Privy setup is done.
- Rules in `apps/backend/CLAUDE.md` stay:
  - The LLM has no signing power.
  - Each venue sits behind an adapter.
  - Paper and live share one code path.
  - No hardcoded mints or product ids; they come from lookups or the catalog. Program ids for the allowlist are the
    exception.
  - Beta APIs are wrapped.
- The dev wallet `DFtfs1RgiwLVrwnNA7DVsAQ3AJV4Kcd54k4kv3zU6ySY` holds 0.1 SOL and 36 USDC. Live tests must fit that.
- Testing from a Korean IP: Jupiter Prediction buys are blocked, so prediction is tested in paper only locally.
- Local Postgres runs in Docker; catalog sync needs it.
- The git hook enforces the commit format in `AGENTS.md` and `CONTRIBUTING.md`: one commit per intent, with
  `Why:`/`Notes:`.

## Approaches considered

| | Approach | Trade-off | |
| --- | --- | --- | --- |
| A | One router per category; the router quotes all venues and picks | One place for the best-execution rule; adding a venue is one file. More backend work now | **Picked** |
| B | Per category, but the agent picks the venue (as the prediction router does today) | Less backend work. Comparison moves into the LLM step: slower, can be wrong, every venue touches the agent | Rejected |
| C | One rail per venue, compare in the execution engine | Smallest diff. A second comparison path, and product ids differ per venue | Rejected |

The user picked A ("the agent will choose each product… then we compare multiple venues that serve the same SOL spot,
SOL perp… and choose").

## Design decisions

### Rails and legs

- `RailSchema` becomes `perp | spot | earn | prediction`, everywhere: input, output, catalog rows, stored quotes. No
  legacy aliases and no output mapping (decided 2026-12-02: "you can definitely rename everything"). Old names
  (`hyperliquid`, `jupiter-swap`, `jupiter-prediction`) are rejected with a clear error. Until phase 7 the current agent
  and web won't work against this backend; the backend is tested with hand-built API baskets.
- The leg schema gains an optional `venue` on every rail, generalized from today's prediction-only field. Set, it pins
  the venue and the router only checks it is executable. Unset, the router picks.
- `productId` is the category's product key:
  - `perp`: the canonical underlying (`entityKey`), for example `SOL`, `NVDA`, `GOLD`. Venue symbols are mapped to it
    (Pacifica `XAU`, Phoenix `GOLD`, `WTIOIL`/`CL` and so on) by an alias table in the catalog normalizer.
  - `spot`: the token **mint**. Venues compared are the DEX routes for that same mint (Jupiter, Raydium).
  - `earn`: the underlying stablecoin mint (USDC first). Venues are Jupiter Lend's market and the curated Kamino
    vaults for that asset.
  - `prediction`: the venue market id, as today.
- Shorts are allowed only on `perp`. `spot` and `earn` are long-only. `prediction` keeps buy-yes/buy-no.
- A new `assetClass` value, `cash`, for earn legs.

### Router core

- Generalize `rails/prediction/router.ts` and `select.ts` into one `CategoryRouter<V extends Venue>` that implements
  `RailAdapter`, plus a small per-category piece. The category piece compares costs and maps a venue quote to the
  common `Quote`.
- `Venue` interface:
  - `id`, `category`, `executable`
  - `lists(productId)`: does this venue serve the product
  - `quote(leg)`: a venue quote with an all-in cost
  - `buildTx`
  - `submit(prepared, ctx)`
  - `positions(owner)`
  - `markPrice(productId)`
  - `closeAll(ctx)`
- `quote(leg)` asks every executable venue that lists the product, in parallel. One failing venue doesn't hide the
  others; all failing is an error. It picks with the generalized `selectRoute`: lowest all-in cost, sponsored venues
  only within the premium cap. The comparable cost per category:
  - **perp:** the trade (effective price incl. fees and slippage for the side) **plus the one-off collateral costs
    this order adds at that venue**: deposit cost and minimum (Pacifica: $10 minimum deposit) and the withdraw fee
    (Phoenix $0.50, Pacifica $1), each counted only when the user has no idle collateral there to cover the order.
    Funding is not counted; the quote shows each venue's current funding rate. Decided 2026-12-02. If reading
    per-venue collateral adds noticeable latency or complexity, fall back to trade cost only and say so in the
    quote's `alternatives` (also accepted by the user).
  - **spot:** tokens out per USD after fees.
  - **earn:** net APY after fees; ties go to more withdrawable liquidity.
  - **prediction:** cost per contract (as today).
- `Quote` gains `venue` and `alternatives: {venue, costBps | apy, error?}[]`. The web can then show "Phoenix (best of
  2)", and a Decision Record can be built later from the same data.
- Quotes are stored at approve time as today. Execute passes the pinned venue's payload to that venue. The drift guard
  stays.
- `positions` and `closeAll` fan out to every venue in the router. A failure in one venue is isolated, as today.

### Venues

| Category | Venue | Signing | Notes |
| --- | --- | --- | --- |
| spot | Jupiter | Solana tx (existing Swap V2 `/order`) | Moves from `JupiterSwapAdapter` into a venue. Fix the low-SOL gasless fee-payer case: check `signatureFeePayer === taker` at quote time, else reject the route or switch to `/build` (builder's call). Live stays Metis only |
| spot | Raydium | Solana tx (Trade API, no key) | Allowlist its route program (`routeUGWg…`, full id from `spot-prediction.md`). Executable |
| prediction | Jupiter | Solana tx, Jupiter co-signed (existing) | `JupiterPredictionAdapter` becomes a venue, behaviour unchanged |
| perp | Phoenix | Solana tx (`@ellipsis-labs/rise`) | Account registration via the no-referral builder path, then a USDC deposit and an isolated market order. 1x leverage by default. The withdraw path contains an SPL `Approve` that `solanaGuard` denies: allow exactly that instruction only when its delegate is a Phoenix PDA for the user's own account, or skip withdraw in closeAll (positions are closed, collateral stays at Phoenix and is shown as a balance). Builder decides after reading the tx |
| perp | Pacifica | Off-chain Ed25519 messages | Needs a `signMessage` path through Privy and a guard on message type (orders only, no withdrawals). Last phase; drop it if Privy policies can't restrict message signing |
| earn | Jupiter Lend | Solana tx, one program | Allowlist `jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9`. Size = jlToken shares, price = share value |
| earn | Kamino | Solana tx (REST `ktx/kvault`) | Allowlist its two programs (full ids in `earn.md`). Strip the top-level `CloseAccount` from full withdraws. Curated vault list in config. Positions include farm-staked shares |

New program ids are added to `SOLANA_BASE_PROGRAMS` (or `PRIVY_EXTRA_SOLANA_PROGRAMS`), and the live Privy policy is
updated with `scripts/privy-update-policies.ts`.

### Collateral for perps

Perp venues hold collateral in their own accounts. Default: before a perp order, the venue adapter adds a deposit of
exactly the margin the order needs (1x = notional + fees + small buffer) to the same transaction where the venue
allows it, otherwise as a preceding transaction in the same submit. The deposit goes from the user's own USDC account
into the venue program, so it is a program CPI, not a top-level transfer. `closeAll` closes positions; returning
collateral to the wallet is the withdraw question above. The funding plan (`/v1/funding/plan`) becomes "USDC in
wallet vs. collateral per perp venue".

### Catalog

- Product sources:
  - Jupiter verified tokens (existing).
  - Stock tokens: extend the issuer check to Backpack-issued stock tokens, using Backpack's public `/api/v1/assets`
    mint list.
  - Phoenix markets and Pacifica markets as `kind: perp`, with the alias table above.
  - Jupiter Lend and curated Kamino vaults as a new `kind: earn`.
- Market sources: Jupiter prediction only. Remove the Polymarket, Limitless and Opinion syncs.
- `listed()` (the agent's menu) returns every active `entityKey` across perp and spot, plus earn assets. It no longer
  returns only perp rows. `catalog_products` gets the new rails and kinds. There is no schema break: `rail`, `kind`
  and `venue` are text columns.

### Removal

Follow `docs/research/solana-venues/removal-inventory.md`:
- Delete the Hyperliquid rail, the Polymarket/Limitless/Opinion venues and onboarding, CCTP and rebalance, the EVM
  signer and EVM policy, the HL scripts and their tests.
- Drop `ALCHEMY_API_KEY` and the other EVM/HL env vars from `config/env.ts`.
- Keep the router, select, executor, quote store, paper ledger, catalog store and sync.
- Keep Postgres tables; stop writing the dead ones.

### Onboarding API

`GET /v1/onboarding` returns stages `needs_signer → needs_funding → ready`, from Privy delegation and Solana USDC/SOL
balances. A per-venue `setup` list (for example Phoenix registered: yes/no) is done by the server at approve time when
possible. The Hyperliquid stages, `/v1/onboarding/deposit`, the Polymarket/Limitless onboarding routes,
`/v1/funding/polymarket` and `/v1/funding/rebalance` go away.

## Order of work

Each phase ends with typecheck and tests green and a commit.

1. **Remove + menu.**
   - Remove non-Solana code.
   - Add the legacy aliases.
   - Simplify onboarding.
   - Rebuild `listed()` from Solana sources.
   - Check: local server with Postgres, catalog sync, the menu lists Solana products, a paper basket of
     `jupiter-swap` + `jupiter-prediction` legs still works.
2. **Router core + spot + prediction.**
   - Generalize the router.
   - Jupiter and Raydium as spot venues, Jupiter as the prediction venue.
   - Check: paper quotes show both spot venues and pick the better one; live: $2 SOL→USDC round trip with the dev
     key.
3. **Perp: Phoenix.** Paper quotes and fills, then a live $10 SOL perp long and short round trip with the dev key.
4. **Earn: Jupiter Lend, then Kamino.** Paper, then a live $5 deposit and withdraw each.
5. **Perp: Pacifica.** Only if Privy message signing can be restricted; paper first.
6. **Privy path once end to end.**
   - Log in with a Privy test account, delegate the signer, fund it with a few USDC from the dev wallet.
   - Run approve → execute on a small mixed basket through the local server.

7. **Rename in agent and web.** Rail names, `Rail` types, `VENUE_MIN_USD`, labels in `format.ts`/`conversation.ts`,
   `SOLANA_RAILS`/`MONK_RAILS` default, the agent's catalog client. Typecheck and existing tests green. No feature work.

## Left to the builder

- File layout under `rails/`: one folder per category with venues inside is the suggestion.
- Exact cost formulas and rounding, keeping the existing quote rule: `expectedPrice` excludes fees and `feeUsd` is
  separate.
- Whether Jupiter spot live uses `/order` with the fee-payer check or switches to `/build`.
- Phoenix registration fee payer: use the user's Privy wallet (fits `solanaGuard`). If Phoenix requires a separate
  platform key, stop and ask the user before adding a server hot wallet.
- How Phoenix's withdraw Approve is handled (narrow allow rule vs. no withdraw in closeAll), after reading the real tx.
- The alias table contents, test fixture strategy (record real responses), and how venues are enabled per env.
- Dev-key live smoke scripts follow the existing `scripts/*-smoke.ts` pattern with explicit env opt-in.
