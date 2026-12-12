# Monktrader

**Vibe investing.** Say what you think in one line. Monktrader turns it into a basket, and one "Want me to buy it?"
later the orders go out across venues. The venues that receive the orders pay to receive them.

## Long Tail entry: Stock Risk Desk

**Track:** Trading & Financial Markets · **Live:** https://monktrader-solana-web.fly.dev/desk · **Code:** [`apps/web/src/screens/Desk.tsx`](apps/web/src/screens/Desk.tsx), [`apps/web/api/desk/`](apps/web/api/desk/)

One tokenized stock is issued on several chains. TSLAx has contracts on Solana, Ethereum, BNB Chain, Arbitrum, Mantle
and TON, and trades on centralized exchanges too. The Stock Risk Desk puts every copy side by side with CoinGecko data
and answers two questions with live mainnet data: **are the numbers right, and can you see the risk?**

What it found on 12 Dec 2026 at about 13:50 UTC (the screenshots below), for TSLAx against CoinGecko's market price of
$352.21: the Solana copy traded at $353.01 (+0.23%) with $2.0M in pools. The Ethereum copy traded at $361.30 (+2.58%)
with $2,018 in pools, and the BNB Chain copy at $367.48 (+4.34%) with $556. NVDAx, SPCXx and COINx looked the same
that day: only Solana tracks the market within a fraction of a percent with real depth behind it, and elsewhere the
same stock is about 3 to 14% off in pools under $15,000. Solana isn't the cheapest place for every order, though.
Earlier that day, a $1,000 TSLAx order came out about 0.02% cheaper on Bybit or Kraken (estimated, before their
trading fees) than Jupiter's quote on Solana. At 13:50 UTC Jupiter on Solana filled best at every size, and at $50,000
it paid $352.71 a share against Bybit's $353.36.

1. **Price check.** For every xStock Kamino lends against: CoinGecko's market price, CoinGecko's Solana DEX price and
   Kamino's oracle price side by side, with the gap between them. Kamino liquidates at its oracle price, so the gap is
   risk you won't see on a price chart. On weekends the oracle holds Friday's close while the tokens keep trading on
   Solana. On Saturday 12 Dec 2026, Kamino's MSTRx oracle held $60.19 while CoinGecko's market price was $62.64, so
   the oracle sat 3.9% under the market.
2. **Where to buy.** Every chain CoinGecko lists the stock's contract on, and its largest exchange markets, ranked by
   what an order of $1,000, $5,000, $10,000 or $50,000 would actually pay. Solana fills are live Jupiter quotes for the
   exact size; other chains are estimated from CoinGecko's pool liquidity and exchanges from CoinGecko's 2% order book
   depth. Buy on Solana with practice money by hand, or set a one-shot rule that buys once the Solana fill is 0.2, 0.5
   or 1% under the market.
3. **Loop risk.** Pick a leverage and the desk shows the liquidation price, the fall that liquidates and the net
   carry. Then it replays a year of CoinGecko daily closes through that loop: open it on each day, hold 30 days, and
   count how many ended in liquidation (red dots on the chart). TSLAx at 2× in the xStocks market: liquidated in 18 of
   336 windows.
4. **LP check.** $1,000 in each of the stock's largest Meteora DLMM pools over the last 30 days: fees earned against
   the price-move loss, from CoinGecko pool candles.
5. **Practice book and wallet check.** Buy shares or open a loop with $10,000 of practice money. Shares are marked to
   CoinGecko's Solana DEX price, loops to Kamino's oracle. Paste any Solana address to see which of its tokenized
   stocks could back a loan and how far each could fall.

Practice money only. Nothing on the page signs or sends a transaction. Every number the desk works out itself carries
a "Monktrader calc" tag so nobody reads it as a CoinGecko field. Monktrader is not affiliated with CoinGecko.

| Price check | Where to buy |
| --- | --- |
| ![Price check: CoinGecko market, CoinGecko Solana DEX and Kamino oracle prices](docs/long-tail/price-check.png) | ![Where to buy: the same stock on every chain and exchange, ranked by fill for the order size](docs/long-tail/where-to-buy.png) |
| **Loop risk and the year replayed** | **LP check** |
| ![Loop risk: liquidation price, cushion and a one-year backtest](docs/long-tail/loop-risk.png) | ![LP check: Meteora pool fees against price-move loss](docs/long-tail/lp-check.png) |
| **Loop risk on a phone** | |
| ![The desk on a phone](docs/long-tail/phone.png) | |

### What was built from 1 Dec

The rest of Monktrader (the one-line-to-basket agent, quotes, wallet setup) is the team's app and is not part of this
entry. The Stock Risk Desk is a separate feature built for Long Tail in December 2026:

