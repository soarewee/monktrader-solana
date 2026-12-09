/** An illustrative ledger in integer cents. It has no wallet, venue, or backend dependency. */
export type Strategy = "loop" | "pool";

export interface PaperPosition {
  principal: number;
  /** Exposure multiple for a loop, percentage allocated to SPYx for a pool. */
  setting: number;
  nextDay: boolean;
}

export interface DemoAccount {
  cash: number;
  loop: PaperPosition | null;
  pool: PaperPosition | null;
}

export const newAccount = (): DemoAccount => ({ cash: 1_000_000, loop: null, pool: null });

export function validPosition(strategy: Strategy, position: PaperPosition) {
  return Number.isSafeInteger(position.principal) && position.principal >= 100 &&
    (strategy === "loop" ? [1.25, 1.5, 2] : [25, 50, 75]).includes(position.setting) &&
    typeof position.nextDay === "boolean";
}

export function previewLoop({ principal, setting, nextDay }: PaperPosition) {
  const exposure = Math.round(principal * setting);
  const borrowed = exposure - principal;
  // The next-day example marks MU down 5% and adds one day of simple 6% annual interest.
  const collateral = nextDay ? Math.round(exposure * 0.95) : exposure;
  const interest = nextDay ? Math.round(borrowed * 0.06 / 365) : 0;
  return { collateral, borrowed, interest, equity: collateral - borrowed - interest };
}

export function previewPool({ principal, setting, nextDay }: PaperPosition) {
  const spy = Math.round(principal * setting / 100);
  const qqq = principal - spy;
  // Flat token prices, all liquidity in range: share $200 of fees with $100k of existing liquidity.
  const fees = nextDay ? Math.round(20_000 * (principal / (10_000_000 + principal))) : 0;
  return { spy, qqq, fees, equity: principal + fees };
}

export type PaperAction =
  | { type: "open"; strategy: Strategy; principal: number; setting: number }
  | { type: "advance" | "close"; strategy: Strategy };

export function trade(account: DemoAccount, action: PaperAction): DemoAccount {
  const strategy = action.strategy;
  const position = account[strategy];
  if (action.type === "open") {
    const opened = { principal: action.principal, setting: action.setting, nextDay: false };
    if (position || !validPosition(strategy, opened) || opened.principal > account.cash) return account;
    return { ...account, cash: account.cash - opened.principal, [strategy]: opened };
  }
  if (!position) return account;
  if (action.type === "advance") return { ...account, [strategy]: { ...position, nextDay: true } };
  const proceeds = strategy === "loop" ? previewLoop(position).equity : previewPool(position).equity;
  return { ...account, cash: account.cash + proceeds, [strategy]: null };
}
