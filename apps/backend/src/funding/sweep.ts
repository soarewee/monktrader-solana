import { AccountRole, isAddress, type Address, type Instruction } from "@solana/kit";
import { postJson } from "../lib/http.js";
import { compileUnsigned, type LatestBlockhash } from "../lib/solanaTx.js";
import { associatedTokenAddress } from "../rails/spot/raydium.js";
import { ATA_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "../signers/programs.js";

/**
 * Empties the Privy wallet made on login into another Solana wallet of the user's, and closes its token accounts.
 * The user signs every transaction in the browser; the server only builds them and relays what was signed.
 *
 * It runs in rounds. While the wallet has token accounts, a round moves each token (creating the receiving account
 * if needed) and closes the emptied account, which returns its rent to the wallet. When none are left, the last
 * round sends all the SOL, so the wallet ends at zero.
 */

export const WSOL_MINT = "So11111111111111111111111111111111111111112";
/** Programs a sweep transaction may call, and nothing else. */
export const SWEEP_PROGRAMS = ["ComputeBudget111111111111111111111111111111", SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM];
/** Token accounts per transaction (create receiving account + transfer + close each). */
const PER_TX = 4;
/** The SOL transfer is one tiny instruction: a small compute limit keeps the fee exact and low. */
const SOL_TX_UNITS = 1_000;
const SOL_TX_MICROLAMPORTS = 100_000;
const BASE_FEE = 5_000;

export interface TokenAccount {
  account: string;
  mint: string;
  program: string;
  raw: bigint;
  decimals: number;
}

export interface SweepRound {
  step: "tokens" | "sol" | "done";
  transactions: string[];
  /** What this round moves, for the confirm screen. */
  moves: { mint: string; amount: string }[];
  lamports?: string;
}

const w = (address: string): { address: Address; role: AccountRole } => ({ address: address as Address, role: AccountRole.WRITABLE });
const ws = (address: string): { address: Address; role: AccountRole } => ({ address: address as Address, role: AccountRole.WRITABLE_SIGNER });
const r = (address: string): { address: Address; role: AccountRole } => ({ address: address as Address, role: AccountRole.READONLY });
const rs = (address: string): { address: Address; role: AccountRole } => ({ address: address as Address, role: AccountRole.READONLY_SIGNER });
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};

export const createAtaIdempotentIx = (payer: string, ata: string, owner: string, mint: string, tokenProgram: string): Instruction => ({
  programAddress: ATA_PROGRAM as Address,
  accounts: [ws(payer), w(ata), r(owner), r(mint), r(SYSTEM_PROGRAM), r(tokenProgram)],
  data: new Uint8Array([1]),
});

export const transferCheckedIx = (source: string, mint: string, dest: string, authority: string, raw: bigint, decimals: number, tokenProgram: string): Instruction => ({
  programAddress: tokenProgram as Address,
  accounts: [w(source), r(mint), w(dest), rs(authority)],
  data: new Uint8Array([12, ...u64(raw), decimals]),
});

export const closeAccountIx = (account: string, dest: string, authority: string, tokenProgram: string): Instruction => ({
  programAddress: tokenProgram as Address,
  accounts: [w(account), w(dest), rs(authority)],
  data: new Uint8Array([9]),
});

export const solTransferIx = (from: string, to: string, lamports: bigint): Instruction => ({
  programAddress: SYSTEM_PROGRAM as Address,
  accounts: [ws(from), w(to)],
  data: new Uint8Array([2, 0, 0, 0, ...u64(lamports)]),
});

/** What the sweep needs from the chain. */
export interface SweepChain {
  tokenAccounts(owner: string): Promise<TokenAccount[]>;
  lamports(owner: string): Promise<bigint>;
  latest(): Promise<LatestBlockhash>;
}

export function rpcSweepChain(rpcUrl: string, latest: () => Promise<LatestBlockhash>): SweepChain {
  type Parsed = { result?: { value: { pubkey: string; account: { data: { parsed: { info: { mint: string; tokenAmount: { amount: string; decimals: number } } } } } }[] } };
  return {
    async tokenAccounts(owner) {
      const all = await Promise.all([TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map(async (program) => {
        const res = await postJson<Parsed>(rpcUrl, { jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner", params: [owner, { programId: program }, { encoding: "jsonParsed" }] });
        return (res.result?.value ?? []).map((v) => {
          const i = v.account.data.parsed.info;
          return { account: v.pubkey, mint: i.mint, program, raw: BigInt(i.tokenAmount.amount), decimals: i.tokenAmount.decimals };
        });
      }));
      return all.flat();
    },
    async lamports(owner) {
      const res = await postJson<{ result?: { value: number } }>(rpcUrl, { jsonrpc: "2.0", id: 1, method: "getBalance", params: [owner] });
      return BigInt(res.result?.value ?? 0);
    },
    latest,
  };
}

export const isSolanaAddress = (a: unknown): a is string => typeof a === "string" && isAddress(a);

/** The next round of the sweep from `owner` to `to`. */
export async function buildSweepRound(chain: SweepChain, owner: string, to: string): Promise<SweepRound> {
  const accounts = await chain.tokenAccounts(owner);
  if (accounts.length) {
    const latest = await chain.latest();
    const transactions: string[] = [];
    for (let i = 0; i < accounts.length; i += PER_TX) {
      const ixs: Instruction[] = [];
      for (const a of accounts.slice(i, i + PER_TX)) {
        // Wrapped SOL comes back as SOL when its account closes, and leaves with the SOL in the last round.
        if (a.raw > 0n && a.mint !== WSOL_MINT) {
          const dest = await associatedTokenAddress(to, a.mint, a.program);
          ixs.push(createAtaIdempotentIx(owner, dest, to, a.mint, a.program), transferCheckedIx(a.account, a.mint, dest, owner, a.raw, a.decimals, a.program));
        }
        ixs.push(closeAccountIx(a.account, owner, owner, a.program));
      }
      transactions.push(compileUnsigned(owner, latest, ixs));
    }
    const moves = accounts.filter((a) => a.raw > 0n && a.mint !== WSOL_MINT).map((a) => ({ mint: a.mint, amount: formatUnits(a.raw, a.decimals) }));
    return { step: "tokens", transactions, moves };
  }
  const lamports = await chain.lamports(owner);
  const fee = BigInt(BASE_FEE) + BigInt(Math.ceil((SOL_TX_UNITS * SOL_TX_MICROLAMPORTS) / 1_000_000));
  // All of it, to the lamport: an account left with less than its rent-exempt minimum would make the transfer fail.
  if (lamports <= fee) return { step: "done", transactions: [], moves: [] };
  const amount = lamports - fee;
  const tx = compileUnsigned(owner, await chain.latest(), [solTransferIx(owner, to, amount)], { computeUnits: SOL_TX_UNITS, microLamports: SOL_TX_MICROLAMPORTS });
  return { step: "sol", transactions: [tx], moves: [], lamports: amount.toString() };
}

export function formatUnits(raw: bigint, decimals: number): string {
  const s = raw.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}