- the `/desk` page: [`Desk.tsx`](apps/web/src/screens/Desk.tsx), [`desk.css`](apps/web/src/screens/desk.css), a link from Home and the menu
- the "With CoinGecko" section on Home ([`Home.tsx`](apps/web/src/screens/Home.tsx)): a dated TSLAx snapshot across chains and what the desk does
- five server functions in [`apps/web/api/desk/`](apps/web/api/desk/) (`stocks`, `venues`, `history`, `pools`, `wallet`) and their clients for CoinGecko, Jupiter, Kamino, Meteora and Solana RPC in [`apps/web/api/_lib/`](apps/web/api/_lib/)
- the risk math in [`apps/web/src/lib/risk.ts`](apps/web/src/lib/risk.ts) (fill estimates and venue ranking, liquidation price, cushion, carry, loop and pool backtests) and the practice book with auto-buy rules in [`apps/web/src/lib/desk.ts`](apps/web/src/lib/desk.ts)
- a Vite dev plugin so `npm run dev` serves the same functions locally

### Setup

```bash
cd apps/web
cp .env.example .env.local    # put your CoinGecko key in COINGECKO_API_KEY (server only, never commit it)
npm install
npm run dev                   # then open http://localhost:5173/desk
```

The desk needs no wallet, login or other backend. [`.env.example`](apps/web/.env.example) lists its three settings:
`COINGECKO_API_KEY`, `COINGECKO_API_PLAN` (`pro` for the hackathon's Analyst key, `demo` for a free Demo key) and an
optional `SOLANA_RPC_URL` (defaults to the public mainnet RPC). Without a key the desk still runs on CoinGecko's keyless
API, but onchain prices, pool candles and wallet balances are missing, and the page says which.

The live desk runs on Fly: the web image bundles the functions in `apps/web/api/desk/` into one Node process
([`server/desk.ts`](apps/web/server/desk.ts)) beside nginx, which passes `/api/desk/*` to it. `COINGECKO_API_KEY` and
`COINGECKO_API_PLAN` are Fly secrets. On Vercel the same files deploy as functions as they are.

### How CoinGecko API is used

CoinGecko is where every market number on the desk starts. The key is read on the server only
([`api/_lib/coingecko.ts`](apps/web/api/_lib/coingecko.ts)); the browser only ever calls `/api/desk/*`.

| Endpoint | What the desk takes from it | Where it shows |
| --- | --- | --- |
| `/coins/list?include_platform=true` | Each xStock's Solana mint matched to its CoinGecko coin | Every section |
| `/coins/markets` | Market price, 24 h change, volume, market cap and logo | Price check: Market |
| `/onchain/simple/networks/solana/token_price/{mints}` | Price on Solana DEXs, with 24 h volume and liquidity | Price check: Solana DEX |
| `/coins/{id}` | The stock's contract and decimals on every chain, and its market price | Where to buy |
| `/onchain/simple/networks/{network}/token_price/{address}` | The same stock's price and pool liquidity on each other chain (Ethereum, BNB Chain, Arbitrum, Mantle, TON and more) | Where to buy: chain rows |
| `/coins/{id}/tickers?depth=true` | Exchange prices, bid-ask spread and the order book depth to +2% | Where to buy: exchange rows |
| `/coins/{id}/market_chart?days=365&interval=daily` | A year of daily closes | Loop risk: the year replayed and its chart |
| `/onchain/networks/solana/pools/{pool}/ohlcv/day` | 30 daily candles per Meteora pool, in USD and in the pool's other token | LP check: fees and price-move loss |
| `/onchain/wallets/{address}/balances?networks=solana` | A wallet's holdings and their values | Wallet check |

Each section names CoinGecko next to its data, links to CoinGecko (and GeckoTerminal for onchain data), and the page
ends with "Data provided by CoinGecko". Fill estimates, venue rankings, liquidation prices, cushions, carry, backtests
and pool results are Monktrader calculations from that data and are labelled as such.

### How Solana is used

- **Tokenized stocks are SPL tokens on Solana.** The desk keys everything by xStock mint (TSLAx is
  `XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB`): CoinGecko coins, DEX prices, Kamino reserves and Meteora pools.
- **Solana is where the copies track the market.** The where-to-buy table shows it live: the Solana copy sits within
  a fraction of a percent of CoinGecko's market price with about $2M in pools, while the Ethereum and BNB Chain copies sit several
  percent off in pools of a few thousand dollars.
- **Jupiter quotes for the real fill.** For the Solana row the server asks Jupiter's keyless quote API
  ([`api/_lib/jupiter.ts`](apps/web/api/_lib/jupiter.ts)) what buying the exact order size with USDC would get,
  routed across Solana DEXs (GoonFi, Raydium CLMM, Orca Whirlpool, Meteora DLMM), after swap fees. Quotes only;
  nothing is swapped.
- **Kamino lending.** Loop terms (max LTV, borrow and supply rates, what is left to borrow) come from Kamino's API for
  its two stock markets (xStocks Market and Sentora), and oracle prices from Kamino's Scope feed.
- **Reading Kamino reserve accounts on mainnet.** Kamino's API doesn't give the liquidation threshold, and the
  liquidation price depends on it. So the desk reads each stock's reserve account (program
  `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD`) with one `getMultipleAccounts` call and decodes the threshold from
  the account data (byte 4873). It trusts the value only when the max LTV byte next to it (4872) matches Kamino's API;
  otherwise the page shows n/a. Each reserve links to Solscan.
