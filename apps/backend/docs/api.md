# Finance Backend HTTP API

> 프론트팀: 흐름·코드 예시는 [`frontend-guide.md`](frontend-guide.md)부터 보세요.

Base URL (local): `http://localhost:8787`. Start with `npm run dev`.

## Auth

Every `/v1/*` route requires a Privy access token from the frontend:

```
Authorization: Bearer <privy access token>     # from getAccessToken() in @privy-io/react-auth
```

(or the `privy-token` HttpOnly cookie). Missing/invalid → `401 unauthorized`.

Local dev without a frontend: run the server with `AUTH_MODE=dev` and send `x-dev-user: <any-name>`.
Dev mode is refused when `NODE_ENV=production`.

## Errors

```json
{ "error": { "code": "basket_invalid", "message": "basket rejected", "details": ["weights sum to 0.5000, expected 1"] } }
```

| HTTP | code | when |
| --- | --- | --- |
| 400 | `bad_json` | body is not JSON |
| 400 | `basket_invalid` | basket failed deterministic validation (`details` = issues) |
| 400 | `bad_request` | missing query param |
| 401 | `unauthorized` | no/invalid token |
| 501 | `not_configured` | optional dependency not wired |
| 500 | `internal` | bug — check server logs |

## Basket (request body)

Produced by the agent; the backend re-validates everything.

```json
{
  "id": "ai-bubble-pops",
  "notionalUsd": 100,
  "legs": [
    { "id": "short-nvda", "entity": "NVIDIA", "productId": "xyz:NVDA", "rail": "hyperliquid", "assetClass": "equity", "side": "short", "weight": 0.35, "sources": ["https://..."] },
    { "id": "long-tslax", "entity": "Tesla (xStocks)", "productId": "<verified mint>", "rail": "jupiter-swap", "assetClass": "equity", "side": "long", "weight": 0.10 },
    { "id": "yes-btc-dip", "entity": "BTC dips to 50k", "productId": "POLY-1339767", "rail": "jupiter-prediction", "assetClass": "prediction", "side": "long", "outcome": "yes", "weight": 0.10 },
    { "id": "no-trump-out", "entity": "Trump out before 2027", "productId": "0x63c7…", "rail": "prediction", "venue": "polymarket", "assetClass": "prediction", "side": "long", "outcome": "no", "weight": 0.05 }
  ]
}
```

A leg may carry `decisionTag` (`0x` + 32 hex digits): the first 16 bytes of the hash of the leg's AdFi Decision
Record, set by the agent on sponsored legs. On Hyperliquid it becomes the order's client order id, so the fill points
back at the record ([`docs/adfi-order-domain.md`](../../../docs/adfi-order-domain.md)). Other rails ignore it.

Prediction legs come in two rails:
- `prediction` — the cross-venue router. `venue` is `polymarket` (`productId` = market conditionId) or `limitless`
  (`productId` = market slug). Pick from `GET /v1/prediction/candidates`. Opinion is search-only and always rejected. Limitless is search-only too
  until the server has its partner token (`LIMITLESS_TOKEN_ID`/`_SECRET`).
- `jupiter-prediction` — Polymarket via Jupiter (`productId` = Jupiter `POLY-…` id), kept as the fallback path.

Rules enforced: weights sum to 1; notional ≤ $1,000 (MVP cap); no shorts on Jupiter; prediction legs need `outcome`;
pre-IPO (`private`) legs ≤ 10% each / 20% total and carry a warning; Jupiter tokens must be verified and their tags
must match `assetClass` (equity = xStocks/Ondo, private = PreStocks); HL min order $10; prediction min $5; HL HIP-3 legs only on enabled dexes (`HL_ALLOWED_DEXES`, default `xyz,io,para`).

## Endpoints

### `GET /health` (no auth)
`{ "ok": true }`

### `POST /v1/baskets/quote`
Real mainnet quotes, nothing executed. Per-leg failures don't fail the request.

