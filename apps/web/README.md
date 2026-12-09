# apps/web

The Monktrader web app. On 2026-11-25 the team decided on a web app with no native mobile app, following the
main flow of Supertake. Where Supertake has "connect a brokerage account", we have a wallet deposit.

Vite + React + TypeScript, with Privy for login: a user connects their own Solana wallet (Phantom, Solflare, Backpack)
or logs in with Google or email and connects their wallet later. Real money always comes from a wallet they connected;
Monktrader makes no wallet for them. They sign every order in that wallet. The same stack as
[`apps/backend/demo`](../backend/demo/). The look follows the Monktrader brand (cream, hood brown, outline ink).

## Running

```bash
cd apps/web
cp .env.example .env.local    # VITE_PRIVY_APP_ID, VITE_API_URL, VITE_AGENT_URL (never commit .env files)
npm install
npm run dev                   # http://localhost:5173; 5173 is in the backend's CORS list
npm run typecheck && npm run build
```

Without `VITE_PRIVY_APP_ID` the app still runs (home, chat, explore), but login, quotes and orders are off.
For a deployed domain, add it to Privy's allowed origins and ask the finance backend to add it to `CORS_ORIGINS`.

## Screens

| Path | Screen | Supertake equivalent |
| --- | --- | --- |
| `/` | Home, the first screen: what Monktrader is, with the take box on top ("Your idea. Your next move."), a sample conversation, recent takes for returning visitors, then how it works, features and FAQ | landing page + `/new` |
| `/c/:id` | Chat with the agent: a "Building your strategy" card while it works, then the proposed basket. Nothing is asked before the basket; under it the card asks how much and practice or real money (practice is selected), then "Continue" | `/c/:id` |
| `/take/:id` | The take: 1 how much, 2 practice or real money, what you'd own (live quotes, venue, side, reason, source, sponsor disclosure, flip/remove), "Change the split" (a slider and −/+ per position, the rest follow so it stays 100%, `lib/weights.ts`), activate. Practice → "It's yours". Real → approve, confirm with a 60 s price window, execute, per-leg results. Once running it leads with how it's doing: profit or loss, a trend line, and a bar per position | `/take/:id` |
| `/takes` | One card per running take with its own profit or loss, return and how many positions are up (practice from `GET /v1/paper/pnl`, real money from `GET /v1/live/positions`), then drafts | `/takes`, dashboard |
| `/basket/:id` | A practice basket whose take isn't in this browser (started in another browser or device, or storage was cleared). Takes are kept in the browser, positions on the account, so this shows the positions and how they're doing, named from the basket and leg ids, and says the chat is where the take was started | (not in Supertake) |
| `/wallet` | Real-money setup by `stage`, Polymarket signatures and deposit, Limitless (behind a flag), live positions, close-all with a confirm | "Connect a brokerage" |
| `/explore` | Browse the product catalog and prediction markets; turn a market into a take | (not in Supertake) |
| `/why-solana` | Why Solana, in two parts: how an idea is routed to sponsored venues, then why it is built on Solana (momentum, retail, one chain, a stock-backed loop example, engine). Plain HTML (`why-solana.html`) | (not in Supertake) |

Every address is one screen, and `/` is Home. On Home, typing a take or tapping "Try this take" starts a real take;
the "Try" chips only play a sample conversation. `/?take=<text>` starts that take right away (for links from
elsewhere). The Why Solana page is plain HTML with a copy of the app's menu (`.site-drawer` in `landing.css`); if the
menu changes in `src/components/Shell.tsx`, change it in `why-solana.html` too.

Old addresses redirect: `/app/...` to the same path without `/app`, `/about` (the old landing page, now Home) to `/`,
and `/partners` (the old partner page) and `/why-solana.html` to `/why-solana`. Hosts need the same rules: `vercel.json` for Vercel, `public/_redirects` for
Netlify; the dev and preview servers do it in `vite.config.ts`.

One app for phones and computers. Below 1024px it's a single column with a slide-out menu and the activate bar
fixed to the bottom; from 1024px the menu becomes a fixed sidebar and the take page splits into the basket (left)
and a sticky "Invest in this take" panel (right). The breakpoint is `DESKTOP` in `src/components/Shell.tsx`.

