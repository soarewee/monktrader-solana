import type { Db } from "../db/db.js";

/**
 * Monktrader's own terms, shown in onboarding before the first real-money order. A user accepts one version;
 * changing the text means bumping TERMS_VERSION, and every user is asked again.
 *
 * Draft written by the dev team for the hackathon build (2026-12-03). It is not legal advice and has not been
 * reviewed by counsel.
 */
export const TERMS_VERSION = "2026-12-09.2";

export const TERMS_TEXT = `Monktrader Terms of Service (version ${TERMS_VERSION})

Please read all of this. You can accept only after scrolling to the end.

1. What Monktrader does
Monktrader is software. You describe an idea in a sentence; Monktrader proposes a basket of trades with a reason and a source for each one. Nothing is traded until you approve the basket. Paper trading is the default; real money is used only when you approve a live basket.

2. Your wallet and your signature
Your money stays in your own Solana wallet, one you connect yourself (for example Phantom, Solflare, Backpack or MetaMask). Monktrader does not create or hold a wallet for you, and holds no key that can sign for your wallet. Every order is signed by you, in your wallet, when you approve it. Monktrader builds each transaction and checks it first: it only calls the venues listed below, your wallet pays its fee, and it does not send your tokens to anyone else or approve anyone to spend them. Monktrader cannot withdraw from venues or move your money without your signature.

3. Orders placed on your behalf
When you approve a basket or ask to close your positions, Monktrader prepares the orders and, once you have signed them, sends them on your behalf, as your agent, on these third-party Solana venues: Jupiter (swaps, Jupiter Lend and prediction markets), Raydium, Phoenix, Pacifica and Kamino. For Pacifica, you sign an order message for your Pacifica account; for Phoenix, you sign Phoenix order transactions for your Phoenix account. An order you don't sign in time, or decline, is not sent. Each venue account is yours. You are bound by each venue's own terms of use, and you confirm that you are allowed to use these venues where you live. Monktrader does not run these venues and is not responsible for their operation, outages or losses on them.

4. Withdrawals
Money you hold at a venue stays yours. Monktrader cannot withdraw it for you. Withdrawals (for example, moving idle margin from Phoenix back to your wallet) are signed by you, in your browser, when you ask for them.

5. Not advice, and the risks
Monktrader's suggestions are not investment, legal or tax advice. Trading can lose money. Perpetual futures can be liquidated. Prediction markets can resolve against you and may be restricted where you live. Smart contracts, venues, oracles and networks can fail. Quotes can move between approval and fill; Monktrader refuses a fill that moved more than the limit shown to you. Past results don't predict future ones.

6. Sponsored routes
Some venues pay Monktrader when an order fills on them. Monktrader always picks the best route for you first: a paying venue is used only if it is at least as good for you as the best route we found, and it is labeled "Sponsored" with the venue's name and what you get back. Venues see only the order (product, side, size and price). Your sentence, your themes and your personal data are never sent to a venue or advertiser.

7. Fees
Monktrader charges you nothing. Venue trading fees and Solana network fees apply and are shown in the quote.

8. No guarantee
Monktrader is provided as is, without warranties. To the extent the law allows, Monktrader is not liable for losses from trades you approved, from venue or network failures, or from prices moving.

9. Changes
If these terms change, Monktrader will ask you to accept the new version before you place another live trade.

By ticking the box you confirm that you have read these terms and accept them.`;

export interface TermsAcceptance {
  version: string;
  acceptedAt: number;
}

export interface TermsStore {
  /** The latest version this user accepted, or null. */
  latest(userId: string): Promise<TermsAcceptance | null>;
  accept(userId: string, version: string, at?: number): Promise<void>;
}

export async function hasAcceptedCurrent(store: TermsStore, userId: string): Promise<boolean> {
  return (await store.latest(userId))?.version === TERMS_VERSION;
}

export class MemoryTermsStore implements TermsStore {
  private readonly rows = new Map<string, TermsAcceptance>();
  async latest(userId: string) {
    return this.rows.get(userId) ?? null;
  }
  async accept(userId: string, version: string, at = Date.now()) {
    this.rows.set(userId, { version, acceptedAt: at });
  }
}

/** Every acceptance is kept (user, version, time), so we can show which text a user agreed to. */
export class PgTermsStore implements TermsStore {
  constructor(private readonly db: Db) {}
  async latest(userId: string) {
    const rows = await this.db`SELECT version, accepted_at FROM terms_acceptances WHERE user_id = ${userId} ORDER BY accepted_at DESC LIMIT 1`;
    const row = rows[0];
    return row ? { version: row.version as string, acceptedAt: Number(row.accepted_at) } : null;
  }
  async accept(userId: string, version: string, at = Date.now()) {
    await this.db`INSERT INTO terms_acceptances (user_id, version, accepted_at) VALUES (${userId}, ${version}, ${at})
      ON CONFLICT (user_id, version) DO NOTHING`;
  }
}
