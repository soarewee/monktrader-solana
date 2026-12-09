# Frontend integration guide (finance backend)

Read this top to bottom when wiring the web app to the backend. Per-endpoint request and response details are in
[`api.md`](api.md). The working reference implementation is the web app itself: [`apps/web/src/screens/Wallet.tsx`](../../web/src/screens/Wallet.tsx)
(onboarding) and [`apps/web/src/lib/api.ts`](../../web/src/lib/api.ts) (fetch wrapper). The backend's old `demo/`
screen is gone.

| What | Where |
| --- | --- |
| Local API | `pnpm --filter @monktrader/backend dev` → `http://localhost:8787` |
| Web app's API URL | `VITE_API_URL` in `apps/web/.env.local` |

---

## 1. The big picture

```
[chat/agent] ──basket JSON──▶ [web app] ──Bearer Privy token──▶ [finance backend] ──▶ Phoenix · Pacifica · Jupiter · Raydium
                                  │                                   │                   Jupiter Lend · Kamino · Jupiter Prediction
                                  └──── the user signs every order in their own wallet ──┘ the server builds, checks, sends
```

- **The LLM never signs, and the server holds no key that can sign for a user.** The frontend sends the basket
  (structured data). Quoting, validation and building the transactions happen in the backend.
- **The user signs every live order in their own wallet**, in the browser. The backend asks for each signature through a
  signing session; `apps/web/src/lib/signing.ts` (`useWalletSigning`) fetches the requests, has the user's connected wallet
  sign them and posts the signatures back. There is nothing to delegate.
- Every amount is USD, every response is JSON.

## 2. Privy setup (account first, then connect a wallet)

```tsx
import { PrivyProvider } from "@privy-io/react-auth";
import { toSolanaWalletConnectors } from "@privy-io/react-auth/solana";

<PrivyProvider
  appId={import.meta.env.VITE_PRIVY_APP_ID}
  config={{
    loginMethodsAndOrder: { primary: ["google", "email"], overflow: ["phantom", "solflare", "backpack", "metamask", "detected_solana_wallets"] },
    appearance: { walletChainType: "solana-only", walletList: ["phantom", "solflare", "backpack", "metamask", "detected_solana_wallets"] },
    externalWallets: { solana: { connectors: toSolanaWalletConnectors() } },
    embeddedWallets: { solana: { createOnLogin: "off" } },
  }}
>
```

- **One person, one account.** The user logs in with Google or email; takes and practice money stay with that account.
  To trade from their own wallet they connect it to the same account on the Wallet screen (`useLinkAccount().linkWallet`,
  Solana only). Logging in with a wallet also works, but that is a separate Privy user unless they link it.
- **Real money needs the user's own Solana wallet** (Phantom, Solflare, Backpack, MetaMask's Solana account). No
  Privy embedded wallet is made, and one left over from earlier is ignored: nobody should have to fund a wallet a
  trading site they just met made for them. The backend (`pickSolanaWallet`) and the web (`solanaWalletOf`) apply
  the same rule: the connected wallet they signed in with last. Without one: `404 no_wallets`, and the Wallet screen
  asks them to connect it. Practice money needs no wallet.
- Sign only with that wallet: the server builds every order with it as the fee payer. If it isn't connected in the
  browser, ask the user to connect it (`wallet_not_connected` in the web app).
- Wallet login must be turned on in the Privy dashboard (Solana external wallets), next to Google and email.
- Automatic creation works only with Privy's default login modal. With a custom login UI, call the wallet creation
  function right after login.
- Add the frontend origin (local `http://localhost:5173` / `3000`, deployed domain) to Privy's allowed domains.
- The backend CORS list is the server variable `CORS_ORIGINS` (comma-separated). Ask the finance backend to add new
  domains.

## 3. Calling the API

```ts
const { getAccessToken } = usePrivy();
const res = await fetch(`${API_URL}${path}`, {
  method: body === undefined ? "GET" : "POST",
  headers: { authorization: `Bearer ${await getAccessToken()}`, ...(body ? { "content-type": "application/json" } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
```

- Every `/v1/*` route except the catalog needs the Privy access token. Get it per request with `getAccessToken()`
  (it refreshes itself).
- Errors are always `{ "error": { "code", "message", "details?" } }`. **Branch the UI on `code`**; `message` is for people.
- Slow requests: close-all up to ~1.5 min, live execution tens of seconds (a first Phoenix order also registers the
  trader account). Don't set short fetch timeouts, and disable buttons while a request runs.

## 4. Basket (agent → backend contract)