Files: the app is `index.html` + `src/`; the Why Solana page is `why-solana.html`. `landing.css` holds the site look
shared by Home (`src/screens/Home.tsx`, `home.css`) and the Why Solana page, all scoped under `.landing` so it never
touches the app's own `src/style.css`. Images are in `public/brand/`.

Not built, because nothing serves them yet: the historical performance chart, the leaderboard, public share
links, autopilot and text alerts.

## The two services

- **Agent** ([`apps/agent`](../agent/README.md#api-for-the-web-app)): `POST /v1/takes`, `/v1/takes/edit`,
  `/v1/takes/quote`. It keeps no conversation, so the app stores each take (messages, `state`, proposal) in
  `localStorage` (`src/lib/store.ts`). Requests run outside React (`src/lib/conversation.ts`), so leaving the chat
  while the agent works for minutes doesn't lose the reply.
- **Finance backend** ([`apps/backend`](../backend/docs/frontend-guide.md)): quotes, paper fills, approve/execute,
  onboarding, funding, positions, close-all, catalog. Errors branch on `error.code` (`explain()` in `src/lib/api.ts`
  follows the guide's §9 table).

### Demo agent

When `VITE_AGENT_URL` is empty (the agent isn't deployed yet), `src/lib/agent.ts` uses a demo agent with the same
interface. Its reasoning is scripted for eleven themes (AI, the companies AI hurts, war, Elon Musk, Nvidia, bitcoin, Fed cuts, the midterms, Korea's birth rate, humanoid robots, bald founders: everything Home offers to try), but products
come from the live catalog (`/v1/catalog/products`) and prediction markets from live candidates
(`/v1/prediction/candidates`), so baskets really quote and fill on paper. Names no venue lists are dropped with the
agent's own reasons (Duolingo and Figma in the AI take, for example). The header shows "Demo agent" while it's on.
Point `VITE_AGENT_URL` at the agent and the same screens use it.

## W48 frontend tasks ([weekly](../../docs/weekly/2026-W48-backend.md#2-프론트엔드-팀혜성-성우이-할-일))

1. **New prediction leg shape**: baskets are passed through as the agent builds them; every leg shows where it's
   bought (`venueLabel()` in `src/lib/format.ts`: Polymarket, Limitless, Hyperliquid · trade.xyz, Solana via Jupiter).
2. **Polymarket signatures in onboarding**: on `needs_signature`, "Sign and turn on trading" signs the Hyperliquid
   unified switch, then each `polymarket.signatures[].typedData` with `eth_signTypedData_v4`, and sends them in one
   `POST /v1/onboarding/polymarket`. If Hyperliquid is already set up, the Polymarket card has its own sign button.
3. **Polymarket deposit**: the Polymarket card's "Add funds" calls `POST /v1/funding/polymarket` and handles
   `done`/`pending`/`failed` and `409 funding_refused`. `409 onboarding_required` on approve links to `/wallet`.
4. **Browse screen**: `/explore` uses `/v1/catalog/products` and `/v1/catalog/predictions` (no login).
5. The app never calls Jupiter or Polymarket directly; everything goes through the backend.
6. **Limitless onboarding**: built (`personal_sign`, then the Base approval transactions) and hidden until
   `VITE_ENABLE_LIMITLESS=true`; until then the card says it's coming.

## Not verified yet

- Nothing has run with a real Privy login: no quote, paper fill, onboarding step or signature has been tried from
  this app. The demo agent was run against the deployed backend's public routes only (catalog, candidates).
- The Polymarket typed data is passed to `eth_signTypedData_v4` as the backend sends it; if Privy's provider wants
  `EIP712Domain` in `types`, that has to be added.
- The backend has no price history, so the trend line on a running take is drawn from samples this device keeps
  (`lib/performance.ts`, one per load). A new device starts with an empty line. A history route on the backend
  would replace this.
- A real-money take's result is read from the wallet's open positions in the products it bought. The wallet holds
  one position per product, so two takes holding the same product show the same position; the page says so.
