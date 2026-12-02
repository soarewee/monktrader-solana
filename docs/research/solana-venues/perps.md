# Solana perp venues: Phoenix, Pacifica, Velocity

Research date: 2026-12-02. The goal is to replace the Hyperliquid perp rail (`apps/backend/src/rails/hyperliquid/adapter.ts`) with one or more Solana perp rails that implement `RailAdapter` (`quote → buildTx → simulateFill | submit → status → positions → markPrice → closeAll`). Users sign through Privy embedded Solana wallets, and every transaction passes `apps/backend/src/signers/solanaGuard.ts` (program allowlist; top-level System Transfer/Assign and SPL Token Transfer/Approve/SetAuthority/CloseAccount are denied).

"Live" means I called the venue's public API on 2026-12-02 from this machine. "Unverified" means the claim is not confirmed in official docs or by a live call.

## Summary

| | **Phoenix** (Ellipsis Labs) | **Pacifica** | **Velocity** (Drift v2 fork) |
|---|---|---|---|
| Mainnet | Yes. 115 active markets (live) | Yes, since June 2025. Still "Closed Beta": $500k equity cap per account | Yes. Only 5 perps (live), very thin volume |
| Architecture | Fully on-chain CLOB plus spline liquidity | Off-chain matching engine. Custody in an on-chain bridge vault | Fully on-chain. Keepers, JIT auction, DLOB plus vAMM |
| Official TS SDK | `@ellipsis-labs/rise` 0.11.1 (updated 2026-12-01) | **None.** Official SDKs are Python and an MCP server. Several community TS SDKs exist | `@velocity-exchange/sdk` 0.27.0 on npm (docs still say 0.20.0) |
| Order signing | Solana **tx** signed by authority or `position_authority` | **Off-chain Ed25519 message** (sorted compact JSON), sent over REST/WS | Solana **tx** (`placePerpOrder`), or Swift **off-chain signed message** relayed by keepers |
| Fits Privy | Yes. `signTransaction` on a base64 tx is the same pattern as today | Yes. Privy Solana `signMessage` over UTF-8 JSON bytes. Pacifica's own app uses Privy | Yes. `signTransaction`, or `signMessage` for Swift |
| Trade-only delegated key | `position_authority` can trade, **cannot withdraw** | Agent wallet **can sign withdrawals** (to the owner account) | Delegate can trade and deposit, **cannot withdraw** |
| Collateral | USDC (also SOL, cbBTC), wrapped 1:1 via Ember | USDC (plus spot collateral). $10 minimum deposit | **USDT** quote on mainnet (also SOL, wBTC, wETH, ZEC) |
| Guard conflicts | Withdraw flow has a top-level SPL **Approve** (denied) | None for USDC deposit (a single program instruction) | SOL deposits wrap via System Transfer (denied). USDT deposit is fine |
| Non-crypto markets | **Most of the three:** 52 equities incl. ETFs (SPY, QQQ, TLT, SOXL), GOLD/SILVER/COPPER/WTIOIL, FX (EURUSD, GBPUSD, USDJPY), pre-IPO | Many: NVDA, TSLA, GOOGL, META, SAMSUNG, SKHYNIX, XAU, XAG, CL, NATGAS, SP500, QQQ, FX | **None** (SOL, BTC, ETH, HYPE, ZEC) |
| Base taker / maker | 3.5 bps / 0.5 bps (FX 1/10 of that) | 4.0 bps / 1.5 bps (tier 1) | Docs 6 bps / -0.25 bps rebate. Live API reports 2 bps on SOL-PERP |
| Revenue hook | **Flight builder code.** Builder sets bps at registration, added on top of the base fee. Referral 20%/10% of fees | **Builder code.** User signs `approve_builder_code` with a max rate, then `builder_code` + `fee_rate` go on each order. Affiliates up to 40% | **Builder codes** in-program, capped at 1% of notional. Gated by the `BuilderCodes` feature bit. Referral 10–20% |
| Geo (ToS) | US, Canada, UK barred. KR and NL not named | US barred and IP-blocked. KR and NL not named | US barred (perps), UK and Canada barred. KR and NL not named |
| Paper pricing | Public REST orderbook and WS `l2Book` | Public REST `/book` (10 levels) and WS | Public DLOB `/l2` (up to 100 levels, includes vAMM) |
| Difficulty | **M** | **M** (no official TS SDK, own signer guard needed) | **M–L** (USDT, keeper-filled async orders, few markets) |
| Main blockers | Guard exception for the Ember Approve on withdraw. Onboarding activation | Agent key can withdraw. Need a JSON-message guard. Closed-beta caps | USDT funding, 5 crypto-only markets, BuilderCodes bit state unknown, ToS §11(i) |

Recommendation: start with **Phoenix**. It has the closest signing model to what we already run (Privy `signTransaction` with a program allowlist), the broadest non-crypto catalog, an in-protocol builder fee, and a trade-only delegate. Add **Pacifica** second for best-execution comparison: 53 symbols overlap with Phoenix, including NVDA, TSLA, GOOGL, META, QQQ, EURUSD and USDJPY. Treat **Velocity** as low priority until it lists more markets and its volume grows.

