# Solana stablecoin earn venues: Kamino Earn, Jupiter Lend Earn, Meteora Dynamic Vault

Research date: 2026-12-02. Live numbers below were pulled from each venue's public API on that date and will drift.
"Verified live" means we called the endpoint ourselves and decoded the returned transaction with `@solana/kit`
(script in the session scratchpad, not committed). "Unverified" means we found no primary source.

## Summary

| | Jupiter Lend Earn | Kamino Earn (kVaults) | Meteora Dynamic Vault |
|---|---|---|---|
| Status | Live | Live | **Legacy**. Docs label it legacy, no successor is named, and the only remaining strategy is Jupiter Lend. The USDC vault currently holds 100% idle (0% yield). |
| Unsigned-tx API | `POST api.jup.ag/lend/v1/earn/{deposit,withdraw,mint,redeem}` (+ `-instructions`) | `POST api.kamino.finance/ktx/kvault/{deposit,withdraw}` | None. The SDK (`@meteora-ag/vault-sdk`) builds a legacy `Transaction` |
| SDK | `@jup-ag/lend` 1.0.0, `@jup-ag/lend-read`, `@jup-ag/lend-referral-sdk` (not found on public npm, unverified) | `@kamino-finance/klend-sdk` 14.0.1 | `@meteora-ag/vault-sdk` 2.4.0 |
| API key / limits | Keyless 0.5 RPS. Free key 1 RPS, paid tiers 10 to 150 RPS | No key. Rate limits not documented | Data API has no key and no declared rate limit |
| Stablecoins | USDC, USDT, USDS, USDG, JupUSD, EURC, USDGO (no PYUSD) | USDC, USDT, PYUSD, USDS, USDG (many vaults per asset, one per curator) | USDC, USDT (plus dead UXD/USH vaults) |
| USDC APY (live) | 3.89% (3.65 supply + 0.24 rewards) | 3.5 to 11% depending on vault (Steakhouse USDC 3.97%) | 0% on the vault (JupLend strategy shows 3.97%, but the vault deploys only 1 unit to it) |
| USDC TVL (live) | 486.4M USDC | ~283M across all stable vaults. Largest: Sentora PYUSD 106.9M, Steakhouse USDC 15.9M | 8.88M USDC, all idle |
| Receipt token | jlToken (jlUSDC `9BEcn9aP…XPA2D`) | Vault share token (per vault). Usually **staked in a Farm** after deposit | Vault LP token (USDC LP `3RpEekjL…2BwC`) |
| Top-level instructions (USDC) | Deposit: 1 ix, Lending program only. Withdraw: 1 ix | Deposit: ATA CreateIdempotent, kVault deposit, Farms init + stake. Withdraw: ATA, Farms unstake, kVault withdraw, **+ Token CloseAccount on a full exit** | Create ATA (if missing) + Vault deposit/withdraw |
| Blocked by solanaGuard / Privy policy? | No (only needs allowlisting `jup3YeL8…`) | **Yes on full exit**: SDK appends top-level `CloseAccount` of the share ATA. Partial exits pass | No (SPL stablecoins). SOL vault would be blocked (System Transfer, CloseAccount) |
| Revenue for us | **Yes.** Lend Referral wrapper: partner fee 0 to 10% of users' yield, Jupiter keeps 25% of it | No integrator or referral fee on Earn (klend referral covers borrowing only). Only path: run our own curated vault (perf/AUM fee) or a BD deal (unverified) | Affiliate program **on hold** |
| Geo | ToU: no US, Singapore, China + sanctioned regions (VPN ban) | ToS: no US Persons, **UK Persons, Panama Persons**, sanctioned list | Not researched in depth (unverified) |
| Difficulty | **S** (plain), **M** (referral wrapper) | **M** | S technically, not worth doing |
| Recommendation | **Integrate first.** Use the Referral wrapper for revenue | Second. Curated vault list plus a CloseAccount strip or allow rule | **Skip.** It is now a fee-taking wrapper around Jupiter Lend with idle funds |

---

## How an earn leg maps onto RailAdapter

Today `RailAdapter` assumes a trade: `side` long/short, `expectedPrice` in USD per unit, `expectedSize` in venue units
(`apps/backend/src/rails/RailAdapter.ts`, `apps/backend/src/domain/types.ts`). An ERC-4626-style vault fits this shape
if **the unit is one vault share and the price is the share's exchange rate into the underlying token**. All three venues
are share-price vaults: share count is fixed, and the price per share rises as yield accrues.

