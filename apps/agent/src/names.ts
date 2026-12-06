import type { AssetClass } from "./basket.js";
import { COIN_NAMES } from "./names.generated.js";

/**
 * What each thing on the menu is called, so that a leg is named after what is actually bought.
 *
 * The model picks tickers from the menu and can file one under the wrong name: it wanted Hedera, we do not list
 * HBAR, and it wrote HYPE, so a leg called "Hedera" bought Hyperliquid (seen 2026-12-06). Two things follow from
 * the names here, with no model involved:
 *   - `sameAsset`: a ticker stays on a link only when the link's name is a name of that ticker;
 *   - `shownName`: the leg the user reads carries the listing's own name, not the model's.
 *
 * Names come from three places: the venue's name for the listing (sent with the menu), CoinGecko for crypto
 * (`names.generated.ts`, rebuilt by scripts/build-names.mts), and the hand-kept list below for what neither covers:
 * company names the venues shorten, commodities, currencies and index funds.
 */
interface Named {
  ticker: string;
  assetClass: AssetClass;
  /** The venue's name for it, when it has one. */
  name?: string;
}

/** `shown` replaces the venue's name on the leg; `also` are more names people use. Keys are upper-case tickers. */
const BY_HAND: Record<string, { shown?: string; also?: string[] }> = {
  // Companies the venues list under a short or tailed name.
  AMD: { shown: "AMD", also: ["advanced micro devices"] },
  ARM: { shown: "Arm", also: ["arm holdings"] },
  ASML: { shown: "ASML" },
  BABA: { also: ["alibaba group"] },
  GOOGL: { shown: "Alphabet (Google)", also: ["alphabet", "google"] },
  IBM: { shown: "IBM", also: ["international business machines"] },
  KLAC: { shown: "KLA", also: ["kla"] },
  META: { shown: "Meta", also: ["facebook", "meta platforms"] },
  MSTR: { shown: "Strategy (MicroStrategy)", also: ["microstrategy", "strategy"] },
  MU: { also: ["micron technology"] },
  SKHY: { shown: "SK Hynix", also: ["sk hynix", "hynix"] },
  SAMSUNG: { shown: "Samsung Electronics", also: ["samsung"] },
  SPCX: { also: ["spacex", "space exploration technologies"] },
  TSM: { shown: "TSMC", also: ["tsmc", "taiwan semiconductor"] },
  // Funds and indices.
  SPY: { shown: "S&P 500 (SPY)", also: ["s&p 500", "s&p", "sp500", "us stocks", "us stock market"] },
  SP500: { shown: "S&P 500", also: ["s&p 500", "s&p", "us stocks", "us stock market"] },
  QQQ: { shown: "Nasdaq 100 (QQQ)", also: ["nasdaq"] },
  TLT: { shown: "Long-dated US Treasuries (TLT)", also: ["treasuries", "treasury", "us government bonds"] },
  SOXL: { shown: "Semiconductors, 3x daily (SOXL)", also: ["semiconductor", "chip stocks", "chipmakers"] },
  URNM: { shown: "Uranium miners (URNM)", also: ["uranium"] },
  DRAM: { shown: "Memory chip makers (DRAM)", also: ["memory chips", "memory makers"] },
  GLD: { shown: "Gold (GLD)", also: ["gold"] },
  // Commodities.
  GOLD: { shown: "Gold", also: ["xau"] },
  XAU: { shown: "Gold", also: ["gold"] },
  PAXG: { shown: "Gold (PAX Gold)", also: ["gold"] },
  SILVER: { shown: "Silver", also: ["xag"] },
  XAG: { shown: "Silver", also: ["silver"] },
  WTI: { shown: "Crude oil (WTI)", also: ["oil", "crude", "west texas"] },
  WTIOIL: { shown: "Crude oil (WTI)", also: ["oil", "crude", "west texas"] },
  CL: { shown: "Crude oil (WTI)", also: ["oil", "crude", "west texas"] },
  COPPER: { shown: "Copper" },
  NATGAS: { shown: "Natural gas", also: ["natural gas"] },
  PLATINUM: { shown: "Platinum" },
  // Currencies trade as a pair, and the leg says which way round.
  EURUSD: { shown: "Euro against the US dollar", also: ["euro", "dollar", "eur"] },
  GBPUSD: { shown: "British pound against the US dollar", also: ["pound", "sterling", "dollar", "gbp"] },
  USDJPY: { shown: "US dollar against the Japanese yen", also: ["yen", "dollar", "jpy"] },
  // Crypto whose usual name is not the listed one.
  XRP: { shown: "XRP", also: ["ripple"] },
  BNB: { also: ["binance coin", "binance"] },
  BTC: { also: ["bitcoin"] },
  ETH: { also: ["ethereum", "ether"] },
  SOL: { also: ["solana"] },
  SUI: { also: ["sui network"] },
  DOGE: { also: ["dogecoin"] },
  ADA: { also: ["cardano"] },
  XLM: { also: ["stellar"] },
  TRUMP: { shown: "Official Trump (TRUMP)", also: ["trump coin", "trump memecoin"] },
};

