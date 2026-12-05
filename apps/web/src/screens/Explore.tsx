import { useEffect, useState } from "react";
import { AssetLogo } from "../components/AssetLogo";
import { ErrorNote, Segmented } from "../components/ui";
import { backend, explain } from "../lib/api";
import { startTake } from "../lib/conversation";
import { VENUE_NAMES } from "../lib/format";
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
        <Segmented label="What to browse" value={tab} onChange={setTab} options={[{ value: "markets", label: "Prediction markets" }, { value: "products", label: "Stocks, crypto, commodities" }]} />
      </header>
      {tab === "markets" ? <Markets /> : <Products />}
    </div>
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
