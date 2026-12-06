import { useEffect, useState } from "react";
import { AssetLogo } from "../components/AssetLogo";
import { ErrorNote, Segmented } from "../components/ui";
import { backend, explain } from "../lib/api";
import { startTake } from "../lib/conversation";
import { VENUE_NAMES } from "../lib/format";
import { IDEAS, type Idea, type IdeaPosition } from "../lib/ideas";
import { navigate, useTitle } from "../lib/router";

/** Browse what Monktrader can trade (W48 frontend task 4). Catalog routes need no login and carry no prices. */
interface CatalogProduct {
  productId: string;
  symbol: string;
  name: string;
  kind: "perp" | "spot";
  shortable: boolean;
  assetClass: string;
  liquidityUsd?: number;
  venue?: string;
  entityKey?: string;
}
interface CatalogMarket {
  venue: string;
  marketId: string;
  title: string;
  closesAt?: string;
  volume24hUsd?: number;
  url?: string;
  executable?: boolean;
}

const compact = (n?: number) => (n === undefined ? "" : `$${Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n)}`);

export function Explore() {
  useTitle("Explore markets");
  const [tab, setTab] = useState<"markets" | "products">("markets");
  return (
    <div className="stack-lg">
      <header className="stack-sm">
        <h1>Explore</h1>
        <p className="lede">Everything Monktrader can trade right now. Prices come when you build a basket.</p>
      </header>
      <UsersChoice />
      <Segmented label="What to browse" value={tab} onChange={setTab} options={[{ value: "markets", label: "Prediction markets" }, { value: "products", label: "Stocks, crypto, commodities" }]} />
      {tab === "markets" ? <Markets /> : <Products />}
    </div>
  );
}

const SIDE_WORD: Record<IdeaPosition["side"], string> = { long: "Long", short: "Short", yes: "Yes", no: "No", deposit: "Deposit" };
const KIND_WORD: Record<IdeaPosition["rail"], string> = { perp: "perp", spot: "token", prediction: "prediction", earn: "savings" };

/**
 * Users' choice: the home page's four sample ideas, each with the basket it holds, so someone browsing sees what a
 * sentence turns into before typing their own. The card is the home idea card turned on its side: the photo runs
 * down the left (across the top on a phone) and the positions take the rest, each with where it's held.
 */
function UsersChoice() {
  return (
    <section className="choice stack" aria-labelledby="choice-h">
      <div className="stack-sm">
        <p className="eyebrow">Users’ choice</p>
        <h2 id="choice-h">One sentence, one basket</h2>
        <p className="muted">Ideas people start from, and the positions each one holds. Try one as it is, or change it.</p>
      </div>
      <div className="choice-cards">
        {IDEAS.map((idea) => <ChoiceCard key={idea.say} idea={idea} />)}
      </div>
      <p className="fine">Example baskets from Monktrader’s catalog. Weights are a starting point, not a recommendation. Photos via Wikimedia Commons.</p>
    </section>
  );
}

function ChoiceCard({ idea }: { idea: Idea }) {
  const venues = [...new Set(idea.basket.map((p) => p.venue))];
  return (
    <article className="choice-card">
      <div className="choice-photo">
        <img src={idea.img} alt="" width={600} height={750} loading="lazy" decoding="async" />
        <span className="choice-topic">{idea.topic}</span>
        <img className="choice-monk" src="/ideas/monk-search-sm.png" alt="" width={116} height={120} loading="lazy" />
      </div>
      <div className="choice-body">
        <p className="choice-say">“{idea.say}”</p>
        <p className="eyebrow">Holds {idea.basket.length} positions on {venues.map((v) => VENUE_NAMES[v] ?? v).join(", ")}</p>
        <ul className="choice-pos">
          {idea.basket.map((p) => (
            <li key={p.productId}>
              <AssetLogo subject={{ rail: p.rail, productId: p.productId, symbol: p.symbol, name: p.name }} venue={p.venue} size={30} />
              <span className="choice-name">
                <b>{p.name}</b>
                <span className="muted small block">{p.rail === "prediction" ? `${VENUE_NAMES[p.venue] ?? p.venue} via Jupiter` : `${VENUE_NAMES[p.venue] ?? p.venue} ${KIND_WORD[p.rail]}`}</span>
              </span>
              <span className={`pill pill-${p.side}`}>{p.side === "short" ? "↓ " : p.side === "long" ? "↑ " : ""}{SIDE_WORD[p.side]}</span>
              <b className="mono choice-w">{p.weight}%</b>
            </li>
          ))}
        </ul>
        <div className="choice-bar" aria-hidden="true">
          {idea.basket.map((p) => <i key={p.productId} className={`side-${p.side}`} style={{ flexGrow: p.weight }} />)}
        </div>
        <button className="btn btn-line btn-sm" type="button" onClick={() => navigate(`/c/${startTake(idea.say).id}`)}>Try this take →</button>
      </div>
    </article>
  );
}

