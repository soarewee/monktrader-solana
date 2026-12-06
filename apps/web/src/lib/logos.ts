import { useEffect, useState } from "react";
import type { Rail } from "./types";

/**
 * A picture for everything the app trades, so a leg reads at a glance.
 *   Perps and stocks   Phoenix's own icon for each market it lists, saved in /logos/assets (115 markets, from
 *                      perp-api.phoenix.trade `metadata.logoUri`, Dec 6 2026), plus Pacifica's icon for the 23 markets
 *                      only Pacifica lists. A Pacifica or token version of the same name (XAU, NVDAx, NVDAon) uses the
 *                      same icon.
 *   Other tokens       Jupiter's token icon, looked up by mint (Anduril PreStocks and the like).
 *   Prediction markets The market's own picture, from Jupiter Prediction.
 *   Cash               USDC.
 * Anything without a picture gets its first letters on a coloured disc.
 */

const ASSETS = new Set(
  ("aapl aave ada aero amat amd amzn ansem ant arb arm asml avax avgo baba bnb bp btc cbrs chip coin copper crcl " +
    "crdo crm crv crwd crwv csco dell doge drv ena eth eurusd fartcoin fet fil gbpusd gold googl hood hype ibm " +
    "intc iren jto jup kbonk klac kpepe kshib link lit lly ltc mega met meta metadao mon morpho mrna mrvl msft " +
    "mstr mu nbis near net nflx nvda ondo open orca orcl ore panw pearl pltr pons pump qcom qqq ray render shaz " +
    "silver skhy skr sndk snow sol soxl spcx spy stonk sui tao tlt trx tsla tsm txn uni usdjpy virtual vvv wld wti " +
    "xlm xpl xrp zec zro " +
    // Pacifica-only markets, from app.pacifica.fi/imgs/tokens (Dec 6 2026).
    "2z aster bch dram icp kaito ldo natgas paxg pengu pippin platinum samsung sp500 strk trump urnm useless wif " +
    "wlfi xmr xten zk").split(" "),
);

/** Other venues' names for the same market, as the backend's perp router reads them. */
const ALIASES: Record<string, string> = {
  xau: "gold", xauusd: "gold", xag: "silver", xagusd: "silver",
  wtioil: "wti", cl: "wti", oil: "wti", usoil: "wti",
  skhynix: "skhy", wbtc: "btc", cbbtc: "btc", weth: "eth", jitosol: "sol", msol: "sol",
};

export const VENUE_LOGOS: Record<string, string> = {
  phoenix: "/logos/phoenix.png",
  pacifica: "/logos/pacifica.png",
  jupiter: "/logos/jupiter.png",
  "jupiter-lend": "/logos/jupiter.png",
  kamino: "/logos/kamino.png",
  "kamino-lend": "/logos/kamino.png",
  meteora: "/logos/meteora.svg",
  raydium: "/logos/raydium.png",
  // Prediction markets are bought through Jupiter, but the market itself is Polymarket's (or Kalshi's).
  polymarket: "/logos/polymarket.png",
  kalshi: "/logos/kalshi.png",
};

/** The icon file for a ticker, if there is one: "xyz:TSLA", "TSLAx", "TSLAon" and "tsla" all give tsla.svg. */
export function tickerLogo(symbol: string | undefined): string | undefined {
  if (!symbol) return undefined;
  const raw = symbol.trim();
  if (/^usdc$/i.test(raw)) return "/logos/usdc.png";
  const bare = raw.slice(raw.lastIndexOf(":") + 1).replace(/[-_ ](PERP|USD|USDC)$/i, "");
  const tries = [bare, bare.replace(/x$/, ""), bare.replace(/on$/, ""), bare.replace(/^1000/, "k")].map((s) => s.toLowerCase());
  for (const t of tries) {
    const key = ALIASES[t] ?? t;
    if (ASSETS.has(key)) return `/logos/assets/${key}.svg`;
    if (ASSETS.has(`k${key}`)) return `/logos/assets/k${key}.svg`;
  }
  return undefined;
}

