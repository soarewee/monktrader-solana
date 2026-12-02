# Solana spot and prediction venues: Backpack Exchange, Jupiter Swap, Raydium Trade API, Jupiter Prediction

Research date: 2026-12-02. Researcher ran from a Korean IP (`ipinfo.io/country` = KR). Live probes are marked **(observed 2026-12-02)**. Claims not confirmed in official docs or by a live call are marked **unverified**.

Scope: how each venue fits our `RailAdapter` pipeline (`quote → buildTx → simulateFill | submit → status → positions → markPrice → closeAll`) under Privy server signing (`signTransaction` only), the Privy program allowlist (`SOLANA_BASE_PROGRAMS`, `apps/backend/src/privy/policies.ts`) and the pre-sign guard (`apps/backend/src/signers/solanaGuard.ts`: fee payer must be the user, and top-level System Transfer/Assign plus Token Transfer/Approve/SetAuthority/CloseAccount are refused).

---

## Summary table

| | Backpack Exchange | Jupiter Swap (integrated) | Raydium Trade API | Jupiter Prediction (integrated, beta) |
|---|---|---|---|---|
| Venue type | Centralized exchange (custodial order book + broker RFQ for stocks) | Non-custodial meta-aggregator | Non-custodial DEX router (Raydium pools only) | Non-custodial on Solana; keeper fills on Polymarket; Forecast is native |
| Signing model | Ed25519 **API key** request signing on an exchange account. No wallet-signed or on-chain trading path | User wallet signs a base64 tx | User wallet signs a base64 tx | User wallet signs a base64 tx (Jupiter co-signer pre-signed) |
| Fits Privy server signing? | **No.** Needs per-user exchange account + KYC + stored API keys | Yes (live today) | Yes. Add 1 program (`routeUGWg…`) to the allowlist | Yes (live today) |
| KYC / account | Yes. Deposit address requires approved KYC | No | No | No |
| Catalog coverage | 89 spot (4 listed stock books), 104 perps, 1,215 securities via RFQ. No xStocks | Everything Metis/RFQ can route. xStocks, Ondo, Backpack-issued stock tokens | Raydium pools only. TSLAx, NVDAx, SPCX, Backpack TSLA all quoted | Polymarket (default), Kalshi legacy (sell/claim only), Forecast (`bisonfi`) |
| Quote for paper | Public depth/ticker/`stockIndicativeQuote`, no key | `/swap/v2/order` without taker, keyless 0.5 RPS or keyed | `/compute/swap-base-in`, no key, 120 req/min/IP | `/orderbook`, `/markets`; `POST /orders` blocked from KR |
| Revenue hook | API Broker Program: 20–50% fee rebate, `X-BROKER-ID` header, invitation only | `/order`: referral 50–255 bps, Jupiter keeps 20%. `/build`: any `platformFeeBps`, Jupiter keeps 0 | Documented `referrer` = 1% to a wallet, **not observed working** via API | None documented. Jupiter charges itself a 2% builder fee |
| Geo | Global entity; Backpack Securities not in US/UK/UAE/JP or on Backpack EU (NL users go to EU entity). KR not listed as excluded | No swap geo-block documented | No API geo-block observed (KR worked). UI ToS **unverified** | Docs: US + KR IPs blocked. Code (PR #982): buys only, US/KR/AU. ToS forbids VPN circumvention |
| Difficulty | **L** (legal and custody, not code) | S (deltas only) | S–M | S (deltas only) |
| Main blockers | Custody and KYC model, ToS on third-party trading, Korean VASP rules | Gasless fee-payer vs guard; fee leakage on `/order` | Little user benefit over Jupiter; referrer unproven | Region (KR users), fee model change, no integrator fee |

**Recommendations in one line each**

- **Backpack Exchange:** do not integrate as a trading rail. Use Backpack's public API as an **issuer registry** (official Solana mint per stock, `GET /api/v1/assets`) and as a **reference price** source. Trade Backpack-issued stock tokens non-custodially through Jupiter or Raydium.
- **Jupiter Swap:** move live trading from `/order` to **`/build`**. It has the same Metis-only routing we already force, no Jupiter platform fee, and a 100% integrator fee. Also fix the gasless fee-payer edge case and update two stale gotchas.
- **Raydium:** worth adding as a cheap second **quote** source. Make it a live rail only if a Raydium sponsorship deal makes it pay. It wins on some pairs by a few bps, but only because Jupiter `/order` charges 10 bps.
- **Jupiter Prediction:** replace the Kalshi-style fee fallback (Polymarket trades now carry a 2% Jupiter builder fee). Confirm the legal position on serving Korean users through the Amsterdam server.

---

## 1. Backpack Exchange

### 1.1 Status, API maturity, SDK, rate limits, keys

- REST `https://api.backpack.exchange/`, WebSocket `wss://ws.backpack.exchange/`. Requests that change state are signed with an **Ed25519 keypair** using the headers `X-API-Key` (base64 public key), `X-Signature`, `X-Timestamp`, `X-Window` (default 5,000 ms, max 600,000). The signing string is `instruction=<name>&<sorted params>&timestamp=…&window=…`. Source: https://docs.backpack.exchange/
- Rate limits, documented 2026-11-28: 1,000 request-weight per minute **per account**, shared by all API keys and subaccounts. `POST /api/v1/rfq` has weight 4. Each IP gets 2,000 requests/min. Order, fill and trade history is limited to 60 requests per 2 minutes per IP. Source: https://docs.backpack.exchange/ (Changelog 2026-11-28, Rate limits)
- The docs are active, with changelog entries on 2026-12-02, 11-28 and 11-12. Source: https://docs.backpack.exchange/
- **Official SDK: Rust only** (`backpack-exchange/bpx-api-client`, "Official API clients for Backpack Exchange", pushed 2026-11-26). https://github.com/backpack-exchange/bpx-api-client. For TypeScript there are only community clients (`bpx-api-client` by 0xprobe on npm, `@cks-systems/backpack-client`) and CCXT (`ts/src/backpack.ts` exists in ccxt/ccxt).
- Public market data needs no key **(observed 2026-12-02 from KR)**. `GET /api/v1/markets` returned 193 markets (89 SPOT, 104 PERP). `GET /api/v1/securities` returned 1,215 securities. `GET /api/v1/depth?symbol=MU.US_USDC` and `GET /api/v1/stockIndicativeQuote?symbol=TSLA.US&side=Bid&quantity=1` both returned data. The indicative quote was `price 422.07`, session `US_EQUITIES_PRE_MARKET`.

### 1.2 Order model: custodial CEX, confirmed

- Trading means placing orders against an **exchange account balance**: `POST /api/v1/order` (instruction `orderExecute`), `POST /api/v1/orders` (batch), RFQ `POST /api/v1/rfq`, `/rfq/accept`, `/rfq/cancel`. Funds must first be deposited to a Backpack deposit address. Source: https://docs.backpack.exchange/
- **KYC is required.** The deposit-address endpoint "Requires approved KYC, crypto deposits to be enabled for the account". Backpack Securities "uses the same account verification process as the rest of Backpack" and requires a one-time user agreement before the first stock order. Sources: https://docs.backpack.exchange/ (Get deposit address), https://support.backpack.exchange/backpack-securities/eligibility-and-access
- **No self-custody or wallet-signed trading path.** The docs have no on-chain order flow. The Ed25519 key is an API credential registered to an exchange account, not a wallet signature over a Solana transaction. Backpack Wallet is a separate self-custody product with its own terms (https://support.backpack.exchange/legal/backpack-wallet/terms-and-conditions). A trick of registering the user's Privy Solana pubkey as a Backpack API key and signing request strings through Privy is **unverified, unsupported, and blocked by our own Privy policy anyway**, which allows `signTransaction` only.
- Stocks: tokenized stocks trade through **RFQ with the exchange broker** while market sessions are open, using symbols like `AAPL.US_USDC_RFQ` (`marketType=RFQ`; the public call returned `[]` from KR). A few listed stocks also have spot books (`SPCX.US_USDC`, `MU.US_USDC`, `SNDK.US_USDC`, `SKHY.US_USDC`) **(observed)**. Broker quotes use deferred settlement. Session quantity rules apply: e.g. AAPL allows fractional 0.01 min only in the regular session and whole shares pre-market, post-market and overnight **(observed in `/api/v1/securities`)**. Source: https://docs.backpack.exchange/ (Stock Trading, RFQ Lifecycle)

**What integrating it would mean for us**

1. **Per-user model.** Each user opens and KYCs their own Backpack account, creates an API key, and hands it to us. We would store a credential that can trade, and possibly withdraw, a custodial balance. Withdrawal through the API needs 2FA **unless** the destination is in the address book with 2FA disabled, and internal subaccount transfers need none. A leaked key could therefore move funds within the account. Source: https://docs.backpack.exchange/ (Request withdrawal). Onboarding happens off-platform, and funding means moving USDC from the Privy wallet to a Backpack deposit address. That is a top-level SPL transfer, which `solanaGuard` refuses by design.
2. **Omnibus model.** We trade from our own account on users' behalf. We become the custodian and broker. In Korea that likely falls under VASP registration (특금법). This is a legal question, not an engineering one. Recommend `/korea-stablecoin-legal-review:make-questions` before considering it.
3. Backpack's general user-agreement page only links PDFs, and we could not read its clauses on third-party access or credential sharing (**unverified**). The Exchange Trading Rules let Backpack suspend access without explanation. Source: https://support.backpack.exchange/en/articles/484929

Neither model fits our "user's own Privy wallet, server signs allowlisted programs only" architecture. **Verdict: do not build a Backpack trading rail.**

### 1.3 Program IDs / guard

Not applicable to exchange trading, which has no Solana transactions. Funding a Backpack account would need a top-level `TransferChecked` to a deposit address, which `solanaGuard` refuses.

### 1.4 Endpoints we could still use (no account needed)

| Purpose | Endpoint | Notes |
|---|---|---|
| **Issuer mint registry** | `GET /api/v1/assets` | Each asset lists `tokens[]` with `blockchain`, `contractAddress`, `withdrawalFee`. **Observed:** `TSLA.US` → `TSLAqBbv4CNCnzWFeB7LmydAyEiNMJtve7DYKLpdK4S`, `SPCX.US` → `SPCXxcqXj6e5dJDVNovHN8744zkbhM2bYudU45BimGb`, `ANT.US` → `ANTBTZQ1EUuTxUs3tfeampxdqTWPHmwyJmcWj4xoAyNe`, `MU.US` → `MUxEsUKSMACyw5fZf68wxf5FLnZVhtU9CwH8uNNGay1`. 1,175 `.US` assets have a Solana mint. **No xStocks (`Xs…`) mints are listed.** |
| Securities metadata | `GET /api/v1/securities` | CUSIP, sessions, min/step per session |
| Reference price | `GET /api/v1/stockIndicativeQuote?symbol=&side=&quantity=`, `GET /api/v1/depth`, `/ticker(s)` | 2026-12-02 changelog adds `lastClose` |
| Trading (account only) | `POST /api/v1/order`, `/api/v1/rfq*`, `GET /api/v1/capital` (balances), `/wapi/v1/capital/deposits`, `/api/v1/position` | Needs a KYC'd account |

**Catalog implication.** Backpack Securities stock tokens are **already tradable non-custodially on Solana**. Jupiter Tokens V2 tags them `backpack` + `stocks` + `rwa` + `verified`. Of the top 100 tokens by 24h volume in `GET /tokens/v2/stocks/24h`, 61 carry the `backpack` tag, 29 `xstocks` and 3 `ondo` **(observed)**. Examples are `ANT` (Anthropic, about $17.6M 24h buy volume) and `SPCX` (SpaceX). Our `assertAssetClassMatchesTags` rejects them today because equity requires `xstocks|ondo`. Adding `backpack` as a third allow-listed issuer, verified against Backpack's own `/api/v1/assets` mint list, gives us the **same product from two issuers** (TSLA vs TSLAx) across several venues. That is the comparison the product goal asks for.

Related: DFlow launched an **Equities API** on 2026-12-01 that exposes every Backpack Securities stock to Solana apps, with market-maker quotes plus on-chain pools. Named launch partners include Raydium, Orca, Meteora, Kamino, Solflare and fomo. Access is limited to eligible users outside the US and other restricted jurisdictions. Sources: https://exchange.news/news/solana-dflow-equities-api-every-backpack-securities-stock-live-on-solana/, https://dealroom.co/news/177572-dflow-s-new-api-opens-tokenized-stock-trading-to-six-solana-apps/. Wallet-level KYC terms and integrator fees are **unverified**. It is a candidate for a separate research task, because it is a non-custodial route to the same Backpack stocks.

### 1.5 Fees, minimums, revenue hook

- **API Broker Program:** "Send your unique broker code as the API request header". The order endpoints document `X-BROKER-ID` (uint16) and `X-BROKER-KEY`. Rebate tiers by monthly API volume: BKR0 20%, BKR1 ($5M) 30%, BKR2 ($10M) 35%, BKR3 ($20M) 40%, BKR4 ($60M) 45%, BKR5 ($100M) 50%. Payout = volume × fee rate × min{broker rebate, max(0, 50% − affiliate rebate)}, paid monthly in USD. Entry is by invitation (vip@backpack.exchange), and the program is mutually exclusive with the Affiliate Program. Sources: https://support.backpack.exchange/exchange/programs/api-broker-program, https://docs.backpack.exchange/
- Trading fees: the base spot tier is about 0.08% maker / 0.10% taker according to third-party pages (**unverified**; official page https://support.backpack.exchange/exchange/trading-fees). We found no stock commission figures (**unverified**).
- Withdrawal fees **(observed in `/api/v1/assets`)**: USDC on Solana 0.5 USDC (min 1). TSLA.US token withdrawal costs 0.0012 shares (about $0.50), min 0.0024.

### 1.6 Geo

- Backpack Exchange does not serve North Korea, Iran, Cuba, Crimea, Sevastopol, Luhansk or Donetsk. It does not yet serve Canada, Japan or New Zealand. Korea, the US and the Netherlands are not named on this page. Source: https://support.backpack.exchange/exchange/exchange-account/identity-verification/supported-regions
- Backpack Securities is not available in the US, UK, UAE or Japan, and **is not offered on Backpack EU**. EU users are served by the separate Backpack EU entity (formerly FTX EU, CySEC MiFID II). Sources: https://support.backpack.exchange/backpack-securities/eligibility-and-access, https://eu.support.backpack.exchange/legal-documentation/user-agreement
- US: CFTC and NFA approvals came in Nov 2026, but there is no US trading launch date yet (news, **unverified** against primary sources). https://solanacompass.com/news/backpack-wins-cftc-approval-for-a-us-derivatives-exchange-and-clearinghouse-with-one-global-order-book
- Korea: not listed as excluded. Whether Korean regulators restrict a foreign unregistered exchange serving Korean residents is **unverified** and needs legal review.

### 1.7 Difficulty: L (blocked on legal, custody and onboarding rather than code)

Using Backpack as a catalog and price-reference source is **S**: three public GETs and no key.

---

## 2. Jupiter Swap (already integrated): deltas only

Our code: `apps/backend/src/rails/jupiter/swap.ts` uses `GET /swap/v2/order` + `POST /swap/v2/execute`, `excludeRouters=jupiterz,dflow,okx` in live, optional `referralAccount/referralFee`, `GET /price/v3` for marks, and `GET /tokens/v2/search` with `isVerified` for verification. Jupiter `/order` currently routes TSLAx through Metis venues such as Riptide/BinaryFi **(observed)**.

### 2.1 Nothing we use is deprecated

- Swap V2 at `api.jup.ag/swap/v2` is the recommended API. Ultra (`ultra-api.jup.ag`) and Metis V1 are marked unmaintained, with Swap V2 as canonical (jup-ag/docs PR #970, merged 2026-10-19). https://developers.jup.ag/docs/llms.txt, https://github.com/jup-ag/docs/pull/970
- `priceImpactPct` is deprecated in favour of `priceImpact`. We already use `priceImpact`. https://developers.jup.ag/docs/api-reference/swap/order.md
- The public **Portfolio API** was retired in Oct 2026 (breaking). We do not use it, so we should not adopt it for positions. https://developers.jup.ag/changelog/2026-10
- The latest published monthly changelog is **October 2026**. No November post exists yet. https://developers.jup.ag/blog?tag=Changelog

### 2.2 Stale facts in our CLAUDE.md / code

1. **"Referral params may disable JupiterZ" is out of date.** The routing impact matrix shows `referralAccount & referralFee` with all four routers still eligible, and the order reference says "Referral fees do not disable JupiterZ". `payer` also no longer disables JupiterZ (PR #985, 2026-10-28). With referral set, the taker pays output-ATA rent on JupiterZ routes. Sources: https://developers.jup.ag/docs/swap/order-and-execute.md (Routing impact matrix), https://developers.jup.ag/docs/api-reference/swap/order.md, https://github.com/jup-ag/docs/pull/985
2. **`tokens/v2/tag?query=stocks` now returns `200 []`, not 400** (backend change 2026-11-20). Stocks are a **category**: `GET /tokens/v2/stocks/24h?limit=100` returned 100 tokens, all `verified` + `stocks` + `rwa` **(observed)**. Use this for catalog discovery. Sources: https://github.com/jup-ag/docs/pull/1005 (open, evidence dated 2026-11-30), live calls.
3. CLAUDE.md says "Backpack stock tokens are outside the allowlist". That is still true in code, but see §1.4: they are now the largest share of Solana stock-token volume and are verifiable against Backpack's issuer API.

### 2.3 Live-mode hazards worth fixing

- **Automatic gasless sponsorship vs `solanaGuard`.** On `/order`, if the taker has **< 0.01 SOL** and the trade is about **≥ $10**, Jupiter adds `gasTzr94Pmp4Gf8vknQnqxeYxdgwFjbgdJa4msYRpnB` as `signatureFeePayer`. It "does not fire when `referralAccount` and `referralFee` are set". Our guard throws `fee payer … is not the user's wallet`, so live swaps by low-SOL users fail **(inferred from docs, not reproduced)**. Fixes: always send referral params, or check `signatureFeePayer === taker` at quote time as the docs recommend, or switch to `/build`. Source: https://developers.jup.ag/docs/swap/advanced/gasless.md
- `feeBps` on `/order` is the **total** fee and may include gasless cost recovery. `platformFee.feeBps` is Jupiter's own cut, and the fee is taken in `feeMint` (priority: SOL > stables > …). Our fee math assumes `feeBps` applies to notional, which is fine for USDC↔token. The fill path should use `/execute`'s `inputAmountResult`/`outputAmountResult` to measure the actual fee. Source: https://developers.jup.ag/docs/swap/order-and-execute.md (Fees)
- **Solana transaction v1** (Oct 2026) is opt-in through `maxSupportedTransactionVersion=1` on `/order` or `transactionVersion=1` on `/build`. **Do not opt in.** Our guard decodes compiled v0/legacy messages, and Privy policy support for v1 is **unverified**. Source: https://developers.jup.ag/changelog/2026-10

### 2.4 Integrator / referral fee setup (current)

| Path | Jupiter fee | Our fee | Setup | Routers |
|---|---|---|---|---|
| `/order` + `/execute` | Platform fee by pair: 0 (buy JUP/JLP, pegged), 2 bps SOL-stable, 5 LST-stable, **10 everything else** (stocks). With referral active there is "no separate platform fee" but Jupiter **takes 20% of the referral fee** | `referralFee` 50–255 bps | `@jup-ag/referral-sdk`: `initializeReferralAccountWithName` under project `DkiqsTrw1u1bYFumumC7sCG2S8K25qc2vemJFHyW2wJc`, then a `referralTokenAccount` **per fee mint** (start with SOL and USDC). A missing token account means the swap executes with no fee and no error | Metis, JupiterZ, Dflow, OKX |
| **`/build`** (+ own RPC or `/submit`) | **None** ("Jupiter does not charge swap fees on `/build`") | `platformFeeBps` (any value) + `feeAccount` (**any SPL token account we control**, no referral program, no 20% cut). Fee is inside the swap instruction | Create our own USDC token account | **Metis only**, which is already all we allow in live |

Sources: https://developers.jup.ag/docs/swap/order-and-execute.md (Fees, Referral fees), https://developers.jup.ag/docs/swap/build/index.md (Fees), https://developers.jup.ag/docs/api-reference/swap/build.md, https://developers.jup.ag/docs/tool-kits/referral-program.md

**Recommendation: switch live to `/build`.** We already exclude every non-Metis router in live, so `/order` adds nothing over `/build` except managed landing. Meanwhile `/order` costs the user 10 bps on every stock trade and costs us 20% of our fee. With `/build` we assemble the tx (ComputeBudget + setup [ATA create] + swap + cleanup), get `slippageBps=rtse` on request, simulate for CU, and land through Helius. Caveats:
- `/submit` (`https://api.jup.ag/tx/v1/submit`) expects a **SOL tip instruction**, which is a top-level System Transfer that our guard refuses. Land through our own RPC instead, or put the tip on a guard allowlist pinned to Jupiter's tip accounts. Source: https://developers.jup.ag/docs/swap/build/index.md
- Setup and cleanup instructions are wSOL wrap/unwrap (System Transfer, Token CloseAccount) only for SOL legs. USDC↔stock legs produce only ATA-create, which is allowed.
- Paper mode can keep using `/order` without `taker` for quotes, or `/build` for consistency.

### 2.5 Rate limits

Keyless 0.5 RPS, Free 1, Developer 10, Launch 50, Pro 150, **per organisation**, over a 60 s sliding window. `/swap/v2/execute` has its own bucket (20/50/100 RPS). Gateways: Frankfurt is the closest to our Amsterdam server. https://developers.jup.ag/docs/portal/rate-limits.md, https://developers.jup.ag/docs/portal/latency.md

---

## 3. Raydium Trade API

### 3.1 Status, SDK, rate limits, keys

- Endpoints on `transaction-v1.raydium.io` (some mirrored on `api-v3.raydium.io`), "the same surface the Raydium UI uses". **No API key.** Quote endpoints allow 120 req/min/IP and build endpoints 60 req/min/IP; over the limit returns 429 with `Retry-After`. "Aggregator-tier keys" are available on request. Source: https://docs.raydium.io/sdk-api/trade-api
- Maturity caveat: the Trade API page lists its own sources as "`transaction-v1.raydium.io` live endpoints" and "Raydium UI network-tab inspection". It is documentation of an internal UI API, not a versioned public contract. The REST overview commits to 6 months of overlap for v3 → v4 host changes. https://docs.raydium.io/sdk-api/rest-api
- Official TS SDK: `@raydium-io/raydium-sdk-v2` (https://docs.raydium.io/sdk-api/typescript-sdk). We do not need it for the Trade API.

### 3.2 Order model

Non-custodial. `GET /compute/swap-base-in` (or `-base-out`) returns a quote with `id`, `outputAmount`, `otherAmountThreshold`, `priceImpactPct` and `routePlan`, valid for about 30 s. `POST /transaction/swap-base-in` with `{computeUnitPriceMicroLamports, swapResponse, txVersion:"V0", wallet, wrapSol, unwrapSol, inputAccount, outputAccount}` returns `data[].transaction` (base64 v0). There may be several transactions, to be signed and sent in order. **We land them ourselves** (no managed `/execute`). Source: https://docs.raydium.io/sdk-api/trade-api

Observed quirks **(2026-12-02)**:
- `inputAccount` (the user's USDC ATA) is required for SPL input, otherwise `REQ_INPUT_ACCOUT_ERROR`.
- The `wallet` must exist on chain, otherwise `REQ_OWNER_ACCOUNT_ERROR`. Brand-new Privy wallets need SOL first.
- Logical errors come back as HTTP 200 with `success:false` and `msg`.

### 3.3 Program IDs / guard **(observed by decoding built txs)**

Three built transactions (USDC→TSLAx, USDC→Backpack TSLA, USDC→SPCX; and USDC→SOL with `unwrapSol:true`) contained only these **top-level** instructions:

- `routeUGWgWzqBWFcrCfv8tritsqukccJPu3q5GPP3xS` (Raydium AMM Routing). Swap is ix 0. The wSOL unwrap is ix 6 **inside the router**, not a Token CloseAccount.
- `ComputeBudget111111111111111111111111111111`
- Fee payer = `wallet`. One signature. Uses ALTs.

So the guard passes as-is, and the Privy allowlist needs **one addition**: `routeUGWgWzqBWFcrCfv8tritsqukccJPu3q5GPP3xS`. Pool programs (AMM v4 `675kPX9…`, CPMM `CPMMoo8L…`, CLMM `CAMMCzo5…`, Stable `5quBtoiQ…`) are reached via CPI and do not need allowlisting unless a top-level direct-pool ix shows up (not observed). The test wallet probably already had its output ATAs, so a fresh-ATA case was not observed (**unverified**: ATA creation may appear as a top-level ATA-program ix, which is already allowlisted). Program table: https://docs.raydium.io/reference/program-addresses

### 3.4 Endpoints

| Purpose | Endpoint |
|---|---|
| Catalog / mint check | `GET https://api-v3.raydium.io/mint/ids?mints=…` (metadata, `programId`, tags like `hasFreeze`). `GET /mint/list` is the UI default list: 231 mints, includes TSLAx/NVDAx/SPCXx. **No issuer or verified tags**, so verify mints via Jupiter or the issuer, not Raydium |
| Quote (paper + compare) | `GET /compute/swap-base-in?inputMint&outputMint&amount&slippageBps&txVersion=V0` |
| Build | `POST /transaction/swap-base-in` |
| Status | Our RPC (`getSignatureStatuses`) |
| Positions / balances | Our RPC token accounts (same as Jupiter swap). Raydium Owner API `owner-v1.raydium.io` is for LP positions |

Sources: https://docs.raydium.io/sdk-api/rest-api, https://docs.raydium.io/api-reference/api-v3/overview

### 3.5 Overlap with Jupiter

- Raydium says "roughly 60% of Jupiter's volume touches Raydium pools at least once". Jupiter's Metis routes AMM v4, CPMM and CLMM (`excludeDexes=Raydium,…` is a documented label). Sources: https://docs.raydium.io/introduction/ecosystem-position, https://developers.jup.ag/docs/api-reference/swap/order.md
- Raydium's Trade API uses **one path per quote, with no splitting across pools**. https://docs.raydium.io/sdk-api/trade-api
- Snapshot comparison, Raydium `outputAmount` vs Jupiter `/order` Metis-only `outAmount` (net of Jupiter fee) **(observed 2026-12-02, single sample each)**:

| $ in (USDC) | Out token | Jupiter fee bps | Raydium vs Jupiter |
|---|---|---|---|
| 100 | TSLAx | 10 | −10 bps |
| 100 | TSLA (Backpack) | 10 | −14 bps |
| 1,000 | SOL | 2 | −0.9 bps |
| 1,000 | TSLAx | 10 | −9.6 bps |
| 1,000 | NVDAx | 10 | **+5.7 bps** |
| 1,000 | SPCX (Backpack) | 10 | −15.7 bps |

**Read:** Raydium direct does not reliably beat Jupiter. Where it wins, the margin is smaller than the 10 bps Jupiter `/order` charges on stocks. Jupiter `/build` charges no Jupiter fee and would remove that edge. The user benefit of quoting Raydium directly is marginal; it mainly gives a second quote source and some resilience if Jupiter is down. A live Raydium rail is justified mainly by **sponsorship or fee deals**, which would fit our `sponsored` quote flag.

### 3.6 Fees and revenue hook

- Pool fees: AMM v4 0.25%, CPMM/CLMM per pool config (TSLAx pool `feeRate 10` = 0.10%, Backpack TSLA pool 20 = 0.20%, observed in `routePlan`), Stable 0.02%. The router takes no fee. Sources: https://docs.raydium.io/products/amm-v4/fees, https://docs.raydium.io/products/routing/fees, live quotes.
- **Referrer:** the docs say to add `&referrer=<wallet>` to compute for a **1% cut** on top of the pool fee, with "an extra SPL token transfer to the referrer's ATA" in the transaction. 1% is high for a stock product. **Observed:** `referrer` on `/compute/swap-base-in` returned `referrerAmount: "0"`, and the built tx had no extra transfer. The referral fee is **unverified** via the API, and if it is a top-level SPL `Transfer`, our guard would refuse it. Sources: https://docs.raydium.io/sdk-api/trade-api, https://docs.raydium.io/user-flows/referrals-and-blinks
- So in practice the revenue hook is a commercial deal with Raydium (aggregator-tier key, sponsorship) rather than an on-chain fee. Raydium being a DFlow Equities API launch partner (§1.4) is another angle to raise with them.

### 3.7 Geo

No IP block observed on quote or build from KR. Raydium UI terms of service and restricted jurisdictions are **unverified**: no primary source found, and third-party reviews mention a US restriction (https://cryptoslate.com/?p=527280).

### 3.8 Difficulty: S–M

The adapter maps cleanly: quote = compute, buildTx = transaction (multi-tx aware), submit = sign each + `sendTransaction` via Helius + confirm, status = signature status, and positions, markPrice and closeAll are reused from the Jupiter swap rail's RPC holdings and Jupiter price. Remaining work: allowlist the router, handle `inputAccount` and existence of a new wallet, confirm ATA-create behaviour, and decide whether the referrer is worth anything.

---

## 4. Jupiter Prediction (already integrated): deltas since late Nov 2026

Our code: `apps/backend/src/rails/jupiter/prediction.ts`. It uses `GET /events`, `/markets/{id}`, `/orderbook/{id}`, `POST /orders`, `POST /execute`, `GET /orders/status/{pubkey}`, `GET /positions`, `DELETE /positions/{pubkey}`. It already uses `contractsDecimal`, filters zero-size and claimed positions, and falls back to a Kalshi-style fee estimate.

### 4.1 Status and providers

- Still **beta**, "subject to breaking changes". Base `https://api.jup.ag/prediction/v1`. https://developers.jup.ag/docs/prediction/index.md
- Providers: `provider` enum `kalshi | polymarket | bisonfi`, default **polymarket**. https://developers.jup.ag/docs/api-reference/prediction/get-events.md
  - **Polymarket:** the live venue; keeper fills on Polymarket.
  - **Kalshi:** **legacy**. Buys are rejected with `kalshi_buys_disabled`; sells and claims still work. Documented in open PR #982 (checked against `jup-ag/prediction-market` main on 2026-10-21) and matches our 2026-11-28 measurement. https://github.com/jup-ag/docs/pull/982
  - **`bisonfi` (Jupiter Forecast):** native Solana rounds (BTC 15m in the published docs; BTC and SPCX at 5m/15m per PR #982). USDC only. `executionModel: "atomic_swap"`, `settlement: "auto"`, **no order-status polling and no claim**. Outcome tokens are Token-2022 mints that are also tradable via `/swap/v2/order`. Issuer program `2sVcg2dBSUzXkmdZ8M5cp1LbnzDrWJmr6hktkHwB8nY3`. Order size: API docs say 5–250 USDC, PR #982 and the user FAQ say 5–1,000. https://developers.jup.ag/docs/prediction/forecast.md, https://docs.jup.ag/user-docs/trade/predict/faq
- `GET /trading-status` returned `{"trading_active":true}` from KR **(observed)**.

### 4.2 Changes and things our code should handle

1. **Fees changed in substance.** The API docs still show the Kalshi-style table (100 contracts @ $0.25 → $1.32), which our `predictionFeeUsd` reproduces. But Jupiter's user FAQ now says Polymarket-sourced trades pay "the applicable Polymarket platform fee" plus "**a Jupiter builder fee, currently 2% of trade value**", on buys and sells including maker fills. Our 2026-11-22 Railway measurement ($4.9965 cost, $0.119 fee = 2.38%) matches 2% plus a Polymarket taker fee, not the Kalshi formula (which gives $0.153). **Action:** change the fallback estimate to `2% × notional + Polymarket fee` and keep preferring the order response fee. Sources: https://docs.jup.ag/user-docs/trade/predict/faq, https://developers.jup.ag/docs/prediction/index.md (Fees)
2. **Forecast orders do not fit our keeper-polling `submit`.** For `bisonfi`, `order.orderPubkey` may be null and the position appears immediately. Branch on `executionModel === "atomic_swap"`. The Forecast outcome mint is Token-2022, and the swap path would go through Jupiter v6 (allowlisted). Whether the Forecast `POST /orders` tx calls the issuer program `2sVcg…` at top level (and so needs allowlisting) is **unverified**.
3. **Auto-claim:** "a claimable payout that is not claimed within 24 hours is claimed on the winner's behalf by the keeper network, with no fee". `positions()` and the ledger should expect payouts to arrive without our claim tx. https://developers.jup.ag/docs/prediction/index.md (FAQ)
4. Fractional contracts: `*Micro` are strings that can exceed 2^53 ("parse with BigInt"). Fills are floored to 0.01 contract. We use `Number(contractsDecimal)`, which is fine for display; ledger math should prefer `contractsMicro` as BigInt. https://developers.jup.ag/docs/prediction/index.md
5. New endpoints: `GET /events/suggested/{pubkey}`, `/events/scores`, `/events/{id}/score`, `/events/{id}/markets`, `/vault-info`, `/forecast?marketId=`, and `includeAllMarkets=true` (spreads/totals for sports). Category enum adds `finance`, `climate & science`, `weather`, `mentions` (PR #982). The user FAQ mentions limit orders, sports tickets ($4–$3,000), and the **Prediction Arcade, removed 2026-11-26**. API support for limit orders is **unverified** (no price field in the `POST /orders` schema). https://developers.jup.ag/docs/api-reference/prediction/create-order.md
6. The program ID in our allowlist (`3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp`, observed 2026-11-22) could not be re-checked because `POST /orders` is blocked from KR. Re-verify from the Amsterdam server after any beta change.

### 4.3 Regional blocks

- Docs: "We have restricted United States and South Korea IPs from accessing the Prediction Market API." https://developers.jup.ag/docs/prediction/index.md (Geographical Restrictions)
- Code (PR #982, unmerged docs fix): `buy-region-policy.ts` rejects **buys only** for **US, South Korea and Australia** with `unsupported_region`. This matches our measurement: reads work from KR, `POST /orders` returns 400 `unsupported_region`. NL is not blocked, so the Amsterdam server passes.
- **Compliance risk:** Jupiter's Terms "list prohibited localities and forbid using a VPN to get around them" (https://docs.jup.ag/user-docs/trade/predict/faq). The block is enforced on our server IP. Placing buys for **Korean-resident users** through an Amsterdam server is plausibly circumvention under the ToS, whatever the IP says. This needs a product and legal decision: gate prediction buys by user residency, not server location.

### 4.4 Integrator fees

None in the API. `POST /orders` has no referral or fee field, and no partner program is documented. Jupiter takes the 2% builder fee itself. Revenue from this rail would need a direct deal with Jupiter. Sources: https://developers.jup.ag/docs/api-reference/prediction/create-order.md, https://docs.jup.ag/user-docs/trade/predict/faq

### 4.5 Difficulty: S (deltas only)

---

## 5. Cross-venue: same product on several venues

TSLA on 2026-12-02 (pre-market), $100 buy **(observed)**:

| Source | Instrument | Effective $/share |
|---|---|---|
| Jupiter `/order` (all routers) | TSLAx (xStocks) | 421.19 (0.23742551 out, incl. 10 bps fee) |
| Raydium Trade API | TSLAx | 421.61 |
| Jupiter `/order` | TSLA (Backpack Securities token) | 421.59 |
| Raydium Trade API | TSLA (Backpack) | 422.16 |
| Backpack `stockIndicativeQuote` (Bid, qty 1) | TSLA.US (custodial, RFQ) | 422.07 |

Practical design:
- **Catalog key** = (underlying, issuer, mint). Verify each mint against its issuer's list: Backpack via `api.backpack.exchange/api/v1/assets`; xStocks and Ondo via their issuer lists, cross-checked with Jupiter `verified` + issuer tag. Discover stock tokens with `GET /tokens/v2/stocks/24h` (category), not `/tag`.
- **Quote venues** for a given mint: Jupiter `/build` (Metis) and Raydium `/compute`. Backpack CEX serves only as a reference price and fairness check.
- Execution stays non-custodial on Solana. Backpack Exchange does not join the router.

## 6. Privy / guard change list (if we proceed)

| Change | Why |
|---|---|
| Add `routeUGWgWzqBWFcrCfv8tritsqukccJPu3q5GPP3xS` to `SOLANA_BASE_PROGRAMS` | Raydium Trade API swaps |
| Keep fee payer = owner. Before signing a `/order` tx, check `signatureFeePayer === taker`, or move to `/build` | Jupiter auto-gasless puts `gasTzr…` as fee payer |
| Do not allow top-level System Transfer for `/submit` tips. Land `/build` txs via Helius | Guard invariant |
| Extend `assertAssetClassMatchesTags` equity issuers with `backpack`, gated by a mint match against Backpack `/api/v1/assets` | Catalog coverage (61 of the top 100 stock tokens) |
| Do not opt into Solana tx v1 | Guard decoder and Privy support unverified |

## Sources (primary)

- Backpack API docs: https://docs.backpack.exchange/ · Broker program: https://support.backpack.exchange/exchange/programs/api-broker-program · Supported regions: https://support.backpack.exchange/exchange/exchange-account/identity-verification/supported-regions · Securities eligibility: https://support.backpack.exchange/backpack-securities/eligibility-and-access · On-chain securities: https://learn.backpack.exchange/articles/access-us-securities-onchain · Official client: https://github.com/backpack-exchange/bpx-api-client
- Jupiter: https://developers.jup.ag/docs/llms.txt · https://developers.jup.ag/docs/swap/order-and-execute.md · https://developers.jup.ag/docs/api-reference/swap/order.md · https://developers.jup.ag/docs/swap/build/index.md · https://developers.jup.ag/docs/swap/advanced/gasless.md · https://developers.jup.ag/docs/portal/rate-limits.md · https://developers.jup.ag/changelog/2026-10 · https://developers.jup.ag/docs/prediction/index.md · https://developers.jup.ag/docs/prediction/forecast.md · https://developers.jup.ag/docs/api-reference/prediction/create-order.md · https://developers.jup.ag/docs/api-reference/prediction/get-events.md · https://docs.jup.ag/user-docs/trade/predict/faq · docs PRs https://github.com/jup-ag/docs/pull/982, /985, /1005
- Raydium: https://docs.raydium.io/sdk-api/trade-api · https://docs.raydium.io/sdk-api/rest-api · https://docs.raydium.io/reference/program-addresses · https://docs.raydium.io/user-flows/referrals-and-blinks · https://docs.raydium.io/introduction/ecosystem-position
- DFlow Equities API (news): https://exchange.news/news/solana-dflow-equities-api-every-backpack-securities-stock-live-on-solana/ · https://dealroom.co/news/177572-dflow-s-new-api-opens-tokenized-stock-trading-to-six-solana-apps/
