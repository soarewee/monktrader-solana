/**
 * The complete set of Solana programs a transaction may call before the user is asked to sign it. The pre-sign guard
 * (solanaGuard.ts) refuses anything else, so a bad build from a venue API never reaches the wallet prompt.
 */

export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

/** Programs our venues use, plus the plumbing they need. Add a venue's program here when the venue lands. */
export const SOLANA_BASE_PROGRAMS = [
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  TOKEN_2022_PROGRAM, // xStocks are token-2022
  ATA_PROGRAM,
  "ComputeBudget111111111111111111111111111111",
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", // Jupiter aggregator v6 (Metis routes)
  "routeUGWgWzqBWFcrCfv8tritsqukccJPu3q5GPP3xS", // Raydium AMM routing (Trade API swaps; pools are reached by CPI)
  "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih", // Phoenix (Eternal) perps: register, deposit, orders
  "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy", // Ember: wallet USDC → Phoenix USDC on deposit
  "jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9", // Jupiter Lend Earn: deposit / redeem (one instruction; liquidity layer by CPI)
  "KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd", // Kamino kVaults: deposit / withdraw (lending reserves by CPI)
  "FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr", // Kamino Farms: stakes vault shares on deposit, unstakes on withdraw
  "PCFA5iYgmqK6MqPhWNKg7Yv7auX7VZ4Cx7T1eJyrAMH", // Pacifica deposit (USDC into the exchange vault by CPI)
  "3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp", // Jupiter prediction markets (CreateOrder2; observed in a real POST /orders tx 2026-11-22)
];
