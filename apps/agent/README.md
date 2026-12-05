# @monktrader/agent

The Monktrader agent service. It takes the one line a user wrote, turns it into a basket with a source for every
leg, gets real quotes from the finance backend and decides which venue, if any, sponsors each leg. Product planning
is in the [Monktrader planning doc](https://github.com/soarewee/Agentic-AdFi/blob/main/docs/product/candidates/monktrader.md) (Korean).

It does not execute trades or move money. The finance backend in [`apps/backend`](../backend/) does that
(Hyperliquid, Jupiter, Privy wallets). The agent reaches it at `MONK_BACKEND_URL`.

```
one line ─▶ intent ─▶ research (source check) ─▶ product mapping ─▶ basket proposal
                                                                      │ user edits, sets amount and paper/live
           finance backend quotes ◀── quote every venue per leg ◀─────┘
                                    │
                                    ▼
              pick the sponsored venue (best-execution floor) ─▶ quote screen: "Sponsored", fee, payback
                                    │
                                    ▼
              paper fill, or live after approval (the web app calls the finance backend directly)
```

## What each step does

| Step | File | What it does |
| --- | --- | --- |
| Intent | `src/intent.ts` | Pulls theme, direction (long/short), amount, horizon and paper/live out of the line. What the user did not say stays empty |
| Defaults | `src/intent.ts` | Nothing is asked before the basket is built. What the line did not say starts as paper and $100, and the user sets the amount and paper or live on the basket screen. Live is never a default |
| Research | `src/research.ts` | Expands the theme into people → companies → things one can trade, holds the ideas to what venues list, and checks a source for every link |
| Product mapping | `src/catalog.ts`, `src/compose.ts` | Looks up what venues actually list, from the finance backend's product catalog (falls back to the venues' public APIs). The model cannot write a product id |
| Basket | `src/compose.ts` | Equal weights, venue minimums respected, pre-IPO legs held to the backend's caps (10% each, 20% together). Supports removing a leg, changing a weight, taking the other side |
| Quote and ads | `src/agent.ts`, `src/ads/` | Quotes every venue a leg can go to and attaches at most one campaign that passes the rules |
| Grading | `src/eval/` | Runs demo takes and scores the baskets |

### The model picks from what we can trade

Left alone, a model answers "AI will hurt Duolingo and Figma", and neither is listed anywhere we trade. Dropping
them afterwards leaves a thin or empty basket. So after the first round of ideas:

1. Code reads the menu from the backend's product catalog (`/v1/catalog/listed`, synced from the venues daily):
   every ticker with a perpetual future, grouped as stocks and indices, private companies, commodities and crypto
   (about 330 tickers today; FX and rates are in the catalog but not on the agent's menu yet).
2. Ideas that are on the menu stay. If some are not, the model sees the menu and what is missing, and gets one
   chance to pick stand-ins from it that still express the take, or to leave them out.
3. Whatever it answers, only tickers that are really on the menu go on. The user is told which ideas went and why.
4. If the source check then leaves fewer than three legs, the model is asked once more, with the list of what
   failed so it does not propose the same thing again.

### Solana only

This build trades on Solana. The backend's catalog still lists every venue it can execute on, so the agent narrows
it (`src/solana.ts`): a product or prediction market on a rail outside `MONK_RAILS` never becomes a leg or another
route for one. The default is `jupiter-swap,jupiter-prediction`.

- The menu is the part of the backend's menu that one of those rails lists: 33 tickers on 2026-12-02 (13 stocks as
  xStocks, 20 tokens). The backend's menu is built from perp tickers, so a stock that only exists as an xStock
  (SPYx, for example) is not on it yet.
- Nothing can be shorted until a Solana perp venue is attached: a short leg is dropped with "can only be shorted
  through a perp, and none is listed".
- Prediction markets come from Jupiter's search (Polymarket through Jupiter), not from the backend's router, whose
  markets settle on Polygon and Base.
- When the backend attaches another Solana venue, add its rail to `MONK_RAILS` and its products join the menu. A new
  rail name also has to be added to `Rail` and `VENUE_MIN_USD` in `src/basket.ts`. `MONK_RAILS=all` lifts the limit.

### No source, no leg

A relationship the model made up is the user's loss, so the source check is done in code, not on the model's word.