```json
{
  "basketId": "ai-bubble-pops",
  "legs": [
    { "legId": "short-nvda", "rail": "hyperliquid", "notionalUsd": 35,
      "quote": { "expectedPrice": 131.67, "expectedSize": 0.265, "feeUsd": 0.0157, "slippageBps": 0.4, "sponsored": false, "quotedAt": 1795336943974, "expiresAt": 1795336953974, "...": "..." } },
    { "legId": "long-tslax", "rail": "jupiter-swap", "notionalUsd": 10, "error": "unverified token ..." }
  ],
  "warnings": ["SpaceX: pre-IPO token — thin liquidity ..."],
  "totals": { "notionalUsd": 90, "feeUsd": 0.81 }
}
```

Quote convention: `expectedPrice` **excludes** fees; `feeUsd` is separate (`price × size + fee ≈ notional`).
Prediction prices are probabilities in dollars (0.387 = 38.7¢).

### `POST /v1/baskets/paper`
Executes the basket in paper mode (real quotes, virtual fills) and stores positions for the user.

```json
{
  "basketId": "ai-bubble-pops",
  "results": [
    { "legId": "short-nvda", "rail": "hyperliquid", "status": "filled", "fill": { "filledSize": 0.265, "avgPrice": 131.67, "feeUsd": 0.0157, "mode": "paper", "...": "..." } },
    { "legId": "yes-btc-dip", "rail": "jupiter-prediction", "status": "filled", "fill": { "...": "..." }, "warning": "tx not built: Trading is not available in your region" }
  ],
  "warnings": [],
  "recorded": 5
}
```

`status`: `filled` | `partial` | `pending` | `rejected` | `unknown` | `error`.

### `GET /v1/paper/positions`
`{ "positions": [{ "basketId", "legId", "rail", "productId", "outcome?", "side", "size", "entryPrice", "feesUsd", "openedAt" }] }`

### `GET /v1/paper/pnl`
`{ "rows": [{ ...position, "mark": 130.86, "pnlUsd": -0.0171 }], "totalPnlUsd": -0.86, "unmarked": [{ "legId", "error" }] }`