```json
{
  "id": "bullish-sol",
  "notionalUsd": 100,
  "legs": [
    { "id": "long-sol-perp", "entity": "Solana", "productId": "SOL", "rail": "perp", "assetClass": "crypto", "side": "long", "weight": 0.5, "sources": ["..."] },
    { "id": "long-jup", "entity": "Jupiter", "productId": "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "rail": "spot", "assetClass": "crypto", "side": "long", "weight": 0.2 },
    { "id": "park-usdc", "entity": "USDC savings", "productId": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "rail": "earn", "assetClass": "cash", "side": "long", "weight": 0.3 }
  ]
}
```

| Field | Values |
| --- | --- |
| `rail` | `perp` (Phoenix, Pacifica) · `spot` (Jupiter, Raydium) · `earn` (Jupiter Lend, Kamino) · `prediction` (Jupiter Prediction) |
| `productId` | perp: underlying (`SOL`, `NVDA`, `GOLD`) · spot: token **mint** · earn: stablecoin **mint** · prediction: Jupiter market id |
| `assetClass` | `crypto` · `equity` · `private` (pre-IPO) · `commodity` · `prediction` · `cash` (earn only) |
| `side` | `long` / `short`. **Shorts only on perp.** Prediction legs are `long` + `outcome: "yes" \| "no"` |
| `venue` | Leave it out; the backend picks the best venue. Set it only to force one |
| `weight` | Must sum to exactly 1 |

Rules the backend checks again (catching them in the UI first is nicer):

- Basket total ≤ $1,000 (MVP cap). Leg amount = `notionalUsd × weight`.
- Prediction legs ≥ $5. Pacifica has a per-market minimum order, Phoenix needs at least one lot. These come back as a
  per-leg quote `error`.
- `private` legs ≤ 10% each, 20% total, and the response `warnings` must be shown as is.
- Spot tokens must be Jupiter-verified and their tags must match `assetClass`. Token search: `GET /v1/tokens/search?q=NVDAx`.
- What we sell (no prices): `GET /v1/catalog/listed`, `GET /v1/catalog/products?tickers=NVDA&kind=company`,
  `GET /v1/catalog/predictions?q=fed`. Use these for a browse screen.

Failure: `400 basket_invalid` with `details: string[]` (human-readable reasons).

## 5. Flow A: paper (anyone, no money)

Login is enough. Quotes use real mainnet prices; fills are virtual.

1. `POST /v1/baskets/quote` (body = basket) → per leg `quote` or `error`. 200 even if some legs fail.
2. `POST /v1/baskets/paper` (body = basket) → virtual fills, stored per user.
3. `GET /v1/paper/pnl` → positions + current mark + `pnlUsd`, `totalPnlUsd`. (`GET /v1/paper/positions` lists without PnL.)

What to show per quoted leg:

- `expectedPrice` **excludes** fees; `feeUsd` is separate (`price × size + fee ≈ notional`). Prediction prices are
  probabilities (0.387 = 38.7¢).