| RailAdapter concept | Earn meaning | Per-venue source |
|---|---|---|
| `rail` | New rail, e.g. `"earn"` with `venue: "kamino" \| "jupiter-lend"` (mirrors the `prediction` router + `venue` pattern), or one rail per venue | — |
| `productId` | Vault id. Recommend the **share/receipt mint** (it is what `positions()` reads), with a catalog mapping to vault/market | Jupiter: jlToken mint (API is keyed by `asset`=underlying mint). Kamino: kVault address (API keyed by `kvault`) plus `sharesMint`. Meteora: underlying mint |
| `assetClass` | Needs a new value, e.g. `"cash"` / `"yield"` | — |
| `side` | Always `long`. Extend the `superRefine` so earn rails reject `short` (same as Jupiter swap today) | — |
| `quote.expectedPrice` | Underlying per share × underlying USD price (≈ share price for USD stables) | Jupiter: `convertToAssets` / 10^decimals from `/earn/tokens`. Kamino: `tokensPerShare` from `/kvaults/vaults/{v}/metrics`. Meteora: `virtual_price` |
| `quote.expectedSize` | Shares to be minted = notional / expectedPrice | Kamino SDK `estimateSharesFromTokens` (use for `minSharesOut`) |
| `quote.feeUsd` / `slippageBps` | Deposit fee is 0 on all three. Slippage is about 0 (exchange-rate rounding). Put the **withdrawal penalty** (Kamino per-vault `withdrawalPenaltyBps`) and **net-of-fee APY** in `venueData` | — |
| `quote.venueData` | `{ apy, apySource, apyWindow, tvl, withdrawableNow, curator, perfFeeBps, mgmtFeeBps }` so the UI can compare venues and warn on liquidity | See APY endpoints per venue |
| `buildTx` | Deposit tx for the user's wallet (base64, fee payer = user) | See instruction tables |
| `simulateFill` (paper) | `filledSize = notional / currentSharePrice`, `avgPrice = sharePrice`. No network write | Same mainnet price source |
| **Paper APY accrual** | **No simulation needed.** Store paper shares at entry. `markPrice` reads the *live mainnet* share price, so paper PnL accrues the real realized yield automatically. Use quoted APY only to show *projected* yield | — |
| `submit` | Sign via Privy, send, confirm. `Fill.filledSize` = shares actually minted (read the post-tx share balance or parse the event) | — |
| `positions(owner)` | `size` = shares the wallet owns (**including farm-staked shares on Kamino**). `markPrice` = current share price. `entryPrice` comes from our own fill ledger (venues don't store cost basis per wallet; Kamino and Jupiter expose PnL/earnings endpoints as a cross-check). `unrealizedPnlUsd` = accrued yield | Jupiter `/earn/positions?users=`. Kamino `/kvaults/users/{pubkey}/positions` or SDK `getUserShares`. Meteora SDK `getUserBalance` × virtual price |
| `markPrice` | Exit-side share value = sharePrice × (1 − withdrawal penalty) × underlying USD price | — |
| `closeAll` | **Withdraw/redeem all shares.** Return `partial` when venue liquidity caps the exit (Jupiter withdrawal limit, Kamino reserve liquidity, Meteora reserve) and `rejected` on a protocol pause | Jupiter: `redeem` with full share balance. Kamino: `withdrawIxs(totalShares)` (watch for CloseAccount). Meteora: `withdraw(lpAmount)` |

Other type-level notes:
- `Position` has no APY or accrued-yield field. Add an optional `apy` / `accruedUsd`, or compute in the UI from `markPrice − entryPrice`.
- Earn legs are not "trades at a price". The agent should probably treat them as a cash sleeve: no LLM-chosen weight on a
  vault the user hasn't vetted, and an explicit risk disclosure, because curator risk is real for Kamino.
- `status(fill)` works as for swaps (signature confirmation). There is no async fill.

---

## 1. Jupiter Lend Earn

### Status, API, SDK
- **Live.** Earn is the deposit side of Jupiter Lend. Deposits go into the unified liquidity layer. "There are no supply limits and no fees for using Earn." ([Earn overview](https://developers.jup.ag/docs/lend/earn))
- REST (unsigned base64 tx): `POST https://api.jup.ag/lend/v1/earn/deposit|withdraw` (body `{asset, amount, signer}`, amount in base units) and `mint|redeem` (body `{asset, signer, shares}`). The same paths with an `-instructions` suffix return instructions you compose yourself. Read endpoints: `GET /earn/tokens`, `GET /earn/positions?users=a,b`, `GET /earn/earnings?user=&positions=`. ([Earn API](https://developers.jup.ag/docs/lend/earn/api), [API ref: deposit](https://developers.jup.ag/docs/api-reference/lend/earn))
- Auth: `x-api-key` header. Keyless use runs at 0.5 RPS. Tiers: Free 1 RPS, Developer $25/mo 10 RPS, Launch $100/mo 50 RPS, Pro $500/mo 150 RPS. ([Portal setup](https://developers.jup.ag/docs/portal/setup), [llms.txt](https://developers.jup.ag/docs/llms.txt)). Verified live: keyless calls to `/earn/tokens`, `/earn/deposit`, `/earn/withdraw` and `-instructions` all succeeded.
- SDKs: `@jup-ag/lend` (`getDepositIxs`, `getWithdrawIxs`, `getMintIxs`, `getRedeemIxs`), `@jup-ag/lend-read` (on-chain reads) ([API vs SDK](https://developers.jup.ag/docs/lend/api-vs-sdk)). npm: `@jup-ag/lend@1.0.0`, `@jup-ag/lend-read@0.0.14`.
- **There is an official "Earn with Privy" guide** using `@privy-io/node` `wallets().solana().signTransaction`, which is exactly our signing path ([Privy Earn](https://developers.jup.ag/docs/lend/wallets/privy-earn)).

### Assets, APY, TVL (live from `GET /lend/v1/earn/tokens`)
Rates are in bps (`totalRate = supplyRate + rewardsRate`). TVL = `totalAssets` / 1e6.

| Market | jlToken mint | totalRate | TVL |
|---|---|---|---|
| USDC | `9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D` | 3.89% (3.65 + 0.24) | 486.4M |
| USDT | `Cmn4v2wipYV41dkakDvCgFJpxhtaaKt11NyWV8pjSE8A` | 3.89% | 16.1M |
| USDS | `j14XLJZSVMcUYpAfajdZRpnfHUpJieZHS4aPektLWvh` | 6.75% | 1.9M |
| USDG | `9fvHrYNw1A8Evpcj7X2yy4k4fT7nNHcA9L6UsamNHAif` | 6.09% (3.10 + 2.99) | 3.3M |
| JupUSD | `7GxATsNMnaC88vdwd2t3mwrFuQwwGvmYPrUQ4D6FotXk` | 5.80% | 38.1M |
| EURC | `GcV9tEj62VncGithz4o4N9x6HWXARxuRgEAYk9zahNA8` | 1.86% | 3.9M |
| USDGO | `7bMB32TVrWYSmH95uSPvhBEZBdq3MTPqmVqxkDdyxHPu` | 8.96% (0.96 + 8.00 rewards) | 4.3M |

PYUSD is not offered. Rewards components are incentives and can vanish, so show supply rate and rewards separately.

### Deposit / withdraw
- Programs: Lending (Earn) `jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9`, Liquidity `jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC` (CPI only), Lend Referral `LrefWFcNXGnLxnQUdKmuJ1U3fUrFBdNkm6xCfVfWwQW` ([CPI doc](https://developers.jup.ag/docs/lend/earn/cpi), [program addresses](https://developers.jup.ag/docs/lend/program-addresses)).
- **Verified live (decoded):** the `/earn/deposit` tx for USDC is a legacy message with **one top-level instruction**: `jup3YeL8…` discriminator `f223c68952e1f2b6` (`deposit`), 17 accounts. This holds even for a freshly generated wallet with no jlUSDC ATA: the program receives `associated_token_program` / `system_program` and creates the recipient account inside CPI. `/earn/withdraw` is also one instruction (`b712469c946da122`, `withdraw`). There is no ComputeBudget ix, no ALT, and no top-level Token/System instruction.
- Withdraw limits: an "Automated Debt Ceiling". "Withdrawals increase every block creating a smoothing curve for withdrawals." ([Earn overview](https://developers.jup.ag/docs/lend/earn)). Live, `liquiditySupplyData` exposes `withdrawable` (USDC: 77.9M withdrawable right now out of 486M), `withdrawalLimit`, `expandPercent`, `expandDuration` (6 h). Large exits can be rate-limited for hours, so treat a partial close as normal.
- No deposit or withdraw fees ([Earn overview](https://developers.jup.ag/docs/lend/earn)).

### Positions
- `GET /lend/v1/earn/positions?users=<wallet>` returns per market `shares`, `underlyingAssets`, `underlyingBalance` (verified live). `GET /earn/earnings` gives cumulative earnings per position. On-chain: jlToken balance × `token_exchange_price` (Lending account), or `@jup-ag/lend-read` `getUserPositions`.

### Revenue
- **Lend Referral** wraps one Earn market in our own branded **xToken**. Users deposit USDC (or jlUSDC) and receive xTokens. The wrapper charges `partnerFeeBps` of users' yield (0 to 1000 bps, i.e. at most 10%). Jupiter's protocol share comes *out of* that fee (max and current 2500 bps, i.e. 25% of the partner fee). Example from the docs: at 10% partner fee, out of 100 units of yield users keep 90, partner gets 7.5, Jupiter 2.5. Jupiter creates the wrapper after the partner form, and the wrapper authority is then transferred to our admin (use a multisig). Audited by Guardian and Cantina. ([Referral overview](https://developers.jup.ag/docs/lend/referral/index), [Fees](https://developers.jup.ag/docs/lend/referral/fees))
- Referral tx shape: optional idempotent ATA create (ATA program) + Lend Referral program ix. `createUserAccounts` defaults to true and `payer` can sponsor rent ([Deposits & withdrawals](https://developers.jup.ag/docs/lend/referral/deposits-and-withdrawals)). That means **no blocked instructions**, but `LrefWF…` must be allowlisted.
- The docs say `npm install @jup-ag/lend-referral-sdk` ([Referral SDK](https://developers.jup.ag/docs/lend/referral/sdk)), but the package returned 404 on the public npm registry on 2026-12-02. It may be unpublished or restricted (unverified). Jupiter can also pause the whole referral protocol, which blocks all exits including the jlToken exit, with no time limit. Show this risk.

### Risks to show
- Smart contract risk (Lending, Liquidity, oracle programs). Utilization and withdrawal-limit smoothing (exits can be delayed). Rewards-rate volatility. With the referral wrapper: one more program, plus the global pause risk above.

### Geo
- Jupiter ToU ("Prohibited Localities"): no interaction with wallets located in or resident of **the United States, the Republic of China, Singapore**, Myanmar, Côte d'Ivoire, Cuba, Crimea/Sevastopol, DRC, Iran, Iraq, Libya, Mali, Nicaragua, North Korea, Somalia, Sudan, Syria, Yemen, Zimbabwe, or any US/UK/EU-sanctioned region. VPN circumvention is banned ([Terms of Use](https://developers.jup.ag/docs/legal/terms-of-use)). The API license puts KYC, AML, sanctions screening and wallet blocking on the licensee (us) (§7.3 to 7.4, [SDK & API License](https://developers.jup.ag/docs/legal/sdk-api-license-agreement)).

### Integration difficulty: **S** (plain Earn), **M** (with the referral wrapper)
- Add `jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9` to `extraPrograms` (and `LrefWFcNXGnLxnQUdKmuJ1U3fUrFBdNkm6xCfVfWwQW` for referral). Nothing conflicts with `solanaGuard` or the Privy DENY rules.
- Prefer `-instructions` or the SDK over the prebuilt tx, so we set our own blockhash and ComputeBudget priority fee (ComputeBudget is already allowlisted).

---

## 2. Kamino Earn (kVaults / Lending Vaults)

### Status, API, SDK
- **Live.** Single-token, curator-managed vaults that allocate across Kamino lending reserves ([How it works](https://docs.kamino.com/products/lending-vaults/how-it-works)).
- REST: base `https://api.kamino.finance`, "No API key required for public endpoints" ([llms.txt](https://docs.kamino.com/llms.txt)). `POST /ktx/kvault/deposit` and `/ktx/kvault/withdraw` with body `{wallet, kvault, amount}`. **`amount` is a UI-decimal string** (`"1.0"` = 1 USDC), unlike Jupiter. The API "returns a pre-built transaction encoded in base64… includes Address Lookup Tables" ([Earn deposit via API](https://docs.kamino.com/build/earn/recipes/earn-via-api), [withdraw](https://docs.kamino.com/build/earn/recipes/earn-withdraw-via-api)). Rate limits are not documented (unverified).
- SDK: `@kamino-finance/klend-sdk` (14.0.1). `KaminoManager`, `KaminoVault.depositIxs(...)` returns `{depositIxs, stakeInFarmIfNeededIxs}`. `withdrawIxs(...)` returns `{unstakeFromFarmIfNeededIxs, withdrawIxs, postWithdrawIxs}`. Each vault has its own LUT ([Deposit and withdraw tutorial](https://docs.kamino.com/build/earn/tutorials/earn-and-withdraw)).

### Assets, APY, TVL
- `GET /kvaults/vaults` lists 201 vaults (verified live). Stable vaults: USDC 115, USDT 12, PYUSD 10, USDS 10, USDG 10. **Many are test or empty vaults**, so we need a curated allowlist.
- APY: `GET /kvaults/vaults/{pubkey}/metrics` returns `apy`, `apy24h/7d/14d/30d/90d/180d/365d`, `sharePrice`, `tokensPerShare`, `tokensAvailable(Usd)`, `tokensInvested(Usd)`, `numberOfHolders`, fee totals ([Get vault APYs](https://docs.kamino.com/build/earn/get-vault-apys)). Quoted APYs are trailing, and displayed APY is net of fees ([Risks](https://docs.kamino.com/products/lending-vaults/risks)).
- Largest stable vaults (live; TVL = `tokensInvestedUsd`; perf/mgmt fee from vault state):

| Vault | Address | Asset | APY now / 30d | TVL | Perf/Mgmt fee | Instantly available |
|---|---|---|---|---|---|---|
| Sentora PYUSD | `A2wsxhA7pF4B2UKVfXocb6TAAP9ipfPJam6oMKgDE5BK` | PYUSD | 5.52% / 7.36% | 106.8M | 10% / 0 | 23.5k |
| RWA USDC | `DWSXb18xZApz29vnQpgR2m6MynCT7PznaXt7Ut7M7KaP` | USDC | 11.40% / 6.22% | 40.2M | 5% / 0 | ~0 |
| Kamino Institutional Commodity Yield | `B5pjfZAiKjyUEuqB2694NHrsjcaM67uuJaWqjzTVtzR6` | USDC | 8.00% / 7.82% | 38.3M | 0 / 0 | ~0 |
| Steakhouse High Yield USDG | `BoZDRc1RDY9FzUZZ19WT4GbtTnnbXQ8AGSU5ByEw3ut5` | USDG | 4.35% / 7.21% | 31.4M | 2.5% / 0 | 22.1k |
| Steakhouse USDC (docs' example) | `HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E` | USDC | 3.97% / 3.56% | 15.9M | 5% / 0 | 102k |
| Plume x Re7 USDC | `HJFEPRRRLBfJBfSJaC69r3nMYskViL9Yy1QLLAqjvnW` | USDC | 5.55% / 8.23% | 11.6M | 10% / 0 | 4.2k |
| Allez USDC | `A1USdzqDHmw5oz97AkqAGLxEQZfFjASZFuy4T6Qdvnpo` | USDC | 8.87% / 5.85% | 9.5M | 5% / 0 | 2.0k |

  The RWA, Institutional and Private Credit vaults show about 0 instantly available. They may be permissioned or illiquid (unverified). Exclude them from a retail product until confirmed.

### Deposit / withdraw
- Programs ([Program addresses](https://docs.kamino.com/build/resources/program-addresses)): kVault `KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd`, Farms `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr`, KLend `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` (CPI from kVault).
- **Verified live (decoded)**, `/ktx/kvault/deposit`, Steakhouse USDC, fresh wallet: v0 message with ALT `9p2oT9J6…3rwu` (the vault LUT) and 4 top-level instructions:
  1. ATA program `CreateIdempotent` (share-token ATA)
  2. kVault `deposit` (`f223c68952e1f2b6`)
  3. Farms (init user state, `6f11b9fa…`)
  4. Farms (stake shares, `ceb0ca12…`)
- `/ktx/kvault/withdraw`, fresh wallet: ATA `CreateIdempotent` + kVault withdraw (`1383709b…`). For a holder with farm-staked shares, the SDK prepends Farms unstake ([tutorial](https://docs.kamino.com/build/earn/tutorials/earn-and-withdraw)).
- **SDK source (`klend-sdk` 14.0.1, `src/classes/vault.ts` `buildShareExitIxs`):** when the withdraw burns all user shares (`canBurnAllUserShares`, a single reserve leg), it appends `getCloseAccountInstruction` on the user's **share ATA** to `postWithdrawIxs` as a **top-level SPL Token CloseAccount**. With `closeUserStateIfPossible` it also closes the Farms user state (a Farms-program ix, which is fine). For SOL vaults it also adds System Transfer + SyncNative on deposit and CloseAccount (unwrap) on withdraw. That is irrelevant for stables, but it means SOL vaults would be blocked. We did not verify whether the REST API's full-exit tx also includes the CloseAccount (we could not get a holder wallet past public-RPC rate limits). Assume yes (unverified).
- Optional `memo` adds a Memo-program ix (not allowlisted). Don't pass `memo`.
- Withdrawals: vaults keep an unallocated buffer ("typically 5–10%") for instant exits. Beyond that, capital is recalled from reserves, and "a withdrawal may be delayed until borrowers repay" in high utilization ([How it works](https://docs.kamino.com/products/lending-vaults/how-it-works)). Live buffers are often far below 5% (Steakhouse USDC: 102k of 15.9M = 0.6%).
- Fees: performance fee (on yield) and AUM fee to the curator, no deposit fee, and a per-vault **withdrawal penalty** credited back to the vault ([Curators & Fees](https://docs.kamino.com/products/lending-vaults/curators)). Vault state also has `minDepositAmount`, `minWithdrawAmount`, `depositCap`.

### Positions
- `GET /kvaults/users/{pubkey}/positions` (listed in [llms.txt](https://docs.kamino.com/llms.txt)). Also `/kvaults/{vault}/users/{owner}/pnl`, `/kvaults/users/{owner}/vaults/{vault}/metrics/history` ([User position data](https://docs.kamino.com/build/developers/earn/data/user-position-data)). Portfolio API covers everything Kamino in one call ([llms.txt](https://docs.kamino.com/llms.txt)).
- **Watch out:** shares are staked into a Farm on deposit, so the wallet's share-token balance can be 0 while the position is non-zero. SDK `vault.getUserShares(owner)` returns `totalShares` (unstaked + staked). Value = totalShares × `tokensPerShare`.

### Revenue
- **No integrator, referral or partner fee on Earn deposits found.** Kamino's referral system (referrer state, short URL) pays referrers a share of protocol fees from **borrow, repay and flash-loan** activity, not vault deposits ([Deposit with Referral](https://docs.kamino.com/build/developers/borrow/operations/advanced-concepts/deposit-with-referral), [Referral code setup](https://docs.kamino.com/build/developers/borrow/operations/advanced-concepts/referrer-setup)).
- Documented path to revenue: **create our own vault** and set performance and management fees ([Create a Vault](https://docs.kamino.com/build/earn/tutorials/creating-a-vault)). This makes us a curator, which brings allocation duty, a bot ([Kamino Vault Bot](https://docs.kamino.com/build/earn/kamino-vault-bot)), insurance-pool expectations and likely regulatory weight. Wallet distribution deals exist (for example a Binance Wallet integration, [Solana Compass](https://solanacompass.com/news/kamino-vaults-cross-100m-in-deposits-from-binance-wallet-users)), but their terms are not public (unverified). Ask Kamino BD.

### Risks to show
- **Curator risk.** "No governance process governs individual allocation decisions", and depositors bear every future allocation decision. Check for an Insurance Pool (curator capital locked with a cooldown) and Whitelisted Reserves ([Curators](https://docs.kamino.com/products/lending-vaults/curators), [Risks](https://docs.kamino.com/products/lending-vaults/risks)).
- Lending-market bad debt is socialized pro rata to the vault's reserve share. The docs cite "20 external security reviews and no bad debt history to date" ([Risks](https://docs.kamino.com/products/lending-vaults/risks)).
- Liquidity and utilization lockups (above), fee drag, and RWA or private-credit vault exposure.

### Geo
- Kamino ToS (operator StroudGlobal S.A., Panama, last updated 2026-08-07): prohibits **U.S. Persons, UK Persons and Panama Persons**, plus sanctioned persons and locations (Belarus, Côte d'Ivoire, Cuba, DRC, Iran, Iraq, Libya, Mali, Myanmar, Nicaragua, North Korea, Russia, Somalia, Sudan, Syria, Yemen, Zimbabwe, Crimea/Sevastopol/Donetsk/Luhansk). The site may screen by IP or wallet ([kamino.com/terms](https://kamino.com/terms), read via a reader proxy). The UK exclusion is stricter than Jupiter's.

### Integration difficulty: **M**
- Allowlist `KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd` and `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` (ATA, Token and ComputeBudget are already in `SOLANA_BASE_PROGRAMS`).
- **Blocker on `closeAll`:** the top-level Token `CloseAccount` on a full exit is denied by both `solanaGuard` (`TOKEN_DENY[9]`) and the Privy DENY rule. Options:
  1. **Strip it.** Drop CloseAccount ixs from `postWithdrawIxs` (SDK) or from the decompiled API message. The empty share ATA stays, costing about 0.002 SOL of rent until a later cleanup. This is the simplest fix.
  2. Leave one share-lamport behind (withdraw `totalShares − 1`), so `canBurnAllUserShares` is false. This leaves dust, which is ugly.
  3. Add a narrow guard exception (CloseAccount where owner == user, destination == user, account == user's ATA of an allowlisted share mint). Privy's policy engine can't express this, so we would also have to relax the Privy DENY. Not recommended.
- v0 + ALT: Privy's Solana policy engine **cannot resolve ALT addresses** ([Privy policy docs](https://docs.privy.io/controls/policies/example-policies/solana), as summarized by search; verify). Program IDs must be static account keys, so the `programId` allowlist still works, and our guard also reads only `staticAccounts`. This matches the current Jupiter swap path.
- Need a curated vault allowlist (exclude test, permissioned and illiquid vaults), farm-aware position reads, and UI-decimal amounts.

---

## 3. Meteora Dynamic Vault

### Status
- **Legacy.** "Dynamic Vault is a legacy product. Supported strategies are limited by the deployed program and current operator configuration." ([What is Dynamic Vault](https://docs.meteora.ag/legacy-products/dynamic-vault/what-is-dynamic-vault)). No replacement product is named. Meteora's current product line is DLMM, DAMM v2 and DBC (all AMM or launch products). DAMM v2 does not use Dynamic Vaults, and the vault's main historical consumer (DAMM v1) is also under "legacy products" ([llms.txt](https://docs.meteora.ag/llms.txt)). **Meteora has no current single-asset stablecoin earn product.**
- Program `mercurial-vault` 0.9.4 **removed the marginfi, Kamino and Solend strategies and added Jupiter Lend**. 0.9.5 (current) is live ([Changelog](https://docs.meteora.ag/developer-guides/dynamic-vault/changelog)). "JupLend is the only external lending strategy handler implemented", and other `StrategyType` variants "panic as unsupported" ([Access and limits](https://docs.meteora.ag/legacy-products/dynamic-vault/access-and-limits)).
- **Live state (verified, `GET https://merv2-api.meteora.ag/vault_state/<USDC>`):** vault `3ESUFCnRNgZ7Mn2mPPUMmXYaKU8jpnV9VtA17M7t2mHQ`, LP mint `3RpEekjLE5cdcG15YcXJUpxSepemvq2FpmMcgo342BwC`, `total_amount` 8.88M USDC, `token_amount` 8.88M (all in reserve), JupLend strategy `liquidity: 1`, `is_monitoring: false`, vault `closest_apy: 0.0`. `/apy_state` shows the JupLend strategy itself at 3.97%, but the vault is not deploying to it. USDT vault: 449k. **Effectively 0% yield today.**

### API / SDK
- SDK `@meteora-ag/vault-sdk` 2.4.0. `VaultImpl.create(connection, tokenMint, {affiliateId?})`, `deposit(owner, amount)` and `withdraw(owner, lpAmount)` return unsigned legacy `Transaction`s. Note that `withdraw` takes **LP units**, not underlying ([TS SDK reference](https://docs.meteora.ag/developer-guides/dynamic-vault/typescript-sdk/reference)). There is no tx-building REST API. The data API at `https://merv2-api.meteora.ag` (`/vault_info`, `/vault_state/{mint}`, `/apy_state/{mint}`, `/virtual_price/{mint}/{strategy}`) declares no rate limit ([Data API overview](https://docs.meteora.ag/developer-guides/dynamic-vault/api-reference/overview)).
- Program `24Uqj9JCLxUeoC3hGfh5W3s9FM9uCHDS2SG3LYwBpyTi`, affiliate program `GacY9YuN16HNRTy7ZWwULPccwvfFSBeNLuAQP7y38Du3`.

### Deposit / withdraw instructions (from SDK 2.4.0 source, `dist/cjs/src/vault/index.js`)
- SPL stablecoin: `createAssociatedTokenAccountInstruction` (non-idempotent, only if the ATA is missing) + Vault `deposit`. Withdraw is the same plus `withdraw` (from reserve) or `withdrawDirectlyFromStrategy` (when the reserve is short). Neither is blocked by the guard.
- SOL vault: `SystemProgram.transfer` + SyncNative (wrap), and CloseAccount (unwrap), which **would be blocked**. Not relevant for stables.
- Withdrawals depend on reserve or strategy liquidity. Slippage is enforced via `minimum_lp_token_amount` / `min_out_amount`. Deposits can be disabled by the admin (`enabled`), but withdrawals cannot ([Access and limits](https://docs.meteora.ag/legacy-products/dynamic-vault/access-and-limits)).

### Positions
- SDK `getUserBalance(owner)` (LP) × the vault's unlocked amount / LP supply (or `virtual_price` from the API). Profit is "locked" and released over time (locked-profit degradation).

### Revenue
- The affiliate program for Dynamic Vault is **"currently on hold until further notice"** (per Meteora docs pages surfaced by search; the old affiliate pages now 404) ([search result: affiliate program page](https://docs.meteora.ag/integration/dynamic-vault-integration/affiliate-program-for-dynamic-vault)). When it ran, fees were paid off-chain. The SDK still carries `affiliateId` support.

### Risks
- "Variable yield… Strategy risk… Liquidity risk… Operator risk… Program risk", "Yield is not guaranteed" ([What is Dynamic Vault](https://docs.meteora.ag/legacy-products/dynamic-vault/what-is-dynamic-vault)). Add the legacy, unmonitored status. The performance fee is minted as LP to a Meteora fee vault, which stacks on top of Jupiter Lend's yield.

### Geo
- Not researched (unverified). Meteora is not worth integrating, so we didn't pursue it.

### Integration difficulty: **S technically, not recommended**
- No guard conflicts for USDC/USDT (allowlist `24Uqj9…`). But it's legacy, the yield is 0 today, the only strategy is Jupiter Lend (so integrating Jupiter Lend directly is strictly better: higher yield, one fewer program, one fewer fee layer), and there is no partner revenue.

---

## Cross-venue implementation notes

- **Privy policy:** `buildSolanaServerPolicy(extraPrograms)` already accepts extra programs. Add the venue programs there **and** to the guard's `allowedPrograms` (`apps/backend/src/server.ts` passes `[...SOLANA_BASE_PROGRAMS, ...extraPrograms]`). Program list:
  - Jupiter Lend: `jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9` (+ `LrefWFcNXGnLxnQUdKmuJ1U3fUrFBdNkm6xCfVfWwQW` for referral)
  - Kamino: `KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd`, `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr`
  - (Meteora `24Uqj9JCLxUeoC3hGfh5W3s9FM9uCHDS2SG3LYwBpyTi`, if ever)
- Transfers, approvals and burns inside venue CPIs are invisible to both the guard (top-level only) and Privy (top-level program check), which is fine. None of the stablecoin deposit flows uses a top-level Approve or Transfer.
- Fee payer must equal the user's wallet (guard check). All three venues build with the user as fee payer.
- Liquidity-aware closes: all three can return less than requested in stress. `closeAll` should report `partial` and the UI should show "withdrawable now" from `venueData`.
- Paper mode: keep a shares ledger and mark it with the live mainnet share price. This gives realized yield for free and needs no APY simulation.