### `GET /v1/prediction/candidates?q=fed%20rate&limit=5` (no auth)
Cross-venue prediction search for the agent: live best asks, venue liquidity/volume, resolution text and match keys.
```json
{ "candidates": [ { "venue": "polymarket", "marketId": "0xd4e7…", "title": "How many Fed rate cuts in 2026? — …",
  "rules": "Resolves Yes if…", "yesAsk": 0.4, "noAsk": 0.61, "liquidityUsd": 147518, "volume24hUsd": 33810,
  "closesAt": "2027-01-01T04:59:00Z", "url": "https://polymarket.com/event/…",
  "matchKeys": ["pm:will-no-fed-rate-cuts-happen-in-2026", "t:will no fed rate cuts happen in 2026"], "executable": true } ] }
```
The same question on two venues shares a `matchKeys` entry (Limitless declares its Polymarket source). Search-only
venues (Opinion, and Limitless until its partner token is set) are omitted unless `includeSearchOnly=true`. `limit`
(1–20, default 5) is per venue; Polymarket fills it across events (each event's busiest market first) so one event
with many brackets can't take every slot. A sponsored leg is rejected at quote if the server can't compare it with the
same market elsewhere (e.g. right after a restart): search candidates again, then quote. The model picks market + venue before approval; the
backend executes exactly that. Sponsored venues (`PREDICTION_SPONSORED_VENUES`) are marked `sponsored` in quotes and
may only win at equal-or-better all-in cost (`PREDICTION_MAX_SPONSOR_PREMIUM_BPS`, default 0).
Polymarket markets past or within 1 hour of their `closesAt` are left out (and rejected at quote). Answers are cached
for 30 s per query, and each client IP gets 30 calls per minute (`429 rate_limited` with `Retry-After` beyond that).

### Product catalog (no auth)

What Monktrader can trade right now, synced from the venues into Postgres (Hyperliquid own + `HL_ALLOWED_DEXES`,
Jupiter verified tokens, Polymarket, Limitless, Opinion search-only). Once a day (`CATALOG_SYNC_HOURS`, default 24)
and on demand. No prices: quotes always come live at quote time. Rows are never deleted; unseen rows are closed.

- `GET /v1/catalog/listed` → `{ listings: [{ ticker, assetClass }] }` — every perp ticker once per class (the model's
  both-ways menu). Classes: `crypto | equity | private | commodity | fx | rates`.
- `GET /v1/catalog/products?tickers=NVDA,TSLA&kind=company|token|commodity|macro` → `{ products }` — every product giving
  exposure, across venues (`entityKey` groups `xyz:NVDA`, `io:NVDA`, NVDAx, NVDAon), deepest first. Max 20 tickers.
  `company` = stocks/pre-IPO, `commodity` = commodity perps + stock-wrapped funds (GLDx), `token` = crypto,
  `macro` = currency and Treasury-yield perps (`fx`, `rates`; a basket leg carries that class). Jupiter
  crypto needs ≥ $1M liquidity, stock tokens ≥ $250k, PreStocks no bar.
- `GET /v1/catalog/predictions?q=fed%20rates&tags=economy&venues=polymarket&executableOnly=true&minVolumeUsd=10000&limit=20`
  → `{ markets }` — open markets (all words in the title), closing ≥ 1 h from now, most traded first. Same `marketId`
  and `matchKeys` as `/v1/prediction/candidates`; live prices still come from there. `q` ≤ 200 chars and 8 words.
- `GET /v1/catalog/snapshot?at=2026-11-28T12:00:00Z&minVolumeUsd=10000&limit=2000&after=<cursor>&includeRules=true`
  with `Authorization: Bearer $CATALOG_SYNC_TOKEN` → `{ at, products, markets, nextCursor }` — what was live at that
  time, for building fine-tuning sets. Operator only. Markets are paged (≤ 2,000, pass `nextCursor` as `after`);
  products come with the first page; `rules` are empty unless `includeRules=true`. Market volume is today's, not
  historical.
- `GET /v1/catalog/status` → `{ counts, running, last }`.
- `POST /v1/catalog/sync` with `Authorization: Bearer $CATALOG_SYNC_TOKEN` → `202 { status: "started" }` (409 if one
  is running). Without the env var the route isn't registered. CLI: `npm run catalog:sync` (uses `DATABASE_URL`).

### `GET /v1/markets/prediction?category=crypto&limit=20`
Open prediction markets (for the catalog / agent). `{ "markets": [{ "marketId", "title", "status", "pricing": { "buyYesPriceUsd": 650000, ... } }] }` — pricing is micro-USD.

### `GET /v1/tokens/search?q=NVDAx`
Verified Jupiter tokens only. `{ "tokens": [{ "mint", "symbol", "decimals", "usdPrice", "isVerified", "tags" }] }`

## Funding

### `POST /v1/funding/plan`
Body = Basket. Read-only: what each venue needs, current balances, and the rebalance step (if any).

```json
{
  "need": { "hypercore": 76.53, "solana": 26.31 },
  "balances": { "hypercore": 7, "solana": 0 },
  "fees": { "toHyperCoreUsd": 0.348, "toSolanaUsd": 0.5, "minTransferUsd": 1 },
  "steps": [{ "skip": true, "reason": "insufficient total funds: both venues short" }]
}
```
A step is either `{ direction: "solana->hypercore" | "hypercore->solana", amountUsd, feeUsd, reason }` or `{ skip: true, reason }`.
404 `no_wallets` if the user has no embedded EVM + Solana wallets.

## Live execution ("approve basket once")

Frontend prerequisite (once per user, after login):
```ts
const { addSigners } = useSigners();            // @privy-io/react-auth
await addSigners({ address: evmEmbeddedAddress,    signers: [{ signerId: PRIVY_SIGNER_ID, policyIds: [PRIVY_POLICY_ID_EVM] }] });
await addSigners({ address: solanaEmbeddedAddress, signers: [{ signerId: PRIVY_SIGNER_ID, policyIds: [PRIVY_POLICY_ID_SOLANA] }] });
```
What the server key can sign (enforced by Privy policy, verified live on testnet/Surfpool):
- **EVM:** only Hyperliquid L1 `Agent` typed data (orders, cancels, leverage…). User-signed HL actions —
  withdraw, usdSend/sendAsset, approveAgent, approveBuilderFee, sendToEvmWithData — are refused even if the
  client sets `signatureChainId` to 1337.
- **Solana:** `signTransaction` only; every instruction must target an allowlisted program (CCTP v2, Jupiter v6,
  System, Token, Token-2022, ATA, ComputeBudget); top-level System `Transfer`/`Assign*` and Token
  `Transfer`/`TransferChecked`/`Approve*`/`SetAuthority`/`CloseAccount` are denied. Before calling Privy, the
  server also checks fee payer = the user's wallet and that CCTP burns forward only to the user's own HyperCore address.

Residual risk (documented, accepted for MVP): a leaked server key could still place bad HL trades (same power as an
HL API agent) or sign a crafted Jupiter route instruction; it cannot withdraw from HL or transfer SOL/SPL directly.
Live Jupiter legs use Metis routes only (`excludeRouters=jupiterz,dflow,okx`) so they stay inside the allowlist.

Hyperliquid also needs, once, from the user's main wallet in the browser: `approveBuilderFee` (when we launch the
builder code).

