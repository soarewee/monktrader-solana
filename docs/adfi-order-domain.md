# AdFi in Monktrader: the order domain and the Hyperliquid binding

The [AdFi v2 draft](https://github.com/soarewee/Agentic-AdFi/blob/main/docs/product/spec/adfi-v2-draft.md) defines
how a venue may pay for a choice an agent makes for its user: a signed Decision Record of what was compared, a way to
bind that record to the outcome, a check anyone can rerun, and a settlement that pays the operator and the user
together. It leaves two things to each product: how cost is measured in the product's domain, and how each venue is
bound and queried. This document is those two things for Monktrader. Section numbers marked "spec" refer to the draft.

Status: the record, its hash and tag, the checks on a record and the Hyperliquid fill check are implemented and
tested against made-up venue responses. No live order has carried a tag, and nothing here talks to an attester yet.
What was read from venue docs and what was only seen in live responses is marked; it was read on 2026-11-27.

## 1. What is decided, and what is not

A basket leg is one **decision**: the user approved "long $50 of Tesla", and we choose where it executes. The venues
that can execute the same leg are the **candidates**. A venue's campaign may pay for that choice.

Which assets go in the basket is not such a decision. Two different stocks are not equivalent routes (spec §3.3), so
nothing here can pay for putting an asset in a basket, and Monktrader does not sell that.

## 2. The `order` domain

`domain: "order"`. Implemented in `apps/agent/src/ads/decision.ts`.

### 2.1 Subject

```json
{ "exposure": "equity:TSLA", "asset_class": "equity", "side": "long",
  "amount": { "amount": "50000000", "asset": "USDC", "decimals": 6 } }
```

`exposure` is the asset class and the ticker of the product the leg was first mapped to. It is never the user's
sentence or the theme, and the record holds neither.

### 2.2 Route

```json
{ "binding": "hyperliquid", "network": "hyperliquid:mainnet", "venue": "xyz", "product_id": "xyz:TSLA", "kind": "perp" }
```

| Backend rail | `binding` | `network` | `venue` | `kind` |
| --- | --- | --- | --- | --- |
| `hyperliquid` | `hyperliquid` | `hyperliquid:mainnet` | the HIP-3 dex before the colon (`xyz`, `io`), or `""` for Hyperliquid's own book | `perp` |
| `jupiter-swap` | `solana-jupiter` | `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` | `jupiter` | `spot` |
| `jupiter-prediction` | `jupiter-prediction` | same | `jupiter` | `prediction` |

Hyperliquid's order book is not an EVM chain and has no CAIP-2 id, so the binding names its own network.

### 2.3 Cost

```
reference_price = mid of the book when quoted
slippage_bps    = |expected_price − reference_price| / reference_price × 10000
cost_bps        = slippage_bps + (venue_fee + publisher_fee) / amount × 10000
```

- `expected_price` is the average price of walking the book for the order's size. The backend computes it; the agent
  derives `reference_price` back from the backend's `expectedPrice` and `slippageBps`.
- `publisher_fee` is what Monktrader itself charges on that route (a Hyperliquid builder fee). It is inside the
  backend's fee; `MONK_HL_BUILDER_FEE_BPS` tells the agent how much of that fee is ours so the record can show it.
- Costs are rounded to 0.01 bp before they are compared or hashed.

**Not counted:** funding on a perpetual, the gap between a tokenized stock and its underlying, and what it costs to
move collateral between Hyperliquid and Solana. A perp and a spot token are therefore equivalent only for the cost
of getting in. The spec requires the disclosure to say so when the candidates differ in kind (spec §3.3); the
disclosure sentence does not do that yet.

### 2.4 Equivalence

Candidates for a leg are products that give the same ticker's exposure in the same direction. A short can only be
compared across perps; `checkRecord` returns `non_equivalent_route` if a short's candidates include a spot product.

### 2.5 Added record field

`max_slippage_bps`: how far past the quoted average price the order's limit may sit. It must equal the backend's
limit buffer (50 by default), because that buffer is what actually bounds the fill.

### 2.6 Stricter than the spec

The spec allows a sponsored route that costs more than the cheapest one if the sponsor's payback to the user covers
the gap (`net_cost_bps ≤ floor_bps`). Monktrader does not use that room: a sponsored venue whose own cost is above
the cheapest quoted route is dropped, whatever it pays back. Every record we write satisfies the spec's rule with
margin, and `net_cost_bps` in the record is the cost after payback.

### 2.7 Universe

`GET /v1/adfi/universe` on the agent returns the manifest and its hash. Today: Hyperliquid's own book, the HIP-3
dexes `xyz` and `io`, Jupiter swaps, and Jupiter's prediction API. A manifest venue that is not a candidate appears
in `unquoted` with one of:

| Reason | Meaning |
| --- | --- |
| `not_listed` | The catalog found no product for this exposure there. Also used when a venue lists it but cannot short it; the agent does not tell those apart yet |
| `below_minimum` | The leg is smaller than the venue's minimum order |
| `venue_error` | The venue lists it and the leg is large enough, but no quote came back |

### 2.8 Which legs get a record

Sponsored legs only, and only when the quote request carries the user's wallet address and a publisher address is
configured. An unsponsored leg goes to a perp first so that one collateral account covers a long-short basket, which
is not always the cheapest venue; such a record would fail the spec's rule that an unsponsored choice sits at the
floor (spec §5.3 rule 6). Whether to route unsponsored legs by cost is a product decision that has not been made.

The record's window (`issued_at` to `expires_at`) is two minutes: the user has to read the quote and approve, and
the backend quotes again when it builds the order. The spec asks for a short window; this is the longest part of it.

## 3. Binding: `hyperliquid`

The five points a binding defines (spec §7). Implemented in `apps/backend/src/rails/hyperliquid/adapter.ts` (the tag)
and `apps/agent/src/ads/hyperliquid.ts` (the check).

### 3.1 Where the decision tag goes

The order's client order id, `c`. Hyperliquid's docs define it as "an optional 128 bit hex string", and the official
SDK rejects anything that is not exactly 16 bytes, so the tag is the first 16 bytes of the record hash, not the hash.

```json
{ "type": "order",
  "orders": [{ "a": 110065, "b": true, "p": "188.01", "s": "0.266", "r": false,
               "t": { "limit": { "tif": "Ioc" } }, "c": "0x7c41d2a9e05b3f18a6d0c9e2b4f71a35" }],
  "grouping": "na",
  "builder": { "b": "0x…", "f": 1 } }
```

The agent puts the tag on the basket leg as `decisionTag`; the backend uses it as `c`. A leg without a tag keeps the
backend's own deterministic id.

### 3.2 Where the publisher is identified

`builder.b`, the builder address, with `f` the fee in tenths of a basis point (cap 100 on perps). The user approves
a maximum once with their main wallet (`approveBuilderFee`); the builder account needs 100 USDC of perps value.

Open: whether `f: 0` is accepted. Neither the docs nor the SDK say. The docs do say `builderFee` is left out of a
fill when it is zero, so a zero-fee attribution would be visible only in the transaction, not in the fill. Until a
testnet order settles the question, attribution needs `f ≥ 1`, which is a fee the user pays and must be in
`publisher_fee`. The builder code is not switched on in the backend today.

### 3.3 Outcome reference and `settlementTx`

```json
{ "network": "hyperliquid:mainnet", "user": "0x…", "oid": 284193377201 }
```

```
settlementTx = keccak256( abi.encode(string "hyperliquid:mainnet", bytes32 hash, uint256 oid) )
```

`hash` is the L1 transaction hash on the fills. One action can hold several orders, so the hash alone does not name
one conversion. `user` must equal the record's `user`: fills are recorded under the account even when an API wallet
signed the order.

### 3.4 How the outcome is fetched and checked

`checkHyperliquidFill(record, outcome, info)`:

1. `POST /info {"type":"userFillsByTime","user","startTime","endTime"}` around the record's window; keep the fills
   whose `oid` is the outcome's. None: `outcome_not_found`. Documented fill fields: `coin, px, sz, side, time, hash,
   oid, tid, fee, feeToken, builderFee, crossed, dir, startPosition, closedPnl`.
2. Tag. Live responses also carry `cloid` on each fill (seen, not documented). If it is there it must equal the tag.
   If it is not, `{"type":"orderStatus","user","oid": <tag>}` must return the same `oid`; the docs say `orderStatus`
   takes a client order id. Otherwise `tag_mismatch`.
3. `coin` is the chosen route's `product_id` and `side` is `B` for a long, `A` for a short. Otherwise `wrong_subject`.
4. Every fill's `time` is inside `[issued_at, expires_at]`. Otherwise `outside_window`.
5. Realized cost, against the record's `reference_price`:

   ```
   realized_bps = side_sign × (Σ px·sz / Σ sz − reference_price) / reference_price × 10000 + Σ fee / Σ px·sz × 10000
   realized_bps ≤ cost_bps(chosen) + max_slippage_bps        else worse_than_quoted
   ```

   `fee` on a fill includes the builder fee.

Not checked yet:

- **The builder address.** A fill does not carry it. It is in the transaction
  (`POST https://rpc.hyperliquid.xyz/explorer {"type":"txDetails","hash"}` returns the signed action with `builder`
  and `c`; this endpoint answers but is not in the official docs), in Hyperliquid's node data
  (`s3://hl-mainnet-node-data/node_fills_by_block`, documented, each fill has `builder`), and in the daily file per
  builder (`stats-data.hyperliquid.xyz/Mainnet/builder_fills/{address}/{YYYYMMDD}.csv.lz4`, published the next day,
  with no `oid`, `hash` or `cloid`, so it matches only by time, user, coin, side, price and size).
