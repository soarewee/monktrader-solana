# Finance Backend HTTP API

> Frontend: read [`frontend-guide.md`](frontend-guide.md) first for the flow and code examples.

Base URL (local): `http://localhost:8787`. Start with `pnpm --filter @monktrader/backend dev`.

## Auth

Every `/v1/*` route except `/v1/catalog/*` requires a Privy access token from the frontend:

```
Authorization: Bearer <privy access token>     # from getAccessToken() in @privy-io/react-auth
```

(or the `privy-token` HttpOnly cookie). Missing/invalid → `401 unauthorized`.

Local dev without a frontend: run the server with `AUTH_MODE=dev` and send `x-dev-user: <any-name>`, or
`Authorization: Bearer dev:<any-name>` (what the web app sends with `VITE_DEV_USER`). Dev mode is refused when
`NODE_ENV=production`.

CORS: allowed origins come from `CORS_ORIGINS` (comma-separated), default `http://localhost:3000` and
`http://localhost:5173`.

## Errors

```json
{ "error": { "code": "basket_invalid", "message": "basket rejected", "details": ["weights sum to 0.5000, expected 1"] } }
```

| HTTP | code | when |
| --- | --- | --- |
| 400 | `bad_json` | body is not JSON |
| 400 | `basket_invalid` | basket failed deterministic validation (`details` = issues) |
| 400 | `bad_request` | missing or bad query param / body field |
| 401 | `unauthorized` | no/invalid token (catalog operator routes: bad catalog token) |
| 404 | `no_wallets` | the user has no Solana wallet (none connected, none made by Privy) |
| 404 | `approval_not_found` | approval unknown, expired, already used, or another user's |
| 409 | `basket_partial` | (approve) some legs couldn't be quoted; `details` per leg |
| 409 | `live_disabled` | server not in live mode |
| 409 | `practice_only` | (approve) the basket has an `lp` or `loop` leg; those run on paper only for now |
| 409 | `close_in_progress` | a close-all for this user is already running |
| 409 | `already_running` | (catalog sync) a sync is already running |
| 501 | `not_configured` | optional dependency not wired on this server |
| 503 | `upstream_unavailable` | Privy or Solana RPC unreachable; retry |
| 500 | `internal` | bug; check server logs |

## Basket (request body)

Produced by the agent; the backend re-validates everything.

```json
{
  "id": "ai-bubble-pops",
  "notionalUsd": 100,
  "legs": [
    { "id": "short-nvda", "entity": "NVIDIA", "productId": "NVDA", "rail": "perp", "assetClass": "equity", "side": "short", "weight": 0.4, "sources": ["https://..."] },
    { "id": "long-jup", "entity": "Jupiter", "productId": "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "rail": "spot", "assetClass": "crypto", "side": "long", "weight": 0.2 },
    { "id": "park-usdc", "entity": "USDC savings", "productId": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "rail": "earn", "assetClass": "cash", "side": "long", "weight": 0.3 },
    { "id": "yes-btc-dip", "entity": "BTC dips to 50k", "productId": "POLY-1339767", "rail": "prediction", "assetClass": "prediction", "side": "long", "outcome": "yes", "weight": 0.1 }
  ]
}
```

| Field | Values |
| --- | --- |
| `rail` | `perp` · `spot` · `earn` · `prediction` · `lp` · `loop` (paper only) |
| `productId` | perp: canonical underlying (`SOL`, `NVDA`, `GOLD`; venue spellings such as `XAU` map to `GOLD`). spot: token mint. earn: stablecoin mint. prediction: Jupiter market id. lp: Meteora DLMM pool address. loop: the stock's mint |
| `assetClass` | `crypto` · `equity` · `private` (pre-IPO) · `commodity` · `prediction` · `cash` (earn only) |
| `side` | `long` / `short`. Shorts only on `perp`. Prediction legs are `long` + `outcome: "yes" \| "no"` |
| `venue` | Optional: `phoenix`, `pacifica` (perp), `jupiter`, `raydium` (spot), `jupiter-lend`, `kamino` (earn), `jupiter` (prediction). Unset lets the router pick |
| `decisionTag` | Optional, `0x` + 32 hex digits. Accepted, but no Solana venue carries it in the order yet |
| `leverage` | Loop legs only: exposure over the money put in, above 1 and at most 3 (default 2). Lowered to what the market allows |

