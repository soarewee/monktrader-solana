import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { CCTP } from "../funding/cctp/constants.js";
import { encodeEvmForwardHook, encodeHyperCoreForwardHook, evmToBytes32 } from "../funding/cctp/hookData.js";

export interface SolanaGuardPolicy {
  /** The wallet that must pay fees (the user's own wallet). */
  owner: string;
  allowedPrograms: readonly string[];
  /** If set, CCTP burns must forward to exactly this HyperCore (EVM) address. */
  hyperCoreRecipient?: string;
  /**
   * CCTP burns to plain EVM chains are allowed only to these (domain, recipient) pairs — the user's own deposit
   * addresses (e.g. their Polymarket bridge address on Polygon). Anything else is refused.
   */
  evmRecipients?: readonly { domain: number; recipient: string }[];
}

// Top-level instructions our flows never need; they move funds on their own.
const SYSTEM_DENY: Record<number, string> = { 1: "Assign", 2: "Transfer", 10: "AssignWithSeed", 11: "TransferWithSeed" };
const TOKEN_DENY: Record<number, string> = { 3: "Transfer", 4: "Approve", 6: "SetAuthority", 9: "CloseAccount", 12: "TransferChecked", 13: "ApproveChecked" };
const TOKEN_PROGRAMS = new Set([CCTP.solana.tokenProgram, "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/**
 * Deterministic pre-sign check (defence in depth next to the Privy policy, which can't express
 * per-user recipients). Throws on anything outside what our flows build.
 */
export function assertSolanaTxSafe(txBase64: string, p: SolanaGuardPolicy): void {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(txBase64));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as {
    staticAccounts: readonly string[];
    instructions?: readonly { programAddressIndex: number; data?: Uint8Array }[];
  };
  if (!msg.instructions) throw new Error("unsupported transaction message version");
  const keys = msg.staticAccounts;
  if (keys[0] !== p.owner) throw new Error(`fee payer ${keys[0]} is not the user's wallet`);

  for (const ix of msg.instructions) {
    const program = keys[ix.programAddressIndex];
    if (!program || !p.allowedPrograms.includes(program)) throw new Error(`program ${program} not allowlisted`);
    const data = ix.data ?? new Uint8Array();

    if (program === CCTP.solana.systemProgram && data.length >= 4) {
      const name = SYSTEM_DENY[new DataView(data.buffer, data.byteOffset).getUint32(0, true)];
      if (name) throw new Error(`top-level System ${name} refused`);
    }
    if (TOKEN_PROGRAMS.has(program) && data.length >= 1) {
      const name = TOKEN_DENY[data[0]!];
      if (name) throw new Error(`top-level Token ${name} refused`);
    }
    if (program === CCTP.solana.tokenMessengerMinterV2) assertCctpBurn(data, p);
    if (program === CCTP.solana.messageTransmitterV2) throw new Error("direct MessageTransmitter calls refused");
  }
}

function assertCctpBurn(data: Uint8Array, p: SolanaGuardPolicy) {
  const d = Buffer.from(data);
  if (d.length < 100 || hex(d.subarray(0, 8)) !== hex(new Uint8Array(CCTP.depositForBurnWithHookDiscriminator))) {
    throw new Error("CCTP instruction other than depositForBurnWithHook refused");
  }
  const domain = d.readUInt32LE(16);
  if (domain !== CCTP.domains.hyperEvm) {
    // Plain EVM destination: exactly an allowlisted (domain, recipient), zero caller, Circle's forward hook only.
    const mint = d.subarray(20, 52).toString("hex");
    const ok = (p.evmRecipients ?? []).some((r) => r.domain === domain && hex(evmToBytes32(r.recipient)) === mint);
    if (!ok) throw new Error(`CCTP burn to domain ${domain}: mint recipient is not one of the user's deposit addresses`);
    if (d.subarray(52, 84).some((b) => b !== 0)) throw new Error("CCTP burn to an EVM chain must not set a destination caller");
    const hookLen = d.readUInt32LE(96);
    if (d.subarray(100, 100 + hookLen).toString("hex") !== hex(encodeEvmForwardHook())) throw new Error("CCTP EVM burn hook must be the plain forward hook");
    return;
  }
  const fwd = hex(evmToBytes32(CCTP.hyperEvm.mainnet.cctpForwarder));
  if (d.subarray(20, 52).toString("hex") !== fwd || d.subarray(52, 84).toString("hex") !== fwd) {
    throw new Error("CCTP mint recipient / destination caller is not the HyperCore forwarder");
  }
  const hookLen = d.readUInt32LE(96);
  const hook = d.subarray(100, 100 + hookLen);
  if (p.hyperCoreRecipient) {
    const okPerps = hex(encodeHyperCoreForwardHook(p.hyperCoreRecipient, "perps"));
    const okSpot = hex(encodeHyperCoreForwardHook(p.hyperCoreRecipient, "spot"));
    if (hook.toString("hex") !== okPerps && hook.toString("hex") !== okSpot) throw new Error("CCTP forward recipient is not the user's HyperCore account");
  }
}
