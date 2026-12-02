# Monktrader

**Vibe investing.** Say what you think in one line. Monktrader turns it into a basket, and one "Want me to buy it?"
later the orders go out across venues. Users pay nothing; the venues that receive the orders pay.

Planning docs and meeting minutes live in the [Agentic-AdFi repo](https://github.com/soarewee/Agentic-AdFi) (Korean).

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
