# Deployment (Railway, EU West / Amsterdam)

- **API:** https://api-production-a89525e1.up.railway.app  (region `europe-west4-drams3a`, Amsterdam — moved from Singapore 2026-11-28)
- **Project:** `narrative-agent-backend` (Railway Hobby) — services `api` (Dockerfile) + `Postgres`
- **Why Amsterdam:** Polymarket blocks new orders from Singapore even on the API (close-only list), and Jupiter
  Prediction blocks buys from US/KR/AU. From NL: Jupiter prediction orders build (verified 2026-11-28); Polymarket's
  docs list NL as frontend-only close-only (API unrestricted) although `GET polymarket.com/api/geoblock` answers
  `blocked: true` for NL — confirm with the first direct Polymarket order. US regions are blocked by both venues.
- Move procedure used: `railway scale -s <svc> eu-west=1 southeast-asia=0` for api, demo and Postgres (volume
  migrated with data intact; JSON backup taken first via the api container).

## Redeploy
Run from `apps/backend/` (link once per checkout: `railway link`, project `narrative-agent-backend`).
The Docker build uses only this folder and installs with `npm ci`, so keep `package-lock.json` in sync with `package.json`.
```bash
railway up . --path-as-root -s api --ci   # archive only this folder (respects .railwayignore) and deploy
railway logs -s api --deployment
```
Infra config is code: `.railway/railway.ts` (builder, health check `/health`, EU West replica).
Change it, then `railway config plan` → `railway config apply --yes`. Variables are **unmanaged** (set via CLI/dashboard,
never in the repo).

## Server variables (set on `api`)
Privy: `PRIVY_APP_ID`, `PRIVY_APP_SECRET`, `PRIVY_AUTH_PRIVATE_KEY`, `PRIVY_SIGNER_ID`, `PRIVY_POLICY_ID_EVM`, `PRIVY_POLICY_ID_SOLANA` ·
APIs/RPC: `JUPITER_API_KEY`, `HELIUS_RPC_URL`, `SOLANA_RPC_BACKUP_URL`, `ALCHEMY_API_KEY`, `ARBITRUM_RPC_URL`, `HYPEREVM_RPC_URL`, `HYPEREVM_TESTNET_RPC_URL` ·
Mode: `HL_NETWORK=mainnet`, `EXECUTION_MODE=paper`, `ALLOW_LIVE_TRADING=false`, `AUTH_MODE=privy`, `NODE_ENV=production` ·
`DATABASE_URL=${{Postgres.DATABASE_URL}}` · public addresses `DEV_SOL_ADDRESS`, `DEV_EVM_ADDRESS` (quote taker for paper quotes).
**No dev private keys are on the server.**

Set one secret without echoing it: `printf %s "$VALUE" | railway variable set KEY --stdin -s api`

## Turning live trading on (human decision)
`railway variable set EXECUTION_MODE=live -s api` and `railway variable set ALLOW_LIVE_TRADING=true -s api`.
Users must first complete onboarding (`addSigners`, unified account).

## Diagnostics
`SELFTEST=1` on `api` logs egress country + a no-signature prediction order build at boot. Remove it afterwards.

## Database
Postgres 17 on Railway (EU West). Migrations run at every boot (`src/db/db.ts`, idempotent, advisory-locked).
Tables: `paper_positions`, `approvals`, `rebalance_locks`, `rebalance_inflight`, `schema_migrations`.
Shell: `railway connect Postgres`. Local test DB: `docker run -d --name narrative-pg-test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=test -p 55432:5432 postgres:17-alpine` then `npm run test:pg` (from `apps/backend/`).

## Cost
Railway Hobby $5/mo incl. $5 usage; this stack ≈ $5–8/mo.

## Demo frontend (`demo/`)
- **URL:** https://demo-production-a6587988.up.railway.app (Railway service `demo`, EU West)
- Vite + React + `@privy-io/react-auth`; static build served by `serve`. Build-time vars on the `demo` service:
  `VITE_PRIVY_APP_ID`, `VITE_API_URL`.
- Redeploy: `railway up demo --path-as-root -s demo --ci`. Local: `cd demo && npm run dev` (needs `demo/.env.local`).
- The API must list the demo origin in `CORS_ORIGINS`; Privy must list it in allowed domains (both done 2026-11-22).
- Privy test accounts (email + OTP) work for fast logins — credentials live in the Privy dashboard / team vault, not here.