/** What a picture is looked up from. Legs, positions and catalog rows all fit. */
export interface LogoSubject {
  rail?: Rail | string;
  productId?: string;
  symbol?: string;
  /** The catalog's underlying ticker, when it sent one (GOLD for Pacifica's XAU). */
  entityKey?: string;
  /** A name to take initials from when there is no picture. */
  name?: string;
}

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** A picture that is known without asking anyone, or a remote one to look up. */
function resolve(s: LogoSubject): { src?: string; remote?: { kind: "token" | "market"; id: string } } {
  if (s.rail === "earn") return { src: "/logos/usdc.png" };
  if (s.rail === "prediction" || /^POLY-/i.test(s.productId ?? "")) return s.productId ? { remote: { kind: "market", id: s.productId } } : {};
  const local = tickerLogo(s.entityKey) ?? tickerLogo(s.symbol) ?? (s.rail === "perp" ? tickerLogo(s.productId) : undefined);
  if (local) return { src: local };
  if (s.productId && MINT.test(s.productId)) return { remote: { kind: "token", id: s.productId } };
  return {};
}

// --- remote pictures, asked once per browser and kept ---

const CACHE_KEY = "monktrader.icons.v1";
/** Not found, kept a day before asking again. */
const MISS_TTL_MS = 24 * 60 * 60 * 1000;
type Cached = Record<string, string | number>;

let cache: Cached | null = null;
const inflight = new Map<string, Promise<string | undefined>>();

function readCache(): Cached {
  if (cache) return cache;
  try {
    cache = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}") as Cached;
  } catch {
    cache = {};
  }
  return cache;
}
function writeCache(key: string, value: string | number) {
  const c = readCache();
  c[key] = value;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(c));
  } catch {
    // Storage full or off: the picture is still shown this time.
  }
}
function cached(key: string): string | null | undefined {
  const v = readCache()[key];
  if (typeof v === "string") return v;
  if (typeof v === "number" && Date.now() - v < MISS_TTL_MS) return null;
  return undefined;
}

const httpsOnly = (u: unknown): string | undefined => (typeof u === "string" && /^https:\/\//.test(u) ? u : undefined);

async function lookUp(kind: "token" | "market", id: string): Promise<string | undefined> {
  const url = kind === "token"
    ? `https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(id)}`
    : `https://lite-api.jup.ag/prediction/v1/markets/${encodeURIComponent(id)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(String(res.status));
  const body = await res.json();
  if (kind === "token") return httpsOnly((Array.isArray(body) ? body : []).find((t: { id?: string }) => t.id === id)?.icon);
  const own = httpsOnly(body?.imageUrl);
  if (own || typeof body?.eventId !== "string") return own;
  // Some markets have no picture of their own; their event's picture stands for them.
  const ev = await fetch(`https://lite-api.jup.ag/prediction/v1/events/${encodeURIComponent(body.eventId)}`);
  return ev.ok ? httpsOnly((await ev.json())?.metadata?.imageUrl) : undefined;
}

function remoteIcon(kind: "token" | "market", id: string): Promise<string | undefined> {
  const key = `${kind}:${id}`;
  const known = cached(key);
  if (known !== undefined) return Promise.resolve(known ?? undefined);
  let p = inflight.get(key);
  if (!p) {
    p = lookUp(kind, id)
      .then((src) => {
        writeCache(key, src ?? Date.now());
        return src;
      })
      .catch(() => undefined)
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

/** The picture for a leg, position or catalog row. Remote ones arrive after a moment; until then, undefined. */
export function useLogo(s: LogoSubject): string | undefined {
  const { src, remote } = resolve(s);
  const key = remote ? `${remote.kind}:${remote.id}` : "";
  const [found, setFound] = useState<{ key: string; src?: string }>(() => ({ key, src: remote ? cached(key) ?? undefined : undefined }));
  useEffect(() => {
    if (!remote) return;
    let live = true;
    void remoteIcon(remote.kind, remote.id).then((s2) => live && setFound({ key, src: s2 }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return src ?? (found.key === key ? found.src : remote ? cached(key) ?? undefined : undefined);
}

/** One or two letters for a disc: "Anduril" is "A", "SK hynix" is "SK", "TRUMP" is "TR". */
export function initials(name: string | undefined): string {
  const words = (name ?? "?").replace(/[^A-Za-z0-9 ]/g, " ").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length > 1 && words[0].length <= 3) return (words[0] + words[1][0]).slice(0, 2).toUpperCase();
  return words[0].slice(0, words[0] === words[0].toUpperCase() ? 2 : 1).toUpperCase();
}

/** A steady colour per name, so the same thing always gets the same disc. */
export function discHue(name: string | undefined): number {
  let h = 0;
  for (const ch of name ?? "") h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}