Symbols tradable on both Phoenix and Pacifica (live, 2026-12-02): AAVE, ADA, ANT, ARB, AVAX, BNB, BP, BTC, CHIP, COPPER, CRCL, CRV, DOGE, ENA, ETH, EURUSD, FARTCOIN, GOOGL, HOOD, HYPE, JUP, LINK, LIT, LTC, MEGA, META, MON, MSTR, MU, NEAR, NVDA, PLTR, PONS, PUMP, QQQ, SNDK, SOL, SPCX, SUI, TAO, TSLA, UNI, USDJPY, VIRTUAL, VVV, WLD, XPL, XRP, ZEC, ZRO, kBONK, kPEPE, kSHIB. Some markets have the same underlying under different names and need a mapping table: GOLD ↔ XAU, SILVER ↔ XAG, WTIOIL ↔ CL, SKHY ↔ SKHYNIX. SPY (Phoenix, underlying US500) and SP500 (Pacifica) are related but are different contracts, so check before treating them as one. SOL, BTC, ETH, HYPE and ZEC are listed on all three venues.

---

## 1. Phoenix (Rise SDK)

### 1.1 Status, SDK, limits
- **Mainnet is live.** `GET https://perp-api.phoenix.trade/v1/view/exchange/markets` returned 115 markets, all `active`, on 2026-12-02 (live). REST base is `https://perp-api.phoenix.trade` and WebSocket is `wss://perp-api.phoenix.trade/v1/ws`. Source: https://docs.phoenix.trade/api/index.md
- **SDK:** Rise. TypeScript package `@ellipsis-labs/rise` and Rust crate `phoenix-rise`. Repo: https://github.com/Ellipsis-Labs/rise-public. Source: https://docs.phoenix.trade/sdk/rise.md
  - npm reports version **0.11.1**, last modified 2026-12-01. Dependencies include `@solana/kit ^8.4` and zod (npm, live).
  - The SDK covers HTTP route clients, the exchange metadata cache, instruction builders, order packets, WS adapters, trader-state stores and margin math.
- **Rate limits:** thresholds are not published. A 429 response carries `Retry-After`. Authenticated (JWT) traffic gets higher limits. Phoenix recommends WS for live data. Source: https://docs.phoenix.trade/api/index.md, https://docs.phoenix.trade/sdk/ws-api-best-practices.md
- **API key:** none needed for public reads. Optional JWT auth comes from a wallet-signed nonce (`GET /v1/auth/nonce` then `POST /v1/auth/login/wallet`, or a signed memo-tx challenge). Access tokens last 15 minutes and refresh tokens 7 days. Auth is required only for referral-code onboarding and notifications. There is also a **Privy login route**, `POST /v1/auth/login/privy`. Source: https://docs.phoenix.trade/sdk/auth.md, https://docs.phoenix.trade/llms.txt

### 1.2 Order model and Privy fit
- Orders are **on-chain Solana instructions** (`PlaceMarketOrder`, `PlaceLimitOrder`, `CancelAll`, and others) that the SDK builds. "Your app still signs and sends the transaction with the correct authority, position authority, delegated wallet, or fee payer." Source: https://docs.phoenix.trade/sdk/orders.md
  - TS: `client.orderPackets.buildMarketOrderPacket({symbol, side, baseUnits})` then `client.ixs.buildPlaceMarketOrder({authority, symbol, orderPacket, traderPdaIndex, traderSubaccountIndex})`.
  - The REST API also has server-side transaction builders, e.g. `POST /v1/ix/place-isolated-market-order`. Source: https://docs.phoenix.trade/api/trader/build-isolated-market-order-transaction.md
- **Delegated trading key:** each trader account has an `authority` and a `position_authority`. The position authority "can sign trading actions like placing orders, cancelling orders, and managing stop losses". It "cannot withdraw collateral from Phoenix and cannot call authority-only account management instructions such as `WithdrawFunds`, `DepositFunds`, or `DelegateTrader`." The authority sets it with the `DelegateTrader` instruction (`client.ixs.buildDelegateTrader`). The docs suggest a Privy wallet as the position authority. Source: https://docs.phoenix.trade/phoenix/collateral-and-accounts/accounts.md, https://docs.phoenix.trade/sdk/accounts.md
- **How Privy fits:** this is the same pattern as today. The adapter builds a v0 transaction with the user's Privy wallet as fee payer and authority, `assertSolanaTxSafe` checks it, and Privy `signTransaction` signs it before we submit over RPC. Since the user's wallet is already a Privy server-signable wallet, no `position_authority` delegation is needed. Delegation becomes useful later if we want a trade-only server key that cannot withdraw, as defense in depth.