- `quote.venue`: where the order will go ("via Phoenix"). Execution after approval uses only this venue.
- `quote.alternatives`: the other venues the router compared, each with `score` or `error`. Optional to show (e.g. "also
  checked Pacifica"); useful to explain why a venue won.
- `quote.sponsored: true`: the venue is a sponsor. Label it. A sponsor only wins when it is as good as the best quote
  (or within the server's configured premium).

## 6. Flow B: live onboarding (once per user)

Read `stage` from `GET /v1/onboarding` and show only the next action. After each action, `GET` again.
`apps/web/src/screens/Wallet.tsx` is the reference.

| `stage` | Screen | What the frontend does |
| --- | --- | --- |
| `needs_funding` | Deposit address + amounts | Ask the user to send USDC (≥ `next.minUsdc`, plus what they want to trade) and SOL (≥ `next.minSol`, 0.01) to `next.address`, the wallet they connected. Copy button + "I sent it → refresh" |
| `ready` | Done | Live trading available |

Response fields: `{ stage, next, address, usdc, sol, termsVersion }`. `address` is the user's Solana wallet (connected, or the Privy one); `usdc`
and `sol` are its balances.

What to tell the user: Monktrader can't sign for them. Every order shows up in their wallet to approve, and an order
they decline is not sent.

There is no per-venue onboarding step. A first Phoenix order registers the trader account, and a Pacifica order
deposits its margin, inside the same execute run (one more signature each).

## 7. Flow C: live trading (approve once)

```
POST /v1/baskets/approve (basket)  →  quotes + approvalId (valid 60 s)  →  user checks the numbers and confirms
POST /v1/baskets/execute { approvalId }  →  signing session  →  user signs in the wallet  →  per-leg results
```

```ts
const sign = useWalletSigning();
const started = await api("/v1/baskets/execute", { approvalId });
const { results } = await sign(started, setWaitingForWallet);
```

- While `setWaitingForWallet(true)`, say "Approve the orders in your wallet". Orders of one basket are signed in one
  prompt; a Pacifica order is a separate message prompt. Declined or unanswered for 2 minutes → that leg fails, nothing
  is sent for it.

- Show the per-leg price, fee and venue from the `approve` response and ask for confirmation. If `execute` doesn't
  happen within 60 s → `404 approval_not_found` → approve again.
- At execute time every leg is re-quoted **on its approved venue only**. If any leg's price moved more than 1% against
  the user, **nothing** is submitted (no half-filled basket).
- Leg result `status`: `filled` · `partial` · `pending` (accepted, fill not confirmed yet: prediction keeper, Pacifica)
  · `rejected` (venue refused, safe) · `unknown`.
  - **`unknown` = sent, outcome not confirmed.** Don't show "retry"; refresh positions instead.
- Not enough USDC: `POST /v1/funding/plan` (read-only) → `{ need: { wallet }, have: { wallet }, shortUsd }`. If
  `shortUsd > 0`, ask the user to top up the wallet.

## 8. Live positions and close-all

`GET /v1/live/positions` → `{ positions: [{ rail, venue, productId, side, size, entryPrice, markPrice, unrealizedPnlUsd }] }`
(read-only, from the real wallet and venue accounts).

- Group or label rows by `venue` ("SOL long on Phoenix").
- Rows with `productId: "collateral"` are idle USDC margin sitting at Phoenix or Pacifica (`size` = USD). Show them as
  "Margin at Phoenix: $19.90", not as a trade. The next perp order on that venue uses this margin first. The server
  never withdraws it; the user withdraws it in the venue's own app.
- Earn rows: `size` = shares, `markPrice` = share price. Kamino rows have no entry price (`null`).

`POST /v1/positions/close` `{}` → closes **everything** at market (live mode only):

- Perps: reduce-only market order per position on Phoenix and Pacifica. **Margin stays at the venue** and appears as
  `collateral` afterwards. So after close-all the wallet's USDC can be lower than the user expects; explain it.
- Spot: every verified non-USDC token in the wallet is sold to USDC, **including tokens the user held before**.
  Unverified tokens, SOL (gas) and earn share tokens are left alone. Make the button say so and confirm with a modal.
- Earn: all shares redeemed back to the stablecoin.
- Prediction: a sell order per position (keeper fills async). Proceeds arrive in JupUSD; the server waits up to 60 s
  and converts them to USDC.
- `results[]`: `{ rail, productId, status: "closed"|"partial"|"submitted"|"rejected"|"unknown", ref?, reason? }`.
  `submitted` (prediction) or a last `unknown` row saying "proceeds will be converted on the next close" → press again
  in a minute.
- A venue the server couldn't read comes back as `status: "unknown"` with `productId: "<venue>:*"` instead of failing
  the whole request → refresh positions and press again.
- The user signs the sells through the same signing session as execute (`useWalletSigning`). Takes a couple of
  minutes. One per user at a time (`409 close_in_progress`).

## 9. Error codes → UI

| code | HTTP | Show |
| --- | --- | --- |
| `unauthorized` | 401 | Log in again |
| `basket_invalid` | 400 | The `details` list |
| `no_wallets` | 404 | Embedded Solana wallet missing (log in again / create the wallet) |
| `execution_failed` | 502 | The run stopped before it finished; refresh positions |
| `session_not_found` | 404 | The signing session ended; refresh positions |
| `basket_partial` | 409 | Legs that couldn't be quoted (`details`), usually under a venue minimum; adjust amount or weight |
| `approval_not_found` | 404 | Approval expired → approve again |
| `live_disabled` | 409 | "This server is in paper mode"; offer paper only |
| `close_in_progress` | 409 | A close-all is already running; wait |
| `upstream_unavailable` | 503 | Privy or Solana RPC hiccup; retry |
| `not_configured` | 501 | Feature not wired on this server |

## 10. Server mode

A server runs in **paper mode** by default. Live trading and close-all work only when the finance backend turns them
on (`EXECUTION_MODE=live` and `ALLOW_LIVE_TRADING=true`); otherwise `409 live_disabled`.

- **Paper:** anyone can log in with Google/email and use it right away.
- **Live:** the user's Solana wallet needs USDC (≥ 1, plus the trade amount) and 0.01 SOL, the terms accepted,
  and a live server. Tell the finance backend before testing live.
- Jupiter Prediction blocks buys from Korean (and US, Australian) IPs. The server's location decides this, not the
  browser's. Never call Jupiter or the venues directly from the frontend.

## 11. Don't

- Don't build order transactions in the frontend: sign exactly what the signing session asks for (the server refuses
  anything else). Trust only server quotes.
- Don't hardcode mints or market ids; take them from the catalog or search APIs.
- Don't auto-retry `unknown` results (risk of double orders).