- **Campaign conditions** (`new_to_venue`, amount range). `userFillsByTime` returns only an account's 10,000 most
  recent fills, so "no earlier fill on this dex" can be shown only for accounts below that.
- **Whether the quotes in the record were true.** `l2Book` returns the current book only. Past books are in
  `s3://hyperliquid-archive/market_data/[date]/[hour]/l2Book/[coin].lz4`, uploaded about monthly, possibly with
  gaps, requester pays. So a record's `self` evidence can be audited late and by sample, not at settlement.

### 3.5 `amount`

`round( Σ px × sz × 10^6 )`, in USDC base units. Only USDC-margined markets.

## 4. Other venues

None is implemented. What was found, for whoever writes them:

| Venue | Tag slot | Publisher id | Verifiable from public data | Notes |
| --- | --- | --- | --- | --- |
| Polymarket CLOB (direct) | `metadata`, a `bytes32` in the signed order: room for the whole record hash | `builder`, a `bytes32` builder code in the same order | Yes, on-chain: `OrderFilled(orderHash, maker, taker, side, tokenId, makerAmountFilled, takerAmountFilled, fee, builder, metadata)` on Polygon | The API docs call `metadata` "reserved for future use" and every example is zero; whether the CLOB accepts a non-zero value is untested. The only venue where attribution needs no off-chain lookup |
| Jupiter Swap V2, `/order` + `/execute` | None. The docs: "You cannot modify the transaction"; `/execute` rejects a changed one | Only `referralAccount`, which requires charging the user 50–255 bp | Partly: the swap is public, but nothing in it points at a record | Needs the spec's registration method (spec §6.2): register the record hash with the attester before executing |
| Jupiter Swap V2, `/build` | An SPL Memo instruction (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`), UTF-8 only, so the tag goes in as text | `feeAccount` | Yes | Routing is Metis only and there is no `/execute`, so the price can be worse. Never take this path just to carry a tag |
| Jupiter Prediction API | None; the response shows an `externalOrderId` the request cannot set | None; Jupiter is the builder of record on Polymarket | Partly | Fills are made later by a keeper in another transaction. Only a campaign whose advertiser is Jupiter itself makes sense here |

A leg routed to Jupiter still gets a record and a `decisionTag`; today nothing carries that tag anywhere.

## 5. From here to a paid conversion

1. A testnet order with a tag and a builder code, and the fill check run against the real response.
2. An attester that takes `{ record, publisher_signature, campaign_id, outcome }`, runs `checkRecord` and
   `checkHyperliquidFill`, and signs the v1 `Conversion` with `offerId = keccak256("dr:" ‖ record_hash)` and the
   `settlementTx` above. The contract does not change.
3. A test campaign on the settlement contract, so that one basket goes from quote to payout.