Approvals are whole-basket: if any leg can't be quoted, `/approve` returns `409 basket_partial` with per-leg
`details`; if any leg drifts or fails at execute time, **no** leg is submitted (`basket aborted …`).

CORS: allowed origins default to `http://localhost:3000` and `http://localhost:5173`.

### `POST /v1/baskets/approve`
Body = Basket → quotes + `{ approvalId, expiresAt, maxDriftBps }`. Show these numbers to the user; their "confirm" sends the id.

### `POST /v1/baskets/execute`
Body `{ "approvalId": "…" }`. Single use, 60 s TTL, bound to the user. Each leg is re-quoted; a leg whose price moved
against the user by more than `maxDriftBps` (100 = 1%) is refused (`error: "price_moved: …"`) and nothing is signed for it.

| HTTP | code | when |
| --- | --- | --- |
| 404 | `approval_not_found` | unknown, expired, already used, or another user's id |
| 409 | `live_disabled` | server not in live mode (`EXECUTION_MODE=live` + `ALLOW_LIVE_TRADING=true`) |
| 409 | `signer_not_set_up` | user hasn't run `addSigners` |
| 409 | `onboarding_required` | (approve) basket has a Hyperliquid leg and onboarding isn't `ready` — `details: { stage, next }` |
| 409 | `basket_partial` | (approve) some legs couldn't be quoted — `details` per leg |

Response: `{ basketId, results: [{ legId, rail, status, fill?, error? }] }`. `status: "unknown"` means the order was sent
but not confirmed (timeout) — reconcile before retrying; never re-submit blindly.

## Onboarding

New users go through one guided flow (human decision 2026-11-22: unified account + $10 first deposit).
Hyperliquid rejects **every** action from an address that never deposited ("Must deposit before performing actions"),
so the deposit comes before the unified signature.

### `GET /v1/onboarding`
```json
{ "stage": "needs_funding",
  "hyperliquid": { "address": "0x…", "role": "missing", "abstraction": "default", "unified": false },
  "solana": { "address": "7DAG…", "usdc": 0 },
  "signers": { "evm": true, "solana": true },
  "next": { "address": "7DAG…", "minUsd": 10.35 } }
```
| `stage` | meaning | `next` | who acts |
| --- | --- | --- | --- |
| `needs_signer` | embedded wallets not delegated | `{ signerId, policyIds: { evm, solana } }` | user: `useSigners().addSigners(...)` for both wallets |
| `needs_funding` | no HL account, Solana USDC < $10 + fee | `{ address, minUsd }` | user sends USDC to their Solana wallet |
| `needs_deposit` | no HL account, enough USDC | `{ depositUsd: 10 }` | frontend calls `POST /v1/onboarding/deposit` |
| `needs_funding` (cont.) | also requires ≥ `minSol` (0.01) SOL for the deposit tx fee | `{ address, minUsd, minSol }` | |
| `deposit_pending` | deposit sent, HL hasn't registered the account yet (blocks a 2nd deposit, expires after 30 min) | `{ message }` | wait / refresh |
| `needs_signature` | HL account exists, standard mode | `{ method: "userSetAbstraction", params, network }` | user signs with main embedded wallet (HL SDK, `isTestnet: network === "testnet"`) |
| `ready` | can trade live | `null` | — |
| `unsupported_account` | the embedded EOA is an HL agent/vault/sub-account | `{ message }` | support |

