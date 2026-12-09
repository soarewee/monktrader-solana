export type Strategy = "earn" | "short";
export type Stock = "MU" | "NVDAx";
export type Prices = Record<Stock | "NFLX", number>;
export const terms = { borrow: 0.06, supply: 0.08, maxLtv: 0.50, liquidationLtv: 0.70, maintenance: 0.08 };
export const quoteLife = 60_000;
export const day = 86_400_000;
export const plans = {
  earn: { stock: "MU", name: "Earn with Micron", market: "Kamino Backpack Market", destination: "Kamino USDC lending" },
  short: { stock: "NVDAx", name: "Hold NVIDIA, short Netflix", market: "Kamino xStocks", destination: "Phoenix NFLX perp" },
} as const;

export function stockIntent(input: string): Strategy | "choose" | null {
  const s = input.normalize("NFKC").toLowerCase();
  const micron = /\b(mu|micron)\b|마이크론/.test(s);
  const nvidia = /\b(nvda[x]?|nvidia)\b|엔비디아|엔비디아엑스/.test(s);
  const netflix = /\b(nflx|netflix)\b|넷플릭스/.test(s);
  const short = /\b(short|hedge|bet against)\b|숏|공매도|하락에/.test(s);
  if (/\b(don't|do not|never|without) (short|shorting|lend|lending)\b|숏.{0,3}(싫|말|안)|빌리기 싫/.test(s)) return null;
  const earn = /\b(earn|earning|yield|interest|lend|deposit|income)\b|이자|예치|예금|수익/.test(s);
  // Explicitly different actions stay in the normal conversation. Never replace a requested asset or rail.
  if (/\b(meteora|loop|leverage|instead of|don't borrow|do not borrow|without borrowing)\b|루핑|레버리지|메테오라|차입 없이|대출 없이|빌리지/.test(s)) return null;
  if (nvidia && netflix && short && !micron) return "short";
  if (micron && earn && !short && !netflix && !nvidia) return "earn";
  if (/put my stocks to work|make my stocks earn|내 주식.{0,14}(활용|굴리)|보유 주식.{0,14}(활용|굴리)/.test(s)) return "choose";
  return null;
}

export interface Result { collateral: number; debt: number; destination: number; pnl: number; shortPnl: number; interest: number; ltv: number; }
export interface Holding {
  id: string; kind: Strategy; units: number; loan: number; entry: Prices; opened: number;
  status: "active" | "closed" | "liquidated" | "shortfall";
  settlement?: { values: Result; at: number; sold: number; returned: number; residual: number };
}
export interface Book {
  revision: number; offset: number; prices: Prices; free: Record<Stock, number>; cash: number; positions: Holding[];
}
export function newBook(): Book {
  return { revision: 0, offset: 0, prices: { MU: 100, NVDAx: 200, NFLX: 100 }, free: { MU: 10, NVDAx: 5 }, cash: 0, positions: [] };
}
export function valueOf(p: Holding, b: Book, now: number): Result {
  if (p.settlement) return p.settlement.values;
  const years = Math.max(0, now + b.offset - p.opened) / (365 * day);
  const cents = (value: number) => Math.round(value * 100) / 100;
  const debt = cents(p.loan * (1 + terms.borrow) ** years);
  const collateral = p.units * b.prices[plans[p.kind].stock];
  const shortPnl = p.kind === "short" ? (p.entry.NFLX - b.prices.NFLX) * p.loan / p.entry.NFLX : 0;
  const destination = cents(p.kind === "earn" ? p.loan * (1 + terms.supply) ** years : p.loan + shortPnl);
  return { collateral, debt, destination, pnl: collateral + destination - debt - p.units * p.entry[plans[p.kind].stock],
    shortPnl, interest: debt - p.loan, ltv: debt / collateral };
}
export interface Ticket { id: string; kind: Strategy; units: number; loan: number; revision: number; at: number; }
export function validate(b: Book, t: Ticket, now: number) {
  if (b.revision !== t.revision || now - t.at >= quoteLife || now < t.at) throw Error("Your quote has changed. Refresh it to continue.");
  const stock = plans[t.kind].stock;
  if (!Number.isFinite(t.units) || t.units <= 0 || t.units > b.free[stock] + 1e-9) throw Error("Choose a collateral amount within your available shares.");
  if (!Number.isFinite(t.loan) || t.loan < 1 || t.loan > t.units * b.prices[stock] * terms.maxLtv + 1e-8) throw Error("Borrow at least 1 USDC and stay within the borrowing limit.");
}
export function openPosition(b: Book, t: Ticket, now: number) {
  if (b.positions.some(p => p.id === t.id)) return;
  validate(b, t, now);
  const stock = plans[t.kind].stock;
  b.free[stock] -= t.units;
  b.positions.unshift({ id: t.id, kind: t.kind, units: t.units, loan: t.loan, entry: { ...b.prices }, opened: now + b.offset, status: "active" });
  b.revision++;
}

export type Payment = "proceeds" | "cash" | "sell";
export function closePosition(b: Book, id: string, method: Payment, now: number, forced = false) {
  const p = b.positions.find(row => row.id === id);
  if (!p) throw Error("This take could not be found.");
  if (p.status !== "active") return;
  const v = valueOf(p, b, now);
  const stock = plans[p.kind].stock;
  const gap = Math.max(0, v.debt - v.destination);
  if (!forced && method === "proceeds" && gap > 0.000001) throw Error("Choose how to cover the repayment shortfall.");
  if (method === "cash" && gap > b.cash + 0.000001) throw Error("There is not enough available USDC.");
  const sold = method === "sell" ? Math.min(p.units, gap / b.prices[stock]) : 0;
  const residual = method === "sell" ? Math.max(0, gap - sold * b.prices[stock]) : 0;
  if (!forced && residual > 0.000001) throw Error("The collateral cannot cover the full repayment.");
  b.cash += Math.max(0, v.destination - v.debt) - (method === "cash" ? gap : 0);
  b.cash = Math.max(0, b.cash);
  b.free[stock] += p.units - sold;
  p.settlement = { values: v, at: now + b.offset, returned: p.units - sold, sold, residual };
  p.status = residual > 0.000001 ? "shortfall" : forced ? "liquidated" : "closed";
  b.revision++;
}

export function applyScenario(b: Book, prices: Prices, days: number, now: number) {
  if (!Number.isInteger(days) || days < 0 || days > 365 || Object.values(prices).some(v => !Number.isFinite(v) || v < 0.01 || v > 1e7)) throw Error("Enter positive prices and 0–365 days.");
  b.offset += days * day;
  b.prices = { ...prices };
  for (const p of b.positions.filter(p => p.status === "active")) {
    const v = valueOf(p, b, now);
    const marginFloor = terms.maintenance * p.loan * prices.NFLX / p.entry.NFLX;
    if (v.ltv >= terms.liquidationLtv || (p.kind === "short" && v.destination <= marginFloor)) closePosition(b, p.id, "sell", now, true);
  }
  b.revision++;
}

// IndexedDB serializes writes from different tabs, including the initial allocation.
let database: Promise<IDBDatabase> | undefined;
function connect() {
  if (!database) database = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("monktrader.stock-practice", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("accounts");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { database = undefined; reject(Error("Your practice account could not be opened.")); };
  });
  return database;
}
export async function account(owner: string, edit?: (b: Book) => void): Promise<Book> {
  const db = await connect();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("accounts", edit ? "readwrite" : "readonly");
    const store = tx.objectStore("accounts");
    const read = store.get(owner);
    let book: Book;
    let failure: unknown;
    read.onsuccess = () => {
      book = read.result ?? newBook();
      if (edit) {
        try { edit(book); store.put(book, owner); }
        catch (e) { failure = e; tx.abort(); }
      }
    };
    tx.onabort = () => reject(failure ?? Error("Your changes could not be saved. Try again."));
    tx.onerror = () => reject(Error("Your practice account could not be saved."));
    tx.oncomplete = () => resolve(book);
  });
}