/** Tails the venues put on a name that say how it trades, not what it is. */
const TAILS = /\s+(xStock|PreStocks|savings|-\s*Backpack Securities|\(Ondo Tokenized\))\s*$/i;
/** Words that say what kind of thing it is, not which one. */
const NOISE = new Set(["the", "and", "inc", "corp", "corporation", "company", "group", "holdings", "plc", "ltd", "token", "coin", "protocol", "network", "perp", "stock", "shares", "etf", "fund", "trust", "index", "year", "bond", "long", "dated", "term", "price", "futures", "common", "class", "against", "official"]);

const lower = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
const words = (text: string) => lower(text).replace(/[^\p{L}\p{N}&]+/gu, " ").split(" ").filter(Boolean);
const squash = (text: string) => lower(text).replace(/[^\p{L}\p{N}]+/gu, "");
/** Do two words name the same thing: equal, or the same first five letters ("treasuries", "treasury")? */
const sameWord = (a: string, b: string) => a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5));
const bare = (ticker: string) => ticker.trim().replace(/^\$/, "").toUpperCase();

/** The venue's name without its tail, or nothing when that is only the ticker again. */
function venueName(l: Named): string | undefined {
  const name = l.name?.replace(TAILS, "").trim();
  return name && squash(name) !== squash(bare(l.ticker)) ? name : undefined;
}

/** Whose name is this, exactly? "bitcoincash" → BCH. Lets "Bitcoin Cash" be told from Bitcoin, which shares a word. */
const OWNERS = new Map<string, Set<string>>();
const own = (name: string, ticker: string) => OWNERS.set(squash(name), (OWNERS.get(squash(name)) ?? new Set()).add(bare(ticker)));
for (const [ticker, names] of Object.entries(COIN_NAMES)) for (const name of names) own(name, ticker);
for (const [ticker, hand] of Object.entries(BY_HAND)) for (const name of hand.also ?? []) own(name, ticker);

/** Every name we have for a listing, the ticker aside. */
export function namesOf(l: Named): string[] {
  const hand = BY_HAND[bare(l.ticker)];
  const coin = l.assetClass === "crypto" ? (COIN_NAMES[l.ticker.toUpperCase()] ?? COIN_NAMES[bare(l.ticker)] ?? []) : [];
  return [...new Set([venueName(l), ...coin, hand?.shown, ...(hand?.also ?? [])].filter((n): n is string => !!n))];
}

/**
 * Is buying this listing buying the thing called `entity`? The same answer every time:
 *  - `entity` contains the ticker as a word ("XRP", "SPY ETF");
 *  - it is not exactly the name of another ticker we know ("Bitcoin Cash" is BCH, never BTC);
 *  - and it shares a word with one of the listing's names ("Cardano" for ADA, "long-dated US Treasuries" for TLT);
 *  - or we have no name at all for the listing, and the ticker is `entity` shortened: its letters appear in it in
 *    order from the first (NVDA in "Nvidia"). With any name on file this last rule is not used.
 * "Hedera" over HYPE fails all of them. In doubt the answer is no: a leg left out costs less than a wrong asset.
 */
export function sameAsset(entity: string, listing: Named): boolean {
  const ticker = bare(listing.ticker).toLowerCase();
  const mine = words(entity);
  const flat = squash(entity);
  if (mine.includes(ticker) || flat === ticker) return true;
  // A name that is exactly another listing's name is that other listing.
  const owners = OWNERS.get(flat);
  if (owners && !owners.has(bare(listing.ticker))) return false;
  const names = namesOf(listing);
  if (names.length > 0) {
    const said = mine.filter((w) => !NOISE.has(w));
    return names.some((name) => {
      if (squash(name) === flat || (name.includes(" ") && lower(entity).includes(lower(name)))) return true;
      const theirs = words(name).filter((w) => !NOISE.has(w) && w !== ticker);
      return said.some((a) => theirs.some((b) => a.length >= 3 && b.length >= 3 && sameWord(a, b)));
    });
  }
  if (ticker.length < 3 || flat[0] !== ticker[0]) return false;
  let at = 0;
  for (const letter of ticker) {
    at = flat.indexOf(letter, at) + 1;
    if (at === 0) return false;
  }
  return true;
}

/** What the leg is called in the basket: the listing's own name. Nothing when we have none, and the link's stays. */
export function shownName(l: Named): string | undefined {
  const hand = BY_HAND[bare(l.ticker)]?.shown;
  if (hand) return hand;
  return venueName(l) ?? (l.assetClass === "crypto" ? COIN_NAMES[l.ticker.toUpperCase()]?.[0] : undefined);
}