1. The model proposes a link such as "Elon Musk → CEO of → Tesla" and a search query that should find a page stating it.
2. We run the search and fetch the pages ourselves.
3. The model copies, word for word, the sentence on that page that states the relationship.
4. Code checks that the sentence really is in the page and that the page names the company or its ticker. If not, the leg is dropped.

Dropped legs are shown to the user with the reason. There are four: no source we could verify, the source could
not be reached, not listed on any venue we trade on, or no perpetual future to short it with.

The only searcher today is English Wikipedia, which needs no key. It finds founders, executives and networks like
the "PayPal mafia", but not news or social posts. Other searchers plug in through the `Searcher` interface. Once
arbitrary web pages count as sources, someone can plant a sentence to get an asset into baskets; that has to be
solved together with it.

### Ad rules (`src/ads/`)

The venue is the advertiser and Monktrader is the publisher. The ad side sees an order (product, side, size,
quotes) and nothing else: never the user's sentence or the theme.

- **Best-execution floor.** A sponsoring venue whose cost (slippage plus fee) is worse than the cheapest route we
  quoted is out. A larger payback does not get it back in, so moving a leg to its sponsor never worsens the fill.
- **One sponsor per leg.** When several campaigns pass, the slot goes to the one that leaves the user best off
  (payback minus cost), not the one that pays us most. The rule comes from Waggle.
- **Disclosure.** A sponsored leg carries `sponsored: true`, the venue name and the sentence "this venue pays
  Monktrader when the order fills, and you get this much back". It is in the body text of the quote (`text`),
  next to the cost of the best other venue for comparison.
- **Same money as the contract.** The fee is `min(reward per conversion, fill amount × max_fee_bps)`, computed
  with `feeFor` and `splitFee`. `toSponsoredOffer` builds the AdFi offer object and adds the publisher
  signature (`signDelivery`). The math and the format are copied from the Agentic-AdFi SDK (`src/ads/adfi.ts`).

- **A record of each sponsored choice.** With a publisher address set and the user's wallet address in the quote
  request, a sponsored leg carries an AdFi v2 Decision Record (`src/ads/decision.ts`): every venue we quoted for the
  leg and its all-in cost, the venues we could not quote and why, the cheapest cost, the venue taken, the sponsor,
  what the user gets back, the disclosure sentence as shown, and the campaigns that wanted the leg and did not get
  it. The record is hashed; the first 16 bytes of the hash go on the basket leg as `decisionTag`, and the backend puts
  them in the Hyperliquid order as its client order id. `src/ads/hyperliquid.ts` checks a fill against a record from
  Hyperliquid's public data. The format is the [AdFi v2 draft](https://github.com/soarewee/Agentic-AdFi/blob/main/docs/product/spec/adfi-v2-draft.md);
  what is specific to orders and to Hyperliquid is in [`docs/adfi-order-domain.md`](../../docs/adfi-order-domain.md).

`runAuction` (venues bid a rebate and a guaranteed fill cost, winner pays the second price) and
`rankStaticSlots` (a banner under the chat, priced per impression) implement the rules in moyed's 11/18 draft.
The team has not confirmed those rules, and neither function is wired into the quote path.

## API for the web app

The server keeps no conversation. The client holds `state` and `proposal` and sends them back.

| Request | Body | Response |
| --- | --- | --- |
| `POST /v1/takes` | `{ message, state? }`, where `state` is `{ intent }` from the last proposal, so a follow-up line changes that take | `{ kind: "proposal", proposal, notes, text }` |
| `POST /v1/takes/edit` | `{ proposal, op }`, where `op` is `{ type: "remove" \| "flip", legId }` or `{ type: "weight", legId, weight }` | `{ proposal, text }` |
| `POST /v1/takes/quote` | `{ proposal, user? }`, with the user's Privy token in the `Authorization` header. `user` is the user's EVM wallet address | Quote and sponsor per leg, `totals`, `text`. With `user`, each sponsored leg has `decision` (the Decision Record, its hash and tag) |
| `GET /v1/adfi/universe` | | The venues this app can quote and the hash every record refers to |
| `GET /v1/health` | | `{ ok, campaigns }` |

Send `proposal.basket` from the quote response to the finance backend's `/v1/baskets/paper` or
`/v1/baskets/approve` as is. A leg that moved to its sponsor's venue is already reflected in that basket.

## Running