Rules enforced: weights sum to 1; notional ≤ $1,000 (MVP cap); shorts only on perp; prediction legs need `outcome` and
other legs must not have one; earn legs are `cash` and `cash` only on earn; pre-IPO (`private`) legs ≤ 10% each and
20% total and carry a warning; spot tokens must be Jupiter-verified and their tags must match `assetClass` (equity =
stocks from xStocks / Ondo / Backpack, private = PreStocks). Venue minimums are checked at quote time: prediction $5,
Pacifica its market's minimum order, Phoenix one lot.

## Quotes

`POST /v1/baskets/quote` and `POST /v1/baskets/approve` return one entry per leg:

```json
{ "legId": "short-nvda", "rail": "perp", "notionalUsd": 40,
  "quote": {
    "legId": "short-nvda", "rail": "perp", "productId": "NVDA", "side": "short", "notionalUsd": 40,
    "expectedPrice": 131.67, "expectedSize": 0.3, "feeUsd": 0.0158, "slippageBps": 0.4, "sponsored": false,
    "quotedAt": 1796000000000, "expiresAt": 1796000015000,
    "venue": "phoenix",
    "alternatives": [{ "venue": "pacifica", "score": -130.9, "expectedPrice": 131.6, "feeUsd": 0.0237 }],
    "venueData": "…" } }
```

- `expectedPrice` **excludes** fees; `feeUsd` is separate (`price × size + fee ≈ notional`). Prediction prices are
  probabilities in dollars (0.387 = 38.7¢). Earn: `expectedPrice` is the share price, `expectedSize` the shares.
- `venue` is the venue the router picked. Execution after approval re-quotes only that venue.
- `alternatives` lists every other venue the router asked: with `score` (lower is better), or with `error` when it
  couldn't quote. Scores: perp/spot = USD per unit incl. fees and one-off costs (short perp: negated net proceeds),
  earn = −APY in bps, prediction = all-in USD per contract.
- A perp score includes a one-off cost when the user has less idle margin at that venue than the leg: the venue's
  withdrawal fee (Phoenix $0, measured 2026-12-03; Pacifica $1).
- `sponsored: true` when the picked venue is in `SPONSORED_VENUES`. A sponsor only wins within
  `MAX_SPONSOR_PREMIUM_BPS` of the best score (default 0 = equal or better).
- `venueData` is opaque; don't read it.
- `lp` and `loop` quotes add `terms`: `carryApy` (what the money put in earns or pays a year besides the price), and
  for a loop `leverage` (after lowering), `borrowApy`, `supplyApy`, `ltv`, `maxLtv`, `market`; for a pool `pair`,
  `pairMints`, `tvlUsd`. A pool's `expectedPrice` is the value of one unit (`2·√(Px·Py)`), a loop's is the stock's
  price and `expectedSize` the whole exposure.

## Putting a stock to work: `lp` and `loop` (paper only)

- `lp`: the leg's notional goes into a Meteora DLMM pool next to another token (e.g. SPYx–QQQx). Fee on entry is
  half the notional times the pool's base fee; the position earns the pool's fees a year (`carryApy`).
- `loop`: the stock is deposited on Kamino Lend, USDC is borrowed against it, more stock is bought and deposited.
  The market with the highest max LTV that lends USDC is used; leverage starts at no more than 80% of its max LTV
  (in 0.05 steps) and below 1.1× the leg is refused. Carry = `L·supplyApy − (L−1)·borrowApy`. A loop's loss is
  floored at the money put in plus fees.
- Paper fills carry `warning: "tx not built: … practice only for now"`; `POST /v1/baskets/approve` answers
  `409 practice_only`.

### `GET /v1/lp/pools?mint=<mint>&limit=6` (no auth)
`{ "pools": [{ "address", "name", "pair", "pairMints", "tvlUsd", "feeApy", "volume24hUsd", "stockPair" }] }`: Meteora
pools holding the token with at least $1,000 in them, pools of two stocks first, then by fees.

