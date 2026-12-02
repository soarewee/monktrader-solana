import type { PolicyCreateParams } from "@privy-io/node/resources";
import { PACIFICA_ALLOWED_TYPES } from "../signers/messageGuard.js";

/**
 * Server signer policy. Privy denies any method without a matching ALLOW rule, so this list is the complete set of
 * Solana programs our server key can ever sign for.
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

/** Solana: signTransaction only; every instruction must target an allowlisted program. */
export function buildSolanaServerPolicy(extraPrograms: string[] = []): PolicyCreateParams {
  const programs = [...new Set([...SOLANA_BASE_PROGRAMS, ...extraPrograms])];
  if (programs.length > 100) throw new Error("Privy `in` conditions accept at most 100 values");
  return {
    version: "1.0",
    name: "monktrader-solana server signer (allowlisted programs)",
    chain_type: "solana",
    rules: [
      // DENY wins over ALLOW. Allowlisted programs (System, Token) can move funds by themselves;
      // our flows never need these as top-level instructions (CPI inside venue programs is unaffected).
      {
        name: "Deny direct SOL transfers",
        method: "signTransaction",
        action: "DENY",
        conditions: [{ field_source: "solana_system_program_instruction", field: "instructionName", operator: "in", value: ["Transfer", "TransferWithSeed", "Assign", "AssignWithSeed"] }],
      },
      {
        name: "Deny direct token transfers/approvals",
        method: "signTransaction",
        action: "DENY",
        conditions: [{ field_source: "solana_token_program_instruction", field: "instructionName", operator: "in", value: ["Transfer", "TransferChecked", "Approve", "ApproveChecked", "SetAuthority", "CloseAccount"] }],
      },
      // Pacifica orders are signed messages. Both ends are pinned (conditions in a rule are ANDed): the message must
      // start like a canonical Pacifica message — so its bytes can never be a Solana transaction message (legacy would
      // need 123 signers, v0 starts with 0x80) — and end with an allowed order type (keys are sorted, "type" is last).
      // An ends_with-only rule let a legacy tx with a Memo suffix be signed as a "message".
      ...PACIFICA_ALLOWED_TYPES.map((t) => ({
        name: `Allow Pacifica ${t} messages`,
        method: "signMessage" as const,
        action: "ALLOW" as const,
        conditions: [
          { field_source: "message" as const, field: "content" as const, operator: "starts_with" as const, value: '{"data":{' },
          { field_source: "message" as const, field: "content" as const, operator: "ends_with" as const, value: `"type":"${t}"}` },
        ],
      })),
      {
        name: "Allow allowlisted programs",
        method: "signTransaction",
        action: "ALLOW",
        conditions: [{ field_source: "solana_program_instruction", field: "programId", operator: "in", value: programs }],
      },
    ],
  };
}