Signing the unified switch in the browser:
```ts
import * as hl from "@nktkas/hyperliquid";
const exchange = new hl.ExchangeClient({ transport: new hl.HttpTransport({ isTestnet: next.network === "testnet" }), wallet: privyViemWalletClient });
await exchange.userSetAbstraction(next.params);   // one signature, once per user
```
Switching moves the user's perp USDC into the unified balance automatically (verified on mainnet).

Errors: `404 no_wallets`, `503 upstream_unavailable` (Privy/Hyperliquid/Solana RPC/Iris down — retry).

### Prediction venues: onboarding and funding

Paper needs none of this. Live prediction legs need the venue onboarded once per user; otherwise
`POST /v1/baskets/approve` answers `409 onboarding_required`. Signatures are always made by the user in our app
(the server never signs anything that can withdraw). Step-by-step UI notes: [`frontend-guide.md`](frontend-guide.md) 6-1.

- `GET /v1/onboarding` → also carries `polymarket: { stage, signatures: [{ kind: "session"|"approvals", nonce, typedData }], deadline }`
  when the user's EVM wallet is delegated, so the app signs them together with the Hyperliquid unified step.
- `POST /v1/onboarding/polymarket` `{ deadline, signatures: [{ kind, signature }] }` → Polymarket onboarding state
  (`stage: "ready"` when done). The server submits session → approvals in order.
- `GET /v1/polymarket/onboarding` / `POST /v1/polymarket/onboarding` `{ step, signature, nonce, deadline }` — the same
  two signatures one at a time (debugging, retries).
- `GET /v1/limitless/onboarding[?market=<slug>]` → `{ stage: "sign_message", message }` or
  `{ stage: "ready", profileId, approvals: [{ chainId, to, value, data }] }` (Base txs the user sends; needs ETH gas).
  `POST /v1/limitless/onboarding` `{ message, signature }` (personal_sign) registers the user's wallet.
- `POST /v1/funding/polymarket` `{ amountUsd }` (live servers only, ≤ $1,000) → `{ status: "done"|"pending"|"failed",
  signature, bridgeAddress, expectedUsd, reason? }`. Burns the user's Solana USDC via CCTP to their own Polymarket
  bridge address on Polygon; Polymarket credits it as pUSD to their Deposit Wallet in 1–2 minutes. At least ~$2.6 must
  arrive after fees. `409 funding_refused` only when nothing was sent (amount too small, wallet not set up, the RPC
  rejected the burn before broadcasting). Any error after the burn may have been sent comes back as `200`
  `status: "pending"` with the `signature`: show it and **do not offer a retry** until it is checked.

### `POST /v1/onboarding/deposit`
Live mode **or** `ALLOW_ONBOARDING_DEPOSITS=true` (lets new users onboard while trading stays off), and only when the server reads Hyperliquid **mainnet** (CCTP forwarding always credits mainnet).
Stage must be `needs_deposit`. Server-signed CCTP Solana→HyperCore of $10 + fee from the user's delegated Solana wallet
(same safety as `/v1/funding/rebalance`). Exactly one onboarding deposit per user until HL shows the account. Returns `{ outcome }`.