### `GET /v1/loop/markets?mint=<mint>` (no auth)
`{ "markets": [{ "market", "name", "token", "maxLtv", "maxLeverage", "borrowApy", "supplyApy", "lendableUsd" }] }`:
Kamino markets lending USDC against the token, highest max LTV first. Empty when none does.

## Endpoints

### `GET /health` (no auth)
`{ "ok": true, "db": "ok" | "none" }`, or `503 { "ok": false, "db": "down" }`.

### `POST /v1/baskets/quote`
Body = Basket. Real mainnet quotes, nothing executed. Per-leg failures don't fail the request.

```json
{
  "basketId": "ai-bubble-pops",
  "legs": [
    { "legId": "short-nvda", "rail": "perp", "notionalUsd": 40, "quote": { "...": "see Quotes" } },
    { "legId": "long-jup", "rail": "spot", "notionalUsd": 20, "error": "unverified token ..." }
  ],
  "warnings": ["SpaceX: pre-IPO token — thin liquidity ..."],
  "totals": { "notionalUsd": 80, "feeUsd": 0.12 }
}
```

### `POST /v1/baskets/paper`
Body = Basket. Executes in paper mode (real quotes, virtual fills) and stores positions for the user.

```json
{
  "basketId": "ai-bubble-pops",
  "results": [
    { "legId": "short-nvda", "rail": "perp", "status": "filled", "fill": { "filledSize": 0.3, "avgPrice": 131.67, "feeUsd": 0.0158, "mode": "paper", "ref": "paper-perp-phoenix-short-nvda-…", "...": "..." } },
    { "legId": "yes-btc-dip", "rail": "prediction", "status": "filled", "fill": { "...": "..." }, "warning": "tx not built: Trading is not available in your region" }
  ],
  "warnings": [],
  "recorded": 4
}
```

`status`: `filled` | `partial` | `pending` | `rejected` | `unknown` | `error`. A `warning` means the venue couldn't build
the transaction (empty wallet, blocked region, isolated-margin-only perp); the paper fill uses the real quote anyway.

### `GET /v1/paper/positions`
`{ "positions": [{ "basketId", "legId", "rail", "productId", "outcome?", "venue?", "side", "size", "entryPrice", "feesUsd", "openedAt", "leverage?", "carryApy?" }] }`

`leverage` and `carryApy` are set on loop and pool positions: a loop's money put in is `size·entryPrice/leverage`, and
`pnlUsd` counts `carryApy` over the time held.

### `GET /v1/paper/pnl`
`{ "rows": [{ ...position, "mark": 130.86, "pnlUsd": -0.0171, "markAt": 1796533200000 }], "totalPnlUsd": -0.86, "unmarked": [{ "legId", "error" }] }`

Marks come from the venue the position was filled on. They are shared between users and at most about 2 seconds old,
so this route is safe to poll every few seconds. `markAt` is when the price was read (ms); when a venue fails, its last
price (up to 10 minutes old) is returned with the old `markAt` instead of the row going to `unmarked`.

### `GET /v1/takes`
`{ "owner": "<user id>", "takes": [{ "id", "updatedAt", "deleted", "data" }] }`: the user's takes as the web app saved
them (chat, proposal, amount, draft or active). The backend does not read `data`.

### `POST /v1/takes`
Body `{ "takes": [{ "id", "updatedAt", "data" }] }` (at most 50, each under 400 kB), or `{ "id", "updatedAt", "deleted": true }`
to delete. A take is written only when its `updatedAt` is newer than the stored one, so the last edit wins across devices.

### `POST /v1/paper/baskets/close`
Body `{ "basketId", "allowUnpriced?": true }`. Stops a practice take: every open position of the basket closes at the
current mark and its result is fixed. `404 not_found` when the basket has nothing open. All or nothing: when a position
has no price read in the last 60 seconds the answer is `503 no_price` and nothing is closed. With `allowUnpriced` those
positions close at the last price we have, or at their entry price when there is none, and are listed in `unpriced`.

`{ "basketId", "closedAt", "rows": [{ ...position, "closedAt", "exitPrice", "pnlUsd" }], "totalPnlUsd", "unpriced": ["legId"] }`

### `GET /v1/paper/closed`
`{ "rows": [...] }`: the closed positions, in the shape of `/v1/paper/pnl` rows with `closedAt` and `exitPrice`.