```bash
cp .env.example .env    # model endpoint and key, finance backend address (never commit .env)
pnpm --filter @monktrader/agent start                      # API server

pnpm --filter @monktrader/agent monk products TSLA NVDA    # what venues list for a ticker (no model needed)
pnpm --filter @monktrader/agent monk markets Tesla         # prediction markets for a keyword (Polymarket + Limitless via the backend router; Jupiter fallback)
pnpm --filter @monktrader/agent monk take "I'm bullish on Elon Musk"
pnpm --filter @monktrader/agent monk grade                 # grade the demo takes
pnpm --filter @monktrader/agent monk grade --models qwen/a,deepseek/b --out grade.md   # same takes, several models
```

`grade --models` takes model ids as the endpoint names them (on OpenRouter, the slug on the model's page) and runs
every demo take on each, with the same search pages and venue listings. Per model it reports the score, how many
takes ended without a basket (the model refused, answered in the wrong shape or timed out), how many model calls
a take needed and how long the user would wait on the model. `--only take-id,...` runs a few takes. The demo
takes are in `src/eval/takes.ts`; add one whenever a take goes wrong in a demo.

`MONK_LLM_EXTRA_BODY` is JSON merged into every model request, for switches only some hosts have: on OpenRouter,
turning reasoning off and pinning the hosts that may serve an open model. Which models to run first, and why, is in
the [model research](https://github.com/soarewee/Agentic-AdFi/blob/main/docs/product/research/2026-11-monktrader-models/README.md) (Korean).

Evidence comes from English Wikipedia and, when `MONK_TAVILY_API_KEY` is set, from a web search (Tavily) that
returns each result's page text. A take that uses slang or sets a condition ("companies whose CEO ...") is first
restated as a plain test a page could confirm; the basket shows it as `Read as: ...`, and a leg is kept only when
its quoted sentences (one or two from the same page) show that test holds.

Any OpenAI-compatible endpoint works as the model (`MONK_LLM_BASE_URL`, `MONK_LLM_MODEL`). The team chose
"an open model like Qwen" without fixing a version or a host, so nothing here is tied to one provider. `take`
goes on to quote when `MONK_BACKEND_TOKEN` (a logged-in user's Privy token) is set, and `--paper` also places the
paper trade. Campaigns are read from the JSON array (`VenueCampaign`) that `MONK_CAMPAIGNS_FILE` points to.

## Tests

```bash
pnpm --filter @monktrader/agent test
```

The tests run from one line to a disclosed quote with a scripted model, searcher and finance backend. The catalog
tests use fake venue responses shaped like what the venues answered on 2026-11-25. `test/contract.test.ts` runs the
backend's own basket validator over the baskets this app builds, so a change on either side that breaks the
contract fails here.

To try it against a real backend without Privy, start the backend with `AUTH_MODE=dev` and set
`MONK_BACKEND_URL` to it and `MONK_BACKEND_DEV_USER` to any name. Hyperliquid legs quote with placeholder keys;
Jupiter legs need a real `JUPITER_API_KEY` on the backend.

## Not verified yet

- **Never run with a real model.** There was no model key, so prompt quality and the `monk grade` score are
  unknown. With only the model stubbed, it has been run against real Wikipedia and the venues' real market APIs.
  Whether a real model picks good stand-ins from the menu is the main thing left to measure.
- **Wikipedia rate-limits bursts.** A few baskets in a row get HTTP 429. The searcher backs off and reuses pages,
  but a real search provider is needed before more than one person uses this at a time.
- **Run against the finance backend for Hyperliquid legs only.** On 2026-11-25, with a local backend in dev auth
  and paper mode, a basket went from proposal to mainnet-price quotes, a sponsored leg and paper fills. Jupiter
  swap and prediction legs were not tried: they need the backend's Jupiter key. Nothing was run through the
  deployed backend or with a Privy token.
- **Settlement after the fill is not wired.** There is no format yet for carrying `offer_id` on an on-chain fill
  ([proposal §4](https://github.com/soarewee/Agentic-AdFi/blob/main/docs/product/proposal.md)), and nothing verifies fills.
- There is no screen or store for registering campaigns. For now it is a JSON file.
- **Decision Records are built and checked in tests only.** No live order has carried a tag, the fill check has
  only seen made-up Hyperliquid responses, and nothing sends a record to an attester. Records are written for
  sponsored legs only: an unsponsored leg goes to a perp first, not to the cheapest venue, so it would not pass the
  spec's own rule for unsponsored choices. Jupiter and prediction legs get a record but have nowhere to carry the tag.