| HTTP | code | when |
| --- | --- | --- |
| 409 | `live_disabled` | server not in live mode |
| 409 | `wrong_network` | server `HL_NETWORK` isn't mainnet |
| 409 | `wrong_stage` | not in `needs_deposit` (incl. a deposit already pending) — `details.stage` |
| 409 | `signer_not_set_up` | Solana wallet not delegated |
| 409 | `rebalance_in_progress` | another transfer for this user is running |

`POST /v1/baskets/approve` returns `409 onboarding_required` with `details: { stage, next }` for any basket containing a
Hyperliquid leg until the stage is `ready`. Jupiter-only baskets aren't blocked by Hyperliquid onboarding.

### `POST /v1/funding/rebalance`
Body = Basket. Live mode only. Plans like `/v1/funding/plan`, then executes the step:

- **solana->hypercore** — server-signed by the user's delegated Solana wallet (CCTP fast + Circle forwarding,
  recipient pinned to the user's own HyperCore address by policy + guard). Waits for the credit (≤120 s).
  Verified on mainnet: 5 USDC credited 4.75 in 16 s (fee ≈ $0.25).
- **hypercore->solana** — a withdrawal, never server-signed. Returns the action for the user to sign:
  `exchange.sendToEvmWithData(outcome.action.params)` with the main embedded wallet. Arrives ≈ amount − 0.5 USDC.

```json
{ "plan": { "need": {...}, "balances": {...}, "fees": {...}, "steps": [...] },
  "outcome": { "status": "done", "direction": "solana->hypercore", "signature": "3DaC…", "credited": 4.75 } }
```
`outcome.status`:
- `nothing_to_do` — balances already cover it (or the plan skipped; `reason`).
- `done` — Circle reported the forward COMPLETE (tracked by the Solana signature via Iris, not by balance);
  `credited` = amount − fee actually charged.
- `failed` (`reason: "dropped" | "reverted"`) — nothing moved; safe to call again.
- `timeout` — burn confirmed on Solana, Circle not finished yet; includes `minCredit`. **Funds are in flight.**
- `in_flight` — a previous transfer for this user is still unresolved; nothing was sent. The server refuses new
  sends until Circle completes it (or 10 min pass), so client retries can't double-move funds.
- `needs_user_signature` — HyperCore→Solana; sign `outcome.action.params`.

Errors: 409 `live_disabled`, 409 `signer_not_set_up`, 409 `rebalance_in_progress`.
The request can take up to ~2–4 min in the worst case (landing + forward polling) — set client/proxy timeouts accordingly.

**Recommended live flow:** `GET /v1/onboarding` (sign once) → `POST /v1/funding/plan` → if a step:
`POST /v1/funding/rebalance` → `POST /v1/baskets/approve` → user confirms → `POST /v1/baskets/execute`.

## Live positions & close-all

### `GET /v1/live/positions`
Read-only, from the user's real wallets: `{ "positions": [{ "rail", "productId", "side", "size", "entryPrice", "markPrice", "unrealizedPnlUsd" }] }`.

### `POST /v1/positions/close`
Body `{}`. Live mode only. Closes **everything** with the delegated signers: HL reduce-only IOC per perp position
(main + HIP-3 dexes), Jupiter sells every verified non-USDC token in the Solana wallet to USDC, prediction positions
get a sell order (keeper fills async). Prediction proceeds arrive in JupUSD; the server waits ≤60 s and converts them to USDC.

`{ "results": [{ "rail", "productId", "status": "closed" | "partial" | "submitted" | "rejected" | "unknown", "ref?", "reason?" }] }`

Scope: **every** verified non-USDC token in the embedded Solana wallet is sold (including ones held before using the
app); unverified/spam tokens and native SOL (gas) are left alone. Show `GET /v1/live/positions` as the preview.

A rail or dex the server couldn't read/finish is reported as a row with `status: "unknown"` (`productId: "*"` or
`"xyz:*"`) instead of failing the request — refresh positions and press again. One close per user at a time.

Errors: 409 `live_disabled`, 409 `signer_not_set_up`, 409 `close_in_progress`, 404 `no_wallets`. Can take ~1.5 min.