### `GET /v1/markets/prediction?category=crypto&limit=20`
Open Jupiter prediction markets (top events by volume; `limit` ≤ 100, default 20).
`{ "markets": [{ "marketId", "title", "status", "pricing": { "buyYesPriceUsd": 650000, ... }, ... }] }`; pricing is
micro-USD.

### `GET /v1/tokens/search?q=NVDAx`
Verified Jupiter tokens only. `{ "tokens": [{ "mint", "symbol", "decimals", "usdPrice", "isVerified", "tags" }] }`

## Product catalog (no auth)

What Monktrader can trade right now, synced from the venues into Postgres: Jupiter (verified tokens plus stock
tokens; Backpack stocks only when Backpack's own asset list has the mint), Phoenix, Pacifica, Jupiter Lend, Kamino
(curated `KAMINO_VAULTS`), and Jupiter Prediction markets. Once a day (`CATALOG_SYNC_HOURS`, default 24) and on demand.
No prices: quotes always come live. Rows are never deleted; unseen rows are closed. Product rows are keyed by
(rail, venue, product): the same perp on Phoenix and Pacifica is two rows.

### `GET /v1/catalog/listed`
`{ "listings": [{ "ticker": "NVDA", "assetClass": "equity", "kinds": ["perp", "spot"] }] }`. The agent's menu: one
listing per (ticker, class), with every way it can be traded (`perp`, `spot`, `earn`). Spot crypto needs ≥ $1M
liquidity and stock tokens ≥ $250k to be listed; PreStocks have no bar.

### `GET /v1/catalog/products?tickers=NVDA,TSLA&kind=company`
`kind` = `company` | `token` | `commodity` | `cash`. Max 20 tickers. → `{ "products": [CatalogProduct] }`, deepest first:

```json
{ "rail": "perp", "productId": "NVDA", "venue": "phoenix", "symbol": "NVDA", "name": "NVIDIA perp (Phoenix)",
  "assetClass": "equity", "kind": "perp", "shortable": true, "collateral": "USDC", "entityKey": "NVDA",
  "liquidityUsd": 0, "volume24hUsd": 0 }
```

`company` = stocks and pre-IPO, `commodity` = commodity perps plus stock-wrapped funds (GLDx), `token` = crypto,
`macro` = currency perps (`fx`: EURUSD, GBPUSD, USDJPY on Phoenix/Pacifica; Treasury-yield `rates` aren't listed on
Solana), `cash` = earn products. Stock tokens carry `issuer` (`xstocks` | `ondo` | `backpack` | `prestocks`). Pass `productId`
and `rail` straight into a basket leg.

### `GET /v1/catalog/predictions?q=fed%20rates&tags=economy&venues=jupiter&executableOnly=true&minVolumeUsd=10000&limit=20`
→ `{ "markets": [{ "venue": "jupiter", "marketId", "eventTitle", "title", "rules", "url", "closesAt", "tags", "matchKeys", "volumeUsd", "liquidityUsd", "executable" }] }`.
Open markets with every word of `q` in the title, closing ≥ 1 h from now, most traded first. `q` ≤ 200 characters and
8 words. `marketId` is the prediction leg's `productId`.

### `GET /v1/catalog/snapshot?at=2026-11-28T12:00:00Z&minVolumeUsd=10000&limit=2000&after=<cursor>&includeRules=true`
Operator only: `Authorization: Bearer $CATALOG_SYNC_TOKEN`. → `{ at, products, markets, nextCursor }`: what was live
at that time, for building fine-tuning sets. Markets are paged (≤ 2,000; pass `nextCursor` as `after`); products come
with the first page; `rules` are empty unless `includeRules=true`. Market volume is today's, not historical.

### `GET /v1/catalog/status`
`{ "counts": { "products": { "<source>": n }, "markets": { "<source>": n }, "lastSyncAt" }, "running": false, "last?": SyncReport }`

### `POST /v1/catalog/sync`
Operator only: `Authorization: Bearer $CATALOG_SYNC_TOKEN` → `202 { "status": "started" }` (`409 already_running` if
one is running). Without `CATALOG_SYNC_TOKEN` the route isn't registered. CLI: `catalog:sync` (uses `DATABASE_URL`).

## Onboarding

### `GET /v1/onboarding`

```json
{ "stage": "needs_funding",
  "next": { "address": "7DAG…", "minUsdc": 1, "minSol": 0.01 },
  "address": "7DAG…", "usdc": 0.5, "sol": 0, "termsVersion": "2026-12-09" }
```

| `stage` | meaning | `next` | who acts |
| --- | --- | --- | --- |
| `needs_terms` | the user hasn't accepted the current terms version | `null` | user reads `GET /v1/terms`, then `POST /v1/onboarding/terms` |
| `needs_funding` | wallet holds < 1 USDC or < 0.01 SOL | `{ address, minUsdc, minSol }` | user sends USDC and SOL to `address` |
| `ready` | can trade live | `null` | — |

There is no signer to delegate: the user signs every live order in their own wallet (see "Signing in the browser").
Per-venue setup (Phoenix trader registration, Pacifica deposit) happens inside the first order and is signed the same way.

Errors: `404 no_wallets`, `503 upstream_unavailable`, `501 not_configured`.

### `GET /v1/terms`
`{ "version": "2026-12-09", "text": "Monktrader Terms of Service …" }`. Plain text with blank lines between sections. The
web shows it in a scroll box and unlocks the checkbox only after the box is scrolled to the end.

### `POST /v1/onboarding/terms`
Body `{ "version": "2026-12-09" }`, the version the client displayed. Stores (user, version, time); every accepted
version is kept. `409 terms_outdated` if it isn't the current version (reload and show the new text). Changing the text
means bumping `TERMS_VERSION` in `src/onboarding/terms.ts`; every user is then back at `needs_terms`, and
`POST /v1/baskets/execute` returns `409 terms_not_accepted` until they accept again.

### `POST /v1/funding/plan`
Body = Basket. Read-only: USDC the basket needs (notional + fees + 2% buffer) against the wallet's USDC.

```json
{ "need": { "wallet": 102.4 }, "have": { "wallet": 50 }, "shortUsd": 52.4 }
```

Idle margin already at a perp venue is not counted. `404 no_wallets` if the user has no Solana wallet.

## Live execution ("approve basket once")

The server holds no key that can sign for a user. It builds each order, checks it, and asks the user's wallet to sign
it in the browser (`src/signers/browser.ts`). What a request may contain before the user is ever asked
(`src/signers/solanaGuard.ts`, `src/signers/messageGuard.ts`, programs in `src/signers/programs.ts`):

- **Transactions:** every instruction must target an allowlisted program (System, Token, Token-2022, ATA,
  ComputeBudget, Jupiter v6, Raydium routing, Phoenix, Ember, Jupiter Lend Earn, Kamino kVaults and Farms, Pacifica,
  Jupiter prediction). Top-level System `Transfer`/`Assign*` and Token `Transfer`/`TransferChecked`/`Approve*`/
  `SetAuthority`/`CloseAccount` are denied. The fee payer must be the user's own wallet.
- **Messages:** only Pacifica market order messages. Withdrawals are not part of an order run.

The browser may only add signatures: a signed transaction is accepted only if its message is byte for byte the one the
server asked to sign.

### Signing in the browser

`POST /v1/baskets/execute` and `POST /v1/positions/close` start a run and answer as soon as it finishes or asks for its
first signature:

```json
{ "sessionId": "…", "status": "signing", "requests": [{ "id": "…", "kind": "transaction", "transaction": "<base64, unsigned>" }] }
```

`status: "done"` instead carries the run's result inline (only when nothing needed a signature, e.g. the dev key).

- `GET /v1/signing/:id` → `{ sessionId, status: "signing" | "done" | "failed", requests, result?, error? }`. Poll it
  (about once a second) while `signing`. Orders of one basket ask a moment apart; sign what is waiting in one wallet
  prompt.
- `POST /v1/signing/:id` body `{ "signatures": [{ "id", "signedTransaction" }, { "id", "signature" }], "declined": ["id"] }`
  → `{ accepted, refused }`. `signedTransaction` is the signed wire transaction (base64); `signature` is the Ed25519
  signature of a `kind: "message"` request (Pacifica, base64).
- A request declined, or not answered within 2 minutes, fails that order only; nothing is sent for it.
- Sessions belong to the user who started them (`404 session_not_found` for anyone else) and are kept for 10 minutes
  after they finish. They live in the API process, so the API runs as one instance.

Approvals are whole-basket: if any leg can't be quoted, `/approve` returns `409 basket_partial` with per-leg `details`;
if any leg drifts or fails its re-quote at execute time, **no** leg is submitted (`basket aborted …`).

### `POST /v1/baskets/approve`
Body = Basket → `{ basketId, approvalId, expiresAt, maxDriftBps, legs: [{ legId, rail, notionalUsd, quote }], warnings }`.
Show these numbers to the user; their "confirm" sends the id. Works in paper mode too (only `execute` needs live).

### `POST /v1/baskets/execute`
Body `{ "approvalId": "…" }`. Single use, 60 s TTL, bound to the user. Each leg is re-quoted **on the venue in its
approved quote**; a leg whose price moved against the user by more than `maxDriftBps` (100 = 1%) is refused
(`error: "price_moved: …"`) and nothing is signed.

Response: a signing session (above) whose `result` is `{ basketId, results: [{ legId, rail, status, fill?, error? }] }`. `status: "unknown"` means the order was
sent but not confirmed (timeout); reconcile before retrying, never re-submit blindly. `pending` = accepted, fill not
confirmed yet (prediction keeper, Pacifica).

Errors: `400 bad_request`, `404 approval_not_found`, `409 live_disabled` (needs `EXECUTION_MODE=live` +
`ALLOW_LIVE_TRADING=true`), `409 terms_not_accepted`, `404 no_wallets`, `502 execution_failed`.

## Live positions & close-all

### `GET /v1/live/positions`
Read-only, from the user's wallet and venue accounts:

```json
{ "positions": [
  { "rail": "perp", "venue": "phoenix", "productId": "SOL", "side": "long", "size": 0.13, "entryPrice": 152.1, "markPrice": 152.4, "unrealizedPnlUsd": 0.04 },
  { "rail": "perp", "venue": "phoenix", "productId": "collateral", "side": "long", "size": 19.9, "entryPrice": 1, "markPrice": 1, "unrealizedPnlUsd": 0 },
  { "rail": "earn", "venue": "kamino", "productId": "EPjF…", "side": "long", "size": 4.8, "entryPrice": null, "markPrice": 1.04, "unrealizedPnlUsd": null }
] }
```

- `venue` is the venue holding the position.
- `productId: "collateral"` is idle USDC margin left at Phoenix or Pacifica (`size` in USD). It is not a trade; the next
  perp order on that venue uses it first. The server never signs a withdrawal: Phoenix margin is withdrawn with
  `POST /v1/withdrawals/phoenix` and Pacifica margin with `POST /v1/withdrawals/pacifica` (the user signs both). Less than
  $0.01 of idle margin is not shown.
- Earn positions: `size` in shares, `markPrice` = share price. Kamino has no entry price (`null`).

### `POST /v1/positions/close`
Body `{}`. Live mode only. Closes everything venue by venue; the user signs each order through a signing session
(above), whose `result` is the body below:

- perp (Phoenix, Pacifica): reduce-only market order against every open position. Margin stays at the venue.
- spot (Jupiter): sells every verified non-USDC token in the wallet to USDC, including tokens held before using the
  app. Unverified tokens, native SOL and earn share tokens are left alone.
- earn (Jupiter Lend, Kamino): redeems / withdraws every share.
- prediction: sell order per position (keeper fills async). Proceeds arrive in JupUSD; the server waits ≤ 60 s and
  converts them to USDC.

`{ "results": [{ "rail", "productId", "status": "closed" | "partial" | "submitted" | "rejected" | "unknown", "ref?", "reason?" }] }`

A venue the server couldn't read or finish comes back as a row with `status: "unknown"` (`productId: "<venue>:*"` or
`"*"`) instead of failing the request; refresh positions and press again. One close per user at a time
(`409 close_in_progress`). Other errors: `409 live_disabled`, `404 no_wallets`. Can take a couple of minutes.