### 1.3 Program IDs to allowlist
From the `@ellipsis-labs/rise@0.11.1` package constants. Only Ember appears in the docs, so treat the others as **unverified** until checked on-chain.
- Phoenix (Eternal) perps program: `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` (SDK constant `PHOENIX_PROGRAM_ADDRESS`)
- Ember (USDC ↔ Phoenix USDC wrapper): `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy`. Documented at https://docs.phoenix.trade/phoenix/collateral-and-accounts/collateral.md
- Flight (builder-code router): `F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W` (SDK constant)
- Hawkeye (read/CPI helper, documented): `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj`. Not needed for normal trading. Source: https://docs.phoenix.trade/sdk/on-chain-programs.md
- Standard programs: ATA, SPL Token, ComputeBudget, System.
- Mints: wallet USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` and Phoenix USDC `PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A`. Source: collateral page above. The live `/v1/view/exchange/keys` returns `canonicalMint` = PhUsd….

**solanaGuard impact**
- **Deposit:** `buildDepositIxs` returns three instructions: (1) create the Phoenix-token ATA, (2) Ember convert USDC → Phoenix USDC, (3) Phoenix `DepositFunds`. None of them is a top-level Token Transfer or Approve, so the current guard passes it once the programs are allowlisted. Source: https://docs.phoenix.trade/sdk/collateral.md
- **Withdraw:** `buildWithdrawIxs` returns five instructions, and step 2 is "**Approve** Ember to spend Phoenix canonical tokens". That is a top-level SPL Token `Approve`, which the guard denies. Options:
  1. Add a narrow guard exception that allows `Approve` only when the delegate is the Ember PDA, the source is the user's PhUSD ATA, and the amount equals the withdraw amount.
  2. Leave withdrawals to the user in the Phoenix app.
- **Placing and cancelling orders:** Phoenix and Flight instructions only. No guard conflict.

### 1.4 Collateral and funding
- PnL, funding and fees settle in USDC. Native SOL and cbBTC count as discounted collateral. Source: https://docs.phoenix.trade/phoenix/collateral-and-accounts/collateral.md
- **Account creation (onboarding):** a trader account is a PDA derived from (authority, `portfolio_index`, `subaccount_index`) and must be registered and activated before trading. Source: https://docs.phoenix.trade/sdk/register.md
  - With a referral code: `POST /v1/referral/activate-tx`. Needs JWT auth and the user's signature.
  - Without a referral code: `POST /v1/exchange/build-register-ixs`, sign with **our** fee payer, then `POST /v1/exchange/send-register-ixs`. The Phoenix onboarder co-signs, and the trader authority does not need to sign.
  - Flight onboarding: one on-chain instruction signed by the builder's onboarding key. "Each builder starts with a default allowance of Flight onboardings." Source: https://docs.phoenix.trade/builder-codes.md
  - The cross account holds up to 128 positions. Isolated subaccounts use `subaccount_index > 0`. Source: accounts page.
- **Minimum deposit:** no USDC minimum is documented. The app minimum is 0.01 SOL for native SOL.
- **Withdrawals:** subject to a global withdrawal budget (2M USDC maximum, replenishing 450 USDC per slot) and a FIFO queue. The immediate USDC withdrawal fee is 0.50 USDC (mainnet parameters as of 2026-11-12). Source: collateral page.
- Phoenix recommends "a **dedicated embedded wallet** for each user who interacts with Phoenix" when using Flight. Source: https://docs.phoenix.trade/builder-codes.md

### 1.5 Endpoints mapped to RailAdapter

| Need | Endpoint / SDK | Notes |
|---|---|---|
| Market list (catalog) | `GET /v1/view/exchange/markets`. The SDK uses `client.exchange` | Live response includes `symbol`, `metadata.assetClass` (`crypto`, `equities`, `commodities`, or null for FX), `metadata.calendar` (market hours), `tickSize`, `baseLotsDecimals`, `takerFee`, `makerFee`, `leverageTiers`, `isolatedOnly`, `marketStatus` |
| Orderbook (quote / paper) | `GET /v1/view/orderbook/{symbol}`, or WS channel `l2Book` | Live: `{"slot":…, "symbol":"SOL", "bids":[[72.35,135.0],…]}` in UI units |
| Mark price | `GET /v1/market/{symbol}/mark-price`, `/v1/market/{symbol}/stats/latest` | Source: https://docs.phoenix.trade/llms.txt |
| Place market order | SDK `client.ixs.buildPlaceMarketOrder` (or Flight-wrapped), or REST `POST /v1/ix/place-isolated-market-order` | Orders are IOC-like market packets. Use the confirmed tx signature as the venue reference |
| Client order id | The order packet carries a 16-byte `clientOrderId` (SDK `normalizeClientOrderId`). Order history v2 returns `clientOrderId` | `GET /v1/traders/{trader_pubkey}/orders_v2` and `/v1/users/{user}/orders_v2`. Source: https://docs.phoenix.trade/api/trader/get-order-history-v2.md |
| Status | Solana RPC confirmation of the tx, then trades/orders v2 | A market order fills inside the tx (the matching engine is on-chain), so status is effectively synchronous |
| Positions | `GET /v1/users/{user_pubkey}/positions`, `GET /v1/trader/state/{authority}`, WS trader state | Source: llms.txt |
| Close / reduce-only | Market order with the `isReduceOnly` flag (SDK `OrderFlags.ReduceOnly`), or a position conditional order with `sizePercent: 100` | The reduce-only flag is in the SDK source. It is not in the docs prose, so **unverified** |

### 1.6 Markets, sizes, leverage, fees
- **Market count:** 115 live markets: 56 crypto, 52 equities (including the ETFs SPY, QQQ, TLT and SOXL), 4 commodities (GOLD, SILVER, COPPER, WTIOIL), and 3 FX with null asset class (EURUSD, GBPUSD, USDJPY). ANT (Anthropic per-share) is also listed. Live call.
- **Leverage:** commodities 20–25x (isolated), equities 5–20x (cross), ETFs 20x, FX 100x. Source: https://docs.phoenix.trade/phoenix/real-world-assets/market-specs.md
  - Real-world-asset perps follow market calendars and use closed-period price bounds and impact pricing. Source: https://docs.phoenix.trade/phoenix/real-world-assets/impact-pricing.md
- **Fees:** taker 3.5 bps and maker 0.5 bps. FX markets charge one tenth of that. Source: https://docs.phoenix.trade/phoenix/matching-engine/fees.md
- **Minimum order size:** not documented (**unverified**). Use `baseLotsDecimals` and `tickSize` from the market list.

### 1.7 Revenue
- **Flight builder codes:**
  1. Register at https://flight.phoenix.trade with an on-chain instruction that ties our builder authority to a Phoenix trader account. "Set your builder fee in basis points at registration. The fee is added on top of Phoenix's base exchange fees and is paid by the trader."
  2. Market-order fees are paid **directly** in the same transaction. Fees on resting, limit and conditional fills arrive as pending payments on T+1, which we claim with `buildAcceptEscrowRequest`.
  3. Flight support in Rise is "currently in beta".
  - No maximum fee is documented (**unverified**). Source: https://docs.phoenix.trade/builder-codes.md
- **Referral program:** 20% of direct referees' fees and 10% of second-tier fees, on the first $100M of volume per referee. Referees get a 10% discount. Generating a code needs $10k of lifetime volume. Source: https://docs.phoenix.trade/incentive-programs/referral-program.md
- Fee discounts for our users, or more onboardings, are arranged by contacting Phoenix on Discord. Source: builder-codes page.

### 1.8 Geo and ToS
- The Terms (last updated 2026-07-27; Solstice Technologies S. de RL., Panama) bar residents, citizens, located persons and companies of the **United States, Canada and the United Kingdom** (§2.2(a)), plus sanctioned territories.
  - **Korea and the Netherlands are not named.** They fall under catch-alls for jurisdictions that restrict derivatives (§2.2(e)) or where Phoenix does not offer the services (§2.2(f)).
  - The Terms do not ban trading for others in general. They prohibit acting on behalf of a Restricted Person (§2.3), and require you to have "authority to initiate all transactions conducted through such wallet" (§1.2). Bots must not impose "unreasonable load" (§4.1(i)).
  - Source: https://www.phoenix.trade/terms-of-service. This is a WebFetch summary, so have legal verify the exact wording.
- An Amsterdam server does not appear restricted, since the NL is not named (no IP-block statement found).

### 1.9 Difficulty: **M**
- **Easy parts:** the TS SDK matches our `@solana/kit` stack, the Privy `signTransaction` pattern is unchanged, fills are synchronous on-chain, public orderbook and mark price are available for paper mode, and the catalog is broad with asset-class metadata.
- **Work items:**
  1. Onboarding flow: register and activate, either through the no-referral builder path or Flight onboarding.
  2. Guard exception for Ember `Approve` on withdraw.
  3. Allowlist the Phoenix, Ember and Flight programs in both the Privy policy and `solanaGuard`.
  4. Builder registration.
  5. Sizing in base lots.
  6. Market-hours handling for RWA perps.
- **Risks:** the SDK is pre-1.0 (0.11.x) and moves fast, and Flight in Rise is beta.

---

## 2. Pacifica

### 2.1 Status, SDK, limits
- Launched in June 2025 and spans crypto, RWA and pre-IPO perps. Source: https://docs.pacifica.fi/pacifica/readme.md
  - The deposit docs still say **Closed Beta**: a $500k maximum account equity, and a withdrawal limit of $500k per 24h per account. Source: https://docs.pacifica.fi/trading-on-pacifica/deposits-and-withdrawals.md
- **Mainnet is live.** `GET https://api.pacifica.fi/api/v1/info` returned 81 instruments (80 perps and 1 spot) on 2026-12-02. WS is `wss://ws.pacifica.fi/ws` and testnet is `test-api.pacifica.fi`. Source: https://github.com/pacifica-fi/python-sdk/blob/main/common/constants.py
- **SDK:** the official one is the **Python SDK** (https://github.com/pacifica-fi/python-sdk). There is also an official-org MCP server, `@pacifica-fi/mcp-server` 0.2.1 (repo pacifica-fi/pacifica-mcp).
  - **There is no official TypeScript SDK.** npm has community packages such as `@blackcube/pacifica-sdk` 0.59.0, `pacifica.js`, `pacifica-js-sdk` and `pacifica-ts-sdk` (none verified).
  - We would write our own thin client. The signing scheme is simple. Source: https://docs.pacifica.fi/api-documentation/api.md
- **Rate limits:** credit-based over a 60-second rolling window. An unidentified IP gets 100 credits and an API Config Key gets 300; higher fee tiers get up to 30,000. A standard request costs 1 credit and a cancel 0.5. The limit is shared across an account's subaccounts. Exhausting it returns HTTP 429, and the remaining quota is in the `ratelimit` headers.
  - WS limits are 255 connections per IP and 500 subscriptions per connection.
  - Source: https://docs.pacifica.fi/api-documentation/api/rate-limits.md
- **API key:** none needed. An optional **API Config Key** (`PF-API-KEY` header; up to 5 per account; created by a signed request) raises rate limits only. Source: https://docs.pacifica.fi/api-documentation/api/rate-limits/api-config-keys.md
- **Gotcha:** GET requests that carry a body return CloudFront 403. Source: https://docs.pacifica.fi/api-documentation/api/api-faq/403-cloudfront.md

### 2.2 Order model and Privy fit
- **Off-chain signed messages.** Every POST is signed and GETs are not. Source: https://docs.pacifica.fi/api-documentation/api/signing/implementation.md
  - Build `{timestamp, expiry_window, type, data:{…}}`, sort keys recursively, serialize as compact JSON (`separators=(",",":")`), and sign the UTF-8 bytes with **Ed25519 using the Solana wallet key**.
  - The request body is `{account, agent_wallet, signature(base58), timestamp, expiry_window, ...operation fields}`.
  - `expiry_window` defaults to 30 seconds.
- **Agent wallets (API agent keys):** an Ed25519 keypair bound with a signed `bind_agent_wallet` message. The agent signs requests and adds `agent_wallet: <pubkey>`. Source: https://docs.pacifica.fi/api-documentation/api/signing/api-agent-keys.md, https://github.com/pacifica-fi/python-sdk/blob/main/rest/api_agent_keys.py
  - **An agent can sign withdrawals.** The request-withdrawal example includes `agent_wallet`, and the changelog says 2FA proofs on withdrawal "apply to agent wallets too". The agent is therefore **not trade-only**. Source: https://docs.pacifica.fi/api-documentation/api/rest-api/account/request-withdrawal.md, https://docs.pacifica.fi/api-documentation/changelog.md
  - The withdrawal request has no destination field, so funds appear to return to the account's own wallet. This is inferred and **unverified**.
- **How Privy fits:**
  - **Option A (simplest):** sign every request with the user's Privy wallet through Privy Solana `signMessage` over the exact UTF-8 bytes, then base58-encode the signature. This needs no on-chain transaction, so the Privy program allowlist does not apply at all.
    - We would need a **new guard for messages**: parse the JSON and allowlist `type` ∈ {`create_market_order`, `create_order`, `cancel_order`, `cancel_all_orders`, `set_position_tpsl`, `update_leverage`, `update_margin_mode`, `approve_builder_code`}.
    - It must refuse `withdraw`, `bind_agent_wallet`, `transfer_funds`, `create_api_key` and the `2fa` types unless a user-initiated flow allows them.
    - Also check that the Privy policy engine can constrain `signMessage`. That is **unverified**: Privy policies mainly target transactions.
  - **Option B:** bind one server-held agent key per user, using a one-time Privy `signMessage` of `bind_agent_wallet`. Because the agent can withdraw (to the owner), this adds little security over Option A and adds key management. Not recommended.
  - Pacifica's own app migrated to Privy wallets. Source: https://docs.pacifica.fi/support/recover-assets-after-reown-to-privy-migration.md

### 2.3 Program IDs and guard
- Deposit program `PCFA5iYgmqK6MqPhWNKg7Yv7auX7VZ4Cx7T1eJyrAMH`, central state `9Gdmhq4Gv1LnNMp7aiS1HSVd7pNnXNMsbuXALCQRmGjY`, USDC vault/bridge `72R843XwZxqWhsJceARQQTTbYtWy6Zw9et2YV4FpRHTa`. Source: https://github.com/pacifica-fi/python-sdk/blob/main/rest/deposit.py, https://docs.pacifica.fi/trading-on-pacifica/fund-security.md
- The deposit is **one** Anchor instruction (`global:deposit`, u64 amount with 6 decimals) to the PCFA program. The SPL transfer happens by CPI, so the current guard passes it once PCFA is allowlisted. The ATA must already exist.
- Withdrawals, orders, leverage and subaccounts are all off-chain signed messages, so there are no on-chain guard conflicts.
- Custody: a hot wallet run by the matching engine, refilled from a Squads multisig cold vault under programmatic spending limits. Source: fund-security page.

### 2.4 Collateral and funding
- USDC, with a **$10 minimum deposit**. Fees are network gas only. Withdrawals have a $1 minimum and a $1 fee. Spot assets can also be deposited as collateral, capped at $50k per asset per day. Source: https://docs.pacifica.fi/trading-on-pacifica/deposits-and-withdrawals.md
- An account is the wallet itself, so no account-creation transaction is needed. Subaccounts are created by a signed `subaccount_initiate`/`subaccount_confirm` pair. Source: https://docs.pacifica.fi/api-documentation/api/rest-api/subaccounts/create-subaccount.md
- A Print or referral claim may require a deposit first ("In order to claim a referral code you must deposit"). Source: https://docs.pacifica.fi/programs/referral-and-affiliate-program.md

### 2.5 Endpoints mapped to RailAdapter

| Need | Endpoint | Notes |
|---|---|---|
| Market list | `GET /api/v1/info` | `symbol`, `tick_size`, `lot_size`, `max_leverage`, `min_order_size` (USD), `max_order_size`, `instrument_type`, `isolated_only`, funding. **No asset-class field**, so classify by our own mapping. Source: https://docs.pacifica.fi/api-documentation/api/rest-api/markets/get-market-info.md |
| Orderbook | `GET /api/v1/book?symbol=SOL&agg_level=1` | **Only up to 10 levels per side.** WS `orderbook` and `bbo` subscriptions exist. Live call returned the SOL book. Source: https://docs.pacifica.fi/api-documentation/api/rest-api/markets/get-orderbook.md |
| Mark / prices | `GET /api/v1/info/prices` (per docs "Get Prices") and WS `prices` | Source: https://docs.pacifica.fi/llms.txt |
| Market order | `POST /api/v1/orders/create_market`, type `create_market_order` | Fields: `symbol`, `amount` (base), `side` (`bid`/`ask`), `slippage_percent`, `reduce_only`, `client_order_id` (UUID), optional TP/SL, `builder_code`, `fee_rate`. Returns `{order_id}`. Source: https://docs.pacifica.fi/api-documentation/api/rest-api/orders/create-market-order.md |
| Status | `GET /api/v1/orders/history_by_id?order_id=` (rows include `client_order_id`, `order_status`, `filled_amount`); `GET /api/v1/orders` (open); WS `account_order_updates` | Lookup **by** client order id is not documented, only by `order_id`. Store the returned `order_id`. Source: https://docs.pacifica.fi/api-documentation/api/rest-api/orders/get-order-history-by-id.md |
| Positions | `GET /api/v1/positions?account=`; WS `account_positions` | Source: https://docs.pacifica.fi/api-documentation/api/rest-api/account/get-positions.md |
| Close | Market order with `reduce_only: true`; `cancel_all_orders` | |

### 2.6 Markets, sizes, leverage, fees
- **Market count:** 80 perps, live. Non-crypto perps include:
  - Equities: NVDA, TSLA, GOOGL, META, PLTR, HOOD, CRCL, MSTR, MU, SNDK, **SAMSUNG**, **SKHYNIX**
  - Pre-IPO and newer listings: ANT, SPCX
  - Indices and ETFs: SP500, QQQ, URNM
  - Metals, energy and gold proxies: XAU, XAG, PLATINUM, COPPER, CL (oil), NATGAS, PAXG
  - FX: EURUSD, USDJPY
  - Thematic: CHIP, DRAM
  - Source: live `/api/v1/info`; https://docs.pacifica.fi/trading-on-pacifica/contract-specifications/market-specifications.md
- **Minimum order:** `min_order_size` is "10" for every market, i.e. $10 notional (live).
- **Maximum leverage:** BTC, ETH and FX 50x; most other markets 3–20x (live).
- **Fees:** tier 1 (base) is taker 4.0 bps and maker 1.5 bps. VIP3 reaches taker 2.8 bps and maker 0. Source: https://docs.pacifica.fi/trading-on-pacifica/trading-fees.md

### 2.7 Revenue
- **Builder Program:**
  1. The user signs `approve_builder_code {builder_code, max_fee_rate}` and posts it to `POST /api/v1/account/builder_codes/approve`.
  2. Each order then carries `builder_code`, plus an optional `fee_rate` inside the signed `data` (0 ≤ rate ≤ the user's max).
  3. The builder sets the default rate with `update_builder_code_fee_rate`.
  - Reporting endpoints: `/api/v1/builder/overview`, `/api/v1/builder/trades` and `/api/v1/leaderboard/builder_code`.
  - Onboarding is by contacting ops@pacifica.fi or Discord.
  - No hard cap is documented. The examples use 0.001 (10 bps) as a user maximum.
  - Source: https://docs.pacifica.fi/programs/builder-program.md
- **Affiliates:** up to 40% fee share, by selective approval. Regular referrals pay points (10%). Source: https://docs.pacifica.fi/programs/referral-and-affiliate-program.md

### 2.8 Geo and ToS
- "Access to Trading on Pacifica is strictly prohibited for individuals or entities residing in, incorporated in, or operating from, but not limited to, the **United States**, Cuba, Crimea, Iran, Afghanistan, Syria, and North Korea… Access to trading functionality from IP addresses from any Restricted Jurisdiction is **programmatically restricted**." Source: https://docs.pacifica.fi/trading-on-pacifica/overview.md
- **Korea and the Netherlands are not listed.** Pacifica checks access by IP, so our Amsterdam server's IP is what Pacifica sees. That is fine for NL. Note that every user's orders would appear to come from Amsterdam.
- I could not find the full Terms of Use: pacifica.fi/terms URLs return 404. The rules on trading for others are **unverified**. Ask Pacifica during builder onboarding.

### 2.9 Difficulty: **M**
- **Easy parts:** plain REST/JSON, synchronous order ids, `client_order_id` support, $10 minimum, a broad RWA catalog, and no on-chain transaction except the deposit.
- **Work items:**
  1. Our own TS signer client with canonical JSON plus Ed25519. Write golden tests against the Python SDK.
  2. A **message guard** that replaces `solanaGuard` for this rail.
  3. A one-time builder-code approval signed by each user.
  4. Our own asset-class mapping.
  5. Only 10 book levels for paper fills, so a large notional must be capped or use the WS book.
- **Risks:**
  - Closed-beta caps.
  - Custody depends on the operator's hot and cold wallet.
  - A signing key (user or agent) can withdraw.
  - The matching engine is off-chain.

---

## 3. Velocity

### 3.1 Status, SDK, limits
- A fork of Drift v2 (SDK v2.163.0-beta.0) with a new program deployment. The program is **not open source yet**. The OtterSec post-fork audit found 154 issues, none critical, and all highs are fixed. Source: https://docs.velocity.exchange/protocol.md, https://docs.velocity.exchange/developers/migrate-from-drift.md
- **Mainnet is live.**
  - `GET https://data.velocity.exchange/stats/markets` (live) lists only **5 perps** (SOL-PERP, BTC-PERP, ETH-PERP, HYPE-PERP, ZEC-PERP) and 5 spot collateral markets (USDT, SOL, wBTC, wETH, ZEC).
  - SOL-PERP 24h quote volume was about **$5,980** (live), which is very thin.
  - The live `/l2` showed SOL-PERP liquidity mainly from the vAMM.
- **SDK:** `@velocity-exchange/sdk`. npm reports **0.27.0**, while the docs page still says 0.20.0. There is no Python SDK, and the Rust `velocity-rs` is source-only. Source: https://docs.velocity.exchange/developers.md
- **Read surfaces:**
  - DLOB server `https://dlob.velocity.exchange`: `/l2`, `/batchL2`, `/l3`, `/auctionParams` and WS. Source: https://docs.velocity.exchange/developers/ecosystem-builders/orderbook-and-ws.md
  - Data API `https://data.velocity.exchange`: history, `/stats/markets`, and an OpenAPI spec. Source: https://docs.velocity.exchange/developers/data-api.md
  - The Data API's server-side `POST /tx/*` builders are marked BETA, for test use only.
  - The DLOB "is to be removed" in favor of a CLOB market account, so this feed will change.
- **Rate limits:** not documented. "Treat that as undocumented rather than unlimited." No API key exists. Source: data-api page.

### 3.2 Order model and Privy fit
- **On-chain path:** `placePerpOrder` / `getPlacePerpOrderIx`. A market order opens a **Dutch auction** (JIT makers, DLOB and vAMM compete) and is **filled by keepers**, so a fill is **asynchronous**: a confirmed placement is not a fill. Source: https://docs.velocity.exchange/developers/velocity-sdk/orders.md, https://docs.velocity.exchange/protocol/trading/how-fills-work.md
- **Swift path:** the taker signs a borsh message off-chain (`signSignedMsgOrderParamsMessage`) and POSTs `{message, signature, taker_authority, signing_authority?}` to `https://swift.velocity.exchange/orders`. Keepers then land it on-chain. There is no transaction fee for the taker. Source: https://docs.velocity.exchange/developers/velocity-sdk/swift.md
- **Delegate:** "can place, modify and cancel orders, deposit, and swap… It cannot withdraw, borrow, close the account, or change any of the account's settings." It is set per subaccount with `updateUserDelegate`. Source: https://docs.velocity.exchange/protocol/getting-started/delegated-accounts.md, https://docs.velocity.exchange/developers/velocity-sdk/users.md
- **How Privy fits:** use Privy `signTransaction` for on-chain orders and deposits, or Privy `signMessage` for Swift. The SDK's `VelocityClient` expects an Anchor-style `Wallet`, so we need a Privy-backed wallet shim, or we build instructions with `get*Ix` and sign through our own path.
  - The SDK uses `@solana/web3.js` (legacy), not `@solana/kit` (inferred from the docs examples).

### 3.3 Program IDs and guard
- Velocity program: `vELoC1audYbSYVRXn1vPaV8Axoa9oU6BYmNGZZBDZ1P`. It is the same ID on devnet and mainnet.
- Oracle receiver: `G6EoTTTgpkNBtVXo96EQp2m6uwwVh2Kt6YidjkmQqoha`. Pyth Lazer: `pytd2yyk641x7ak7mkaasSJVXh6YYZnC7wTmtgAyxPt`. JIT proxy: `J1TPRoXCtGuMcWiWFE6RB9eZU8U35PBMETCwNQLCNPhQ`. Source: https://docs.velocity.exchange/developers/concepts/program-vault-addresses.md
- **Quote mint is USDT on mainnet** (`config.QUOTE_MINT_ADDRESS`). Users holding USDC must swap first, for example through our Jupiter rail.
- **Guard:**
  - A USDT deposit is a Velocity `deposit` instruction that transfers by CPI, so it passes.
  - SOL deposits go through wrapped SOL in the Drift lineage: a System Transfer plus SyncNative, which the guard **denies**. This is **unverified** for Velocity.
  - Orders may include oracle-update instructions; allowlist the oracle receiver and Pyth Lazer if they appear (**unverified**).
  - Builder-code setup needs `initializeRevenueShareEscrow` and `changeApprovedBuilder`, both Velocity program instructions.

### 3.4 Collateral and funding
- Every deposit is lendable and earns interest. A withdrawal past the account's balance becomes a borrow. Withdrawals are subject to the margin check and a per-market withdrawal circuit breaker. Source: https://docs.velocity.exchange/protocol.md, https://docs.velocity.exchange/developers/velocity-sdk/deposits-withdrawals.md
- A user account (subaccount PDA) must be created with `initializeUserAccount`, which costs rent. Cross-margin applies only within a subaccount. Source: https://docs.velocity.exchange/developers/velocity-sdk/users.md
- The live `/stats/markets` shows the USDT spot market with `limits.withdraw.max: 9500` (meaning **unverified**; possibly a per-window cap). The minimum deposit is not documented.

### 3.5 Endpoints mapped to RailAdapter

| Need | Endpoint / SDK |
|---|---|
| Market list | `GET data.velocity.exchange/stats/markets`: `symbol`, `marketIndex`, `marketType`, `limits.leverage`, `limits.amount.min` (SOL-PERP 0.01), `fees.maker/taker`, `oraclePrice`, `markPrice` |
| Orderbook | `GET dlob.velocity.exchange/l2?marketName=SOL-PERP&depth=100&includeIndicative=true`. Prices are integers (1e6 precision) and sizes are base precision (1e9). Indicative and vAMM sources are tagged. `/auctionParams` returns server-derived auction parameters |
| Market order | SDK `placePerpOrder(getMarketOrderParams({…}))` or Swift POST |
| Client order id | `userOrderId` exists (`modifyOrderByUserOrderId`). In Drift it is a **u8 (1–255) per subaccount**, which is weak for reconciliation (**unverified for Velocity**). Prefer the on-chain `orderId` from events, or the Data API `/user/{accountId}/orders/…` |
| Status / fills | `EventSubscriber` (OrderActionRecord) or Data API `/user/{accountId}/trades` |
| Positions | SDK `getUser().getPerpPosition`, or read the user account over RPC |
| Close | `reduceOnly: true` market order, or the SDK `closePosition` (Drift lineage, **unverified**) |

### 3.6 Markets and fees
- **Markets:** 5 crypto perps only (live). SOL-PERP allows up to 20x with a minimum of 0.01 SOL (live). **No stocks, commodities, FX or indices.**
- **Fees are inconsistent across the docs:**
  - The intro page says taker 4 bps.
  - The fees page says Regular tier 6 bps taker with a 0.25 bps maker rebate, and "admin-settable".
  - Live `/stats/markets` shows SOL-PERP taker 0.0002 (2 bps) and maker -0.000025.
  - Read live values; never hard-code them. Source: https://docs.velocity.exchange/protocol/trading/trading-fees.md

### 3.7 Revenue
- **Builder codes are in-program:**
  - The builder creates a `RevenueShareAccount`. Each user creates a `RevenueShareEscrow` and approves the builder with `maxFeeTenthBps`.
  - Orders carry `builderIdx` and `builderFeeTenthBps`. The fee is on top of the taker fee and **capped at 1% of notional**.
  - Fees settle through `settlePnl` or the permissionless `settleRevenueShare`.
  - The fee is **waived** if the taker is below initial margin at fill time.
  - The whole rail, including referrals, is inert unless the `State.featureBitFlags` `BuilderCodes` bit is set. Its current state is **unverified**: read `State` before building.
  - Source: https://docs.velocity.exchange/developers/builder-codes.md
- **Referrals:** 10% (Standard) or 20% (Accelerated) of the referee's taker fee, with a 5% discount for the referee. They apply only to wallets that have never created a Velocity subaccount. Source: https://docs.velocity.exchange/protocol/referrals.md

### 3.8 Geo and ToS
- The Terms of Use (July 2026; "Velocity Protocol", no registered entity; Panama law; Singapore arbitration) say:
  - **No US person** may enter perpetual contracts.
  - The UK, Canada, sanctioned and FATF high-risk jurisdictions are restricted. **Korea and the NL are not named.**
  - Using a VPN to get around the restrictions is prohibited.
  - §7.6 bans robots and "automated means or interface not provided by us".
  - §11(i) bans using the services "for any commercial purpose or for the benefit of any third party". That language sits awkwardly with server-side trading for users, even though builder codes exist. **Get written confirmation from Velocity.**
  - Source: https://docs.velocity.exchange/protocol/legal-and-regulations/terms-of-use (WebFetch summary)

### 3.9 Difficulty: **M–L**
- **Blockers:**
  - Only 5 crypto perps, so it adds nothing for stock or commodity baskets.
  - Very low volume.
  - Users would need to hold or swap into USDT.
  - Fills are async through keepers and auctions, so the adapter needs polling, auction parameters and timeouts.
  - The SDK is web3.js-legacy and Anchor-wallet based.
  - The builder-code bit state is unknown.
  - ToS §11(i).

---

## 4. Cross-cutting notes for our backend

1. **Paper mode:** all three venues expose public mainnet orderbooks without auth, so `quote()` can walk the book as `walkBook` does today.
   - Phoenix: full L2 over REST and WS.
   - Pacifica: 10 levels over REST; use WS for depth.
   - Velocity: up to 100 levels, including vAMM depth.
   - Latency from Amsterdam is fine for REST polling. Prefer one shared WS per venue.
2. **Signer abstraction:** add a `SolanaMessageSigner` (`signMessage(bytes)`, backed by Privy) next to `SolanaTxSigner` for Pacifica and Velocity Swift. Add a `assertPacificaMessageSafe` policy, the counterpart of `assertSolanaTxSafe`, that allowlists operation `type`s.
3. **Guard and allowlist changes:**
   - Phoenix: add `EtrnLz…`, `EMBER…` and `F1ight…`, plus a narrow Ember-Approve exception if we support withdrawals.
   - Pacifica: add `PCFA5i…` for deposits only.
   - Velocity: add `vELoC1…` and possibly the oracle programs.
4. **Catalog sync:** Phoenix gives `assetClass` plus a trading calendar. Pacifica and Velocity need a manual symbol → asset-class map. Build a canonical id (e.g. `NVDA-PERP`) with per-venue symbol aliases (GOLD/XAU, SILVER/XAG, WTIOIL/CL, SKHY/SKHYNIX).
5. **Reconciliation:**
   - Phoenix: 16-byte `clientOrderId`, deterministic like `cloidFor`, plus the tx signature.
   - Pacifica: UUID `client_order_id`, but lookup is by returned `order_id`.
   - Velocity: on-chain order id or events. Its `userOrderId` is too small for a global id.
6. **Korea:** none of the three ToS names South Korea. Korean-law exposure for Korean residents trading offshore derivatives, and for our brokerage-like role, is a separate legal question outside this report.