- **Meteora DLMM pools.** The stock's largest pools with TVL, base fee, protocol share and bin step.
- **Any Solana wallet.** The wallet check takes a Solana address (the connected wallet if there is one) and reads it.
  Nothing is signed.

### Known limits

- The year replayed uses daily closes, so it misses moves inside a day. The real liquidation count can only be higher.
- The LP price-move loss uses the full-range formula. A tight DLMM range loses more once the price leaves it, so treat
  it as the least you'd lose. Dynamic fees aren't counted.
- Exchange fills are estimated from the spread and 2% depth CoinGecko reports, assuming even depth, and leave out
  trading fees (often 0.1% or less), so small orders there look slightly cheaper than they are. Jupiter fills include
  swap fees.
- Other chains' fills treat all the pool liquidity as one full-range pool. Concentrated pools can fill a little better
  near the price and much worse past their range.
- Auto-buy rules are checked only while the desk is open, once a minute with fresh prices. They are a practice tool,
  not a standing order.
- The practice book is kept in the browser (`localStorage`).

## Team

Planning docs and meeting minutes live in the team's private [Agentic-AdFi repo](https://github.com/soarewee/Agentic-AdFi) (Korean).

- [Monktrader planning doc](https://github.com/soarewee/Agentic-AdFi/blob/main/docs/product/candidates/monktrader.md): what is decided, what is open, and the execution pipeline diagram
- [Product intro](https://github.com/soarewee/Agentic-AdFi/blob/main/docs/product/candidates/monktrader-intro.md)
- [Ad pricing for venues](https://github.com/soarewee/Agentic-AdFi/blob/main/docs/product/candidates/monktrader-pricing.md): what a venue pays and gets, and whether each venue lets us mark an order as ours (proposal)
- [Roadmap and who does what](https://github.com/soarewee/Agentic-AdFi/blob/main/docs/product/candidates/monktrader-roadmap.md) (proposal)
- [Model research](https://github.com/soarewee/Agentic-AdFi/blob/main/docs/product/research/2026-11-monktrader-models/README.md): candidates on OpenRouter and the experiment plan
- [`docs/adfi-order-domain.md`](docs/adfi-order-domain.md): how this app implements the [AdFi v2 draft](https://github.com/soarewee/Agentic-AdFi/blob/main/docs/product/spec/adfi-v2-draft.md): the cost model for orders and the Hyperliquid binding
- [Weekly minutes](https://github.com/soarewee/Agentic-AdFi/blob/main/docs/team/meetings/)
- [`docs/weekly/`](docs/weekly/): what each part shipped that week and what the other teams need to do about it (Korean)

## Layout

| Path | What | Owner |
| --- | --- | --- |
| [`apps/agent/`](apps/agent/) | The agent: one line in, a sourced basket out, and a quote with the sponsored venue attached | 석희 |
| [`apps/backend/`](apps/backend/) | Finance backend: quotes, paper fills, approval and live orders, positions and close-all, Privy Solana wallets, the category routers (perp, spot, earn, prediction) and the product catalog | moyed |
| [`apps/web/`](apps/web/) | Web app: home, chat, basket, quote and approval screens, wallet setup | 혜성, 성우 |

```
user ─▶ web app ─▶ agent (one line → basket → quote with sponsor)
            │          │
            │          └─▶ finance backend (quotes at real prices)
            └─▶ finance backend (paper fill, or live after approval)
                    │
                    ├─ perp        ─▶ Phoenix · Pacifica
                    ├─ spot        ─▶ Jupiter · Raydium
                    ├─ earn        ─▶ Jupiter Lend · Kamino
                    └─ prediction  ─▶ Jupiter Prediction
```

Each category router quotes every venue that serves the product and picks the best one for the user; a sponsored
venue wins only when it is as good (within a configured premium).

## Development

```bash
pnpm install     # also installs the commit message hook
pnpm dev         # the agent on :8790 and the web app on :5173, with the web app pointed at that agent
pnpm typecheck
pnpm test
```

`pnpm dev` needs a model in `apps/agent/.env` (`MONK_LLM_BASE_URL`, `MONK_LLM_API_KEY`, `MONK_LLM_MODEL`). Login, quotes
and orders in the web app also need `VITE_PRIVY_APP_ID` in `apps/web/.env.local`.

`pnpm dev` does not start the finance backend. Without `VITE_API_URL` the web app calls the deployed API. To use a
local backend, run `pnpm --filter @monktrader/backend dev` (`:8787`, see [`apps/backend`](apps/backend/README.md)) and
set `VITE_API_URL=http://localhost:8787` in `apps/web/.env.local`.

This repository is the Solana build for the Busan Blockchain Hackathon. The agent only proposes legs on Solana rails
(`MONK_RAILS`, see [`apps/agent`](apps/agent/README.md#solana-only)).

Requires Node.js 20+ (`apps/backend` needs 22+) and pnpm 9+. How to run each app and its environment variables are in the app's own README. Commit rules are in [`CONTRIBUTING.md`](CONTRIBUTING.md), instructions for coding
agents in [`AGENTS.md`](AGENTS.md). Never commit `.env` or private keys.