## Emptying the Monktrader (Privy) wallet

For a user who connected their own wallet, or wants to leave: moves everything out of the Privy wallet made on login
and closes its token accounts. Not gated on live mode or the terms. The user signs every round in the browser.

### `POST /v1/wallet/sweep`
Body `{ "to": "<Solana address>" }` → `{ from, to, step: "tokens" | "sol" | "done", transactions: ["<base64, unsigned>"], moves: [{ mint, amount }], lamports? }`.
While the wallet has token accounts, `step: "tokens"`: each transaction creates the receiving account if needed,
moves one token with `TransferChecked`, and closes the emptied account (its rent comes back to the wallet). Then
`step: "sol"`: one transfer of all the SOL minus the fee, to the lamport. Then `done`. Call again after each round.
`404 no_wallets` if the account has no Privy wallet, `400` if `to` isn't a Solana address or is the same wallet.

### `POST /v1/wallet/sweep/submit`
Body `{ "transaction": "<base64, signed>" }` → `sendAndConfirm` outcome. Only a transaction the user's Privy wallet
pays for and that calls only ComputeBudget, System, Token, Token-2022 and the ATA program (`400 not_a_sweep`).

## Withdrawals the user signs

Withdrawals are not part of an order run (a Phoenix withdrawal has a token `Approve`, a Pacifica withdrawal is a
`withdraw` message; the order guards refuse both). These routes build the transaction, the user signs it in the browser with their wallet
(Privy `useSignTransaction`), and the server only relays it. Not gated on live mode or the terms.