function Markets() {
  const [q, setQ] = useState("AI");
  const [tags, setTags] = useState("");
  const [rows, setRows] = useState<CatalogMarket[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const search = async () => {
    setBusy(true);
    setErr(null);
    try {
      const params = new URLSearchParams({ q, executableOnly: "true", minVolumeUsd: "10000", limit: "20" });
      if (tags) params.set("tags", tags);
      const r = await backend<{ markets: CatalogMarket[] }>(null, `/v1/catalog/predictions?${params}`);
      setRows(r.markets ?? []);
    } catch (e) {
      setErr(explain(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void search();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <section className="stack">
      <form className="row-gap wrap" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <input className="input grow" id="market-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search markets, e.g. fed rates" aria-label="Search markets" />
        <select className="input" id="market-tags" value={tags} onChange={(e) => setTags(e.target.value)} aria-label="Category">
          <option value="">All topics</option>
          <option value="politics">Politics</option>
          <option value="economy">Economy</option>
          <option value="crypto">Crypto</option>
          <option value="tech">Tech</option>
          <option value="sports">Sports</option>
        </select>
        <button className="btn btn-ink" disabled={busy}>{busy ? "Searching…" : "Search"}</button>
      </form>
      <ErrorNote>{err}</ErrorNote>
      {rows && rows.length === 0 && <p className="muted">No open markets match. Try fewer words.</p>}
      <ul className="list">
        {rows?.map((m) => (
          <li key={`${m.venue}-${m.marketId}`} className="list-row">
            <AssetLogo subject={{ rail: "prediction", productId: m.marketId, name: m.title }} size={44} square />
            <span className="grow">
              <b>{m.title}</b>
              <span className="muted small block">{m.venue === "jupiter" ? "Jupiter Prediction" : m.venue}{m.volume24hUsd ? ` · ${compact(m.volume24hUsd)} traded today` : ""}{m.closesAt ? ` · closes ${new Date(m.closesAt).toLocaleDateString()}` : ""}</span>
            </span>
            <button className="btn btn-line btn-sm" onClick={() => navigate(`/c/${startTake(`I think this will happen: ${m.title}`).id}`)}>Make it a take</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Products() {
  const [tickers, setTickers] = useState("NVDA, TSLA, BTC, GOLD");
  const [kind, setKind] = useState<"company" | "token" | "commodity">("company");
  const [rows, setRows] = useState<CatalogProduct[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const search = async () => {
    setBusy(true);
    setErr(null);
    try {
      const list = tickers.split(/[\s,]+/).filter(Boolean).slice(0, 20).map((t) => t.toUpperCase()).join(",");
      const r = await backend<{ products: CatalogProduct[] }>(null, `/v1/catalog/products?tickers=${encodeURIComponent(list)}&kind=${kind}`);
      setRows(r.products ?? []);
    } catch (e) {
      setErr(explain(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void search();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);
  return (
    <section className="stack">
      <form className="row-gap wrap" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <input className="input grow" id="tickers" value={tickers} onChange={(e) => setTickers(e.target.value)} placeholder="Tickers, e.g. NVDA, TSLA" aria-label="Tickers" />
        <select className="input" id="kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="Kind">
          <option value="company">Stocks and pre-IPO</option>
          <option value="token">Crypto</option>
          <option value="commodity">Commodities</option>
        </select>
        <button className="btn btn-ink" disabled={busy}>{busy ? "Looking…" : "Look up"}</button>
      </form>
      <ErrorNote>{err}</ErrorNote>
      {rows && rows.length === 0 && <p className="muted">Nothing listed for those tickers in this category.</p>}
      <ul className="list">
        {rows?.map((p) => (
          <li key={`${p.venue ?? ""}-${p.productId}`} className="list-row">
            <AssetLogo subject={{ rail: p.kind === "perp" ? "perp" : "spot", productId: p.productId, symbol: p.symbol, entityKey: p.entityKey, name: p.name }} venue={p.venue} size={40} />
            <span className="grow">
              <b>{p.name}</b>
              <span className="muted small block"><span className="mono">{p.symbol}</span> · {p.kind === "perp" ? "Perp" : "Token"}{p.venue ? ` on ${VENUE_NAMES[p.venue] ?? p.venue}` : ""} · {p.shortable ? "Long or short" : "Long only"}{p.liquidityUsd ? ` · ${compact(p.liquidityUsd)} liquidity` : ""}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
