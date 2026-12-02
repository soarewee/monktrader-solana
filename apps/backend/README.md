# apps/backend

The finance backend. It takes the basket the agent built, quotes it at real prices, runs paper fills, and places
live orders once the user approves. Positions and PnL, moving funds between Hyperliquid and Solana, and delegated
signing with Privy wallets live here too. Owner: moyed.

- API: https://api-production-a89525e1.up.railway.app (every `/v1` call needs the user's Privy access token)
- Demo: https://demo-production-a6587988.up.railway.app/ (the [`demo/`](demo/) folder here)
- The server runs in **paper mode** by default. Live trading opens only when a person turns on two server settings.

## Docs

| Doc | For | What |
| --- | --- | --- |
| [`docs/frontend-guide.md`](docs/frontend-guide.md) | Web app | Privy setup, onboarding steps, quote, paper, approval and live execution, close-all, what to show per error code |
| [`docs/api.md`](docs/api.md) | Web app, agent | Request and response per endpoint |
| [`docs/deploy.md`](docs/deploy.md) | Backend | Railway deploy, server variables, how to turn on live trading, DB |
| [`CLAUDE.md`](CLAUDE.md) | Backend, coding agents | Decisions per rail and why, gotchas found by measuring, progress |

## What it covers

| Rail | Products | Long/short |
| --- | --- | --- |
| `hyperliquid` | Crypto perps, trade.xyz `xyz:` (US and Asian stocks, indices, commodities, FX), EntropyIO `io:` (small caps, private companies), Paragon `para:` (mid caps, crypto indices, Treasury rates) | Both |
| `jupiter-swap` | Solana tokens, xStocks and Ondo stock tokens (Jupiter-verified tokens only) | Long only |
| `prediction` | Prediction market router: Polymarket direct (Polygon, session key) and Limitless (Base, the user's wallet); Opinion for comparison only | Buy Yes/No |
| `jupiter-prediction` | Polymarket via the Jupiter Prediction API (beta), kept as the fallback path. Kalshi: sell and claim only (Jupiter stopped Kalshi buys) | Buy Yes/No |

The **product catalog** (`src/catalog/`, `GET /v1/catalog/*`) is the menu of everything above, synced from the
venues into Postgres once a day and on demand. The agent picks legs from it, and fine-tuning sets are built from its
dated snapshots. It holds no prices: on every quote the backend still looks up each leg's `productId` at the venue
and checks it. The checks against fake tokens and mislabeled asset classes are under Gotchas in [`CLAUDE.md`](CLAUDE.md).

## Layout

```
src/
  api/         HTTP API (Hono): auth, basket quote, paper, approve and execute, positions, close-all, onboarding, funding, catalog
  catalog/     Product catalog: venue listings → Postgres, sync job, search
  domain/      Basket, leg and quote types (zod). The contract with the agent
  engine/      Basket validation, quote bundling, paper fills and PnL, the live executor
  rails/       Rail adapters. All follow quote → buildTx → (paper | sign+send) → positions
  funding/     Balance allocation, CCTP (Solana ↔ HyperCore, Solana → Polygon for Polymarket)
  onboarding/  Delegate signing → first deposit → switch to a unified account
  privy/       Server signing policies
  signers/     Privy server signer, local dev key signer
  db/          Postgres (migrates on boot)
test/          Unit tests (vitest). test/live and test/pg run separately
scripts/       One-off scripts: testnet and mainnet smoke runs, Privy policy setup
demo/          Demo screen for checking the backend (Vite + React). Not the web app
```

## Development

```bash
pnpm install                         # once, at the repo root
cp apps/backend/.env.example apps/backend/.env   # get the values from the team's secret manager
pnpm --filter @monktrader/backend dev            # http://localhost:8787
pnpm --filter @monktrader/backend test
pnpm --filter @monktrader/backend paper examples/baskets/ai-bubble-pops.json   # paper run without a server
pnpm --filter @monktrader/backend catalog:sync    # one catalog sync into DATABASE_URL (in-memory dry run without it)
pnpm --filter @monktrader/backend test:pg         # Postgres tests (docker postgres on :55432, db test)
```

Requires Node.js 22+. Scripts that touch real money (`scripts/mainnet-*.ts`) run only when explicitly enabled by
environment variables. Never commit `.env`, `.env.devwallets` or `keys/`.

The Docker build for deploys uses only this folder and installs with `npm ci`, which is why `package-lock.json`
sits here. When you change dependencies, run `npm install --package-lock-only` in this folder to keep it in sync.

## Not done yet

- Weight cap on private-company legs: whether `io:ANTH`, `io:OAI` and PreStocks tokens are classed as `private`
  and capped, or only carry a warning, is not decided.
- Live fills on `io:` and `para:` are not verified yet (paper quotes are).
- Limitless live trading waits for the partner token and a Privy policy update; Base funding and Limitless close-all are not built.
- The Jupiter integrator fee (referral account) and the Hyperliquid builder wallet will be created right before launch.