### `POST /v1/withdrawals/phoenix`
Body `{}`. `{ "venue": "phoenix", "transaction": "<base64, unsigned>", "amountUsd": 11.097946 }`: all withdrawable USDC
at Phoenix back to the wallet as USDC, fee paid by the wallet. No Phoenix withdraw fee was charged when tested
(2026-12-03). `404 nothing_to_withdraw`. The blockhash lives ~60–90 s, so sign right away.

### `POST /v1/withdrawals/phoenix/submit`
Body `{ "transaction": "<base64, signed>" }`. Sent through our RPC and confirmed; returns the send outcome
`{ status: "confirmed" | "failed" | "rejected" | "unknown", signature?, error? }`. `rejected` means nothing was sent
(usually an expired blockhash). `400 not_a_withdrawal` unless the transaction calls the Phoenix program and the user's
wallet is its fee payer.

### `POST /v1/withdrawals/pacifica`
Body `{}`. Pacifica withdrawals are signed messages. Returns the exact message for all withdrawable USDC:
`{ "venue": "pacifica", "message": "{\"data\":{\"amount\":\"11.045859\"},\"expiry_window\":60000,\"timestamp\":…,\"type\":\"withdraw\"}", "amount": "11.045859", "amountUsd": 11.045859, "feeUsd": 1, "timestamp": …, "expiryWindow": 60000 }`.
The user signs `message` (UTF-8 bytes) with their wallet (Privy `useSignMessage`). The amount is one
micro-USDC under what Pacifica shows, because Pacifica rounds the shown amount up and refuses anything above what it
holds. Pacifica keeps a $1 fee and pays out in batches (a few minutes). `404 nothing_to_withdraw` if there is no account
or nothing above the fee.

### `POST /v1/withdrawals/pacifica/submit`
Body `{ "amount", "timestamp", "expiryWindow", "signature" }`: the fields from the request above and the base58
signature. Forwarded to Pacifica for the user's own account. `{ status: "submitted", requestedUsd, feeUsd }` or
`{ status: "rejected", error }` (nothing moved). `400 bad_request` on malformed fields.

The web chains these after `POST /v1/positions/close`: when the close finishes and margin is left at Phoenix or
Pacifica, it asks the user for one signature per venue, so "Close everything" ends with the money in the wallet.

### `POST /v1/solana/rpc`
JSON-RPC pass-through for the browser wallet's reads (Privy's signing screen simulates the transaction). Only read
methods are forwarded (`simulateTransaction`, `getLatestBlockhash`, balances, account reads); anything else gets a
JSON-RPC error `-32601`. Login required, so our RPC key never reaches the browser.

**Recommended live flow:** `GET /v1/onboarding` until `ready` → `POST /v1/funding/plan` → `POST /v1/baskets/approve` →
user confirms → `POST /v1/baskets/execute` → `GET /v1/live/positions` → `POST /v1/positions/close` to exit.
