# apps/backend

The finance backend for the Solana build (Busan Blockchain Hackathon). It takes the basket the agent built, quotes
each leg on every Solana venue that serves it, runs paper fills, and places live orders once the user approves.
Positions and close-all live here too. The server holds no key that can sign for a user: every live order is signed
by the user in their own wallet, in the browser (`src/signers/browser.ts`). Owner: moyed.

- Every `/v1` call needs the user's Privy access token (or `x-dev-user` in local dev mode).
- The server runs in **paper mode** by default. Live trading opens only when `EXECUTION_MODE=live` and
  `ALLOW_LIVE_TRADING=true` are both set.

## Docs

| Doc | For | What |
| --- | --- | --- |
| [`docs/frontend-guide.md`](docs/frontend-guide.md) | Web app | Privy setup, onboarding stages, quote, paper, approval and live execution, close-all, what to show per error code |
| [`docs/api.md`](docs/api.md) | Web app, agent | Request and response per endpoint |
| [`docs/deploy.md`](docs/deploy.md) | Backend | Railway deploy and server variables (written for the earlier multi-chain build; not updated yet) |
| [`CLAUDE.md`](CLAUDE.md) | Backend, coding agents | Decisions per rail and venue and why, gotchas found by measuring, live verification (Korean) |

## What it covers

There is one rail per product category. Each rail is a router (`CategoryRouter`) over the venues that serve it.

| Rail | Venues | Product key (`productId`) | Long/short |
| --- | --- | --- | --- |
| `perp` | Phoenix, Pacifica | Canonical underlying: `SOL`, `NVDA`, `GOLD` | Both |
| `spot` | Jupiter, Raydium | Token mint (Jupiter-verified tokens only) | Long only |
| `earn` | Jupiter Lend, Kamino (curated vaults) | Stablecoin mint; legs are `assetClass: "cash"` | Deposit only |
| `prediction` | Jupiter Prediction (beta) | Jupiter market id | Buy Yes/No |

How a venue is picked: the router quotes every venue that lists the product and takes the lowest score (price per
unit with fees and one-off costs, or the highest APY for earn). A sponsored venue (`SPONSORED_VENUES`) wins only if
its score is within `MAX_SPONSOR_PREMIUM_BPS` of the best (default 0). The quote names the venue it picked
(`quote.venue`) and the ones it didn't (`quote.alternatives`). After approval, execution re-quotes only that venue.

Margin at Phoenix and Pacifica stays at the venue after a close. The server never signs withdrawals from them, so the
idle margin shows up as a `collateral` position and the next order uses it first.

The **product catalog** (`src/catalog/`, `GET /v1/catalog/*`) is the menu of everything above, synced from the venues
into Postgres once a day and on demand. Rows are keyed by (rail, venue, product). The agent picks legs from it. It
holds no prices: every quote still goes to the venues live.

## Layout

```
src/
  api/         HTTP API (Hono): auth, basket quote, paper, approve and execute, positions, close-all, onboarding, funding plan, catalog
  catalog/     Product catalog: venue listings → Postgres, sync job, search
  domain/      Basket, leg and quote types (zod). The contract with the agent
  engine/      Basket validation, quote bundling, paper fills and PnL, the live executor
  rails/
    router/    CategoryRouter: quote every venue, pick the best, pin it in the quote
    perp/      Phoenix, Pacifica, perp symbol aliases
    spot/      Jupiter, Raydium
    earn/      Jupiter Lend, Kamino
    prediction/  Jupiter Prediction
    jupiter/   Jupiter API client and verified-token registry
  funding/     Wallet balances and the funding plan (USDC the basket needs vs. USDC in the wallet)
  onboarding/  Solana stages: needs_terms → needs_funding → ready
  privy/       Privy client
  signers/     Browser signing sessions, local dev key signer, pre-sign guards and the program allowlist
  lib/         HTTP, Solana tx compile and send helpers
  db/          Postgres (migrates on boot)
test/          Unit tests (vitest). test/live and test/pg run separately
scripts/       smoke.ts (live run against a local server)
```

## Development

```bash
pnpm install                         # once, at the repo root
cp apps/backend/.env.example apps/backend/.env   # get the values from the team's secret manager
pnpm --filter @monktrader/backend dev            # http://localhost:8787
pnpm --filter @monktrader/backend test
pnpm --filter @monktrader/backend typecheck
pnpm --filter @monktrader/backend paper examples/baskets/ai-bubble-pops.json   # paper run without a server
pnpm --filter @monktrader/backend catalog:sync    # one catalog sync into DATABASE_URL (in-memory dry run without it)
pnpm --filter @monktrader/backend test:pg         # Postgres tests (docker postgres on :55432, db test)
pnpm --filter @monktrader/backend test:live       # read-only tests against live Jupiter
```

Requires Node.js 22+. Never commit `.env` or `keys/`.

### Live orders from your machine

With `AUTH_MODE=dev`, the dev key at `DEV_SOL_KEYPAIR_PATH` signs live orders. It is wrapped in `GuardedSolanaSigner`,
so it runs the same pre-sign checks as the Privy signer. Real money: keep small amounts in the dev wallet.

```bash
cd apps/backend
AUTH_MODE=dev EXECUTION_MODE=live ALLOW_LIVE_TRADING=true npx tsx src/server.ts

# in another shell: quote → approve → execute, then close everything (--close)
ALLOW_LIVE_TRADING=true npx tsx scripts/smoke.ts spot <mint> 2 --close
ALLOW_LIVE_TRADING=true npx tsx scripts/smoke.ts perp SOL 12 --venue pacifica --side short --close
ALLOW_LIVE_TRADING=true npx tsx scripts/smoke.ts earn <usdc mint> 5 --close
npx tsx scripts/smoke.ts perp SOL 10 --quote-only     # quote only, nothing signed
```

`smoke.ts` prints the venue picked, the alternatives, the fill, the close results and the wallet's USDC before and
after. Other flags: `--asset <class>`, `--outcome yes|no`.

### Signing

Live orders are signed in the browser. `POST /v1/baskets/execute` and `POST /v1/positions/close` start a run that asks
for each signature through a signing session (`GET`/`POST /v1/signing/:id`, see `docs/api.md`); the web app answers with
the Solana wallet the user connected (Monktrader makes no wallet for them). Before a request reaches the user it passes the same guards as before (fee payer is the user,
allowlisted programs in `src/signers/programs.ts`, no bare transfers, Pacifica market orders only), and a signed
transaction is accepted only if its message is exactly the one asked for. Sessions live in memory, so the API runs as
one instance. A new venue program goes into `src/signers/programs.ts`.

### Deploy build

The Docker build uses only this folder and installs with `npm ci`, which is why `package-lock.json` sits here. When you
change dependencies, run `npm install --package-lock-only` in this folder to keep it in sync.

## Not done yet

- Withdrawing margin from Phoenix and Pacifica: the server can't sign it. Users withdraw in the venue's own app.
- Isolated-margin-only perps (GOLD, SILVER, COPPER, WTI on Phoenix) are paper only.
- Jupiter Prediction buys are region-blocked from Korea, so live prediction buys are not verified yet.
- Pacifica orders are verified live with the local dev key only, not yet signed in the browser.
- Browser signing is not verified live on every venue yet: check a small order per venue before a demo.
- `decisionTag` is accepted on legs but no Solana venue carries it in the order yet (no AdFi binding for these venues).
- The Jupiter referral account (integrator fee) and venue builder codes are not set up.
- `docs/deploy.md` still describes the earlier multi-chain deployment.
