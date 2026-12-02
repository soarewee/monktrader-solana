import {
  AccountRole,
  appendTransactionMessageInstruction,
  compileTransaction,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getUtf8Encoder,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
} from "@solana/kit";
import { associatedTokenAddress } from "../solanaAta.js";
import { CCTP } from "./constants.js";
import { encodeEvmForwardHook, encodeHyperCoreForwardHook, evmToBytes32 } from "./hookData.js";

export interface BurnToHyperCoreParams {
  owner: string;
  amount: bigint; // USDC subunits
  maxFee: bigint;
  hyperCoreRecipient: string; // EVM address of the user's HyperCore account
  dex: "perps" | "spot";
  /** Fresh account that stores the MessageSent event; must co-sign. */
  eventAccount: string;
}

const utf8 = getUtf8Encoder();
const addr = getAddressEncoder();

async function pda(program: string, seeds: (string | Uint8Array)[]): Promise<Address> {
  const [a] = await getProgramDerivedAddress({
    programAddress: program as Address,
    seeds: seeds.map((s) => (typeof s === "string" ? utf8.encode(s) : s)),
  });
  return a;
}

/** Borsh-encodes DepositForBurnWithHookParams after the Anchor discriminator. */
function encodeData(p: { amount: bigint; maxFee: bigint }, forwarder: Uint8Array, hook: Uint8Array, domain: number = CCTP.domains.hyperEvm, caller: Uint8Array = forwarder): Uint8Array {
  const buf = Buffer.alloc(8 + 8 + 4 + 32 + 32 + 8 + 4 + 4 + hook.length);
  let o = 0;
  Buffer.from(CCTP.depositForBurnWithHookDiscriminator).copy(buf, o); o += 8;
  buf.writeBigUInt64LE(p.amount, o); o += 8;
  buf.writeUInt32LE(domain, o); o += 4;
  Buffer.from(forwarder).copy(buf, o); o += 32; // mint_recipient
  Buffer.from(caller).copy(buf, o); o += 32; // destination_caller
  buf.writeBigUInt64LE(p.maxFee, o); o += 8;
  buf.writeUInt32LE(CCTP.fastFinality, o); o += 4;
  buf.writeUInt32LE(hook.length, o); o += 4;
  Buffer.from(hook).copy(buf, o);
  return new Uint8Array(buf);
}

/**
 * token_messenger_minter_v2::deposit_for_burn_with_hook to HyperCore via Circle's CctpForwarder.
 * Account list mirrors Circle's IDL (18 accounts incl. denylist + Anchor event CPI accounts).
 */
export async function buildDepositForBurnWithHookIx(p: BurnToHyperCoreParams): Promise<Instruction> {
  if (p.amount <= 0n) throw new Error("amount must be positive");
  if (p.maxFee >= p.amount) throw new Error("maxFee must be below amount");
  const tmm = CCTP.solana.tokenMessengerMinterV2;
  const mt = CCTP.solana.messageTransmitterV2;
  const mint = CCTP.solana.usdcMint.mainnet; // CCTP mainnet programs; Surfpool forks mainnet
  // Solana side is always mainnet CCTP (no devnet), so the forwarder must be the HyperEVM mainnet one.
  // Mixing in the testnet forwarder would burn real USDC to an address nobody can receive for.
  const forwarder = evmToBytes32(CCTP.hyperEvm.mainnet.cctpForwarder);
  const hook = encodeHyperCoreForwardHook(p.hyperCoreRecipient, p.dex);

  const A = (address: string, role: AccountRole) => ({ address: address as Address, role });
  return {
    programAddress: tmm as Address,
    accounts: [
      A(p.owner, AccountRole.READONLY_SIGNER), // owner
      A(p.owner, AccountRole.WRITABLE_SIGNER), // event_rent_payer
      A(await pda(tmm, ["sender_authority"]), AccountRole.READONLY),
      A(await associatedTokenAddress(p.owner, mint), AccountRole.WRITABLE), // burn_token_account
      A(await pda(tmm, ["denylist_account", addr.encode(p.owner as Address) as Uint8Array]), AccountRole.READONLY),
      A(await pda(mt, ["message_transmitter"]), AccountRole.WRITABLE),
      A(await pda(tmm, ["token_messenger"]), AccountRole.READONLY),
      A(await pda(tmm, ["remote_token_messenger", String(CCTP.domains.hyperEvm)]), AccountRole.READONLY),
      A(await pda(tmm, ["token_minter"]), AccountRole.READONLY),
      A(await pda(tmm, ["local_token", addr.encode(mint as Address) as Uint8Array]), AccountRole.WRITABLE),
      A(mint, AccountRole.WRITABLE), // burn_token_mint
      A(p.eventAccount, AccountRole.WRITABLE_SIGNER), // message_sent_event_data
      A(mt, AccountRole.READONLY),
      A(tmm, AccountRole.READONLY),
      A(CCTP.solana.tokenProgram, AccountRole.READONLY),
      A(CCTP.solana.systemProgram, AccountRole.READONLY),
      A(await pda(tmm, ["__event_authority"]), AccountRole.READONLY),
      A(tmm, AccountRole.READONLY), // program (Anchor event CPI)
    ],
    data: encodeData(p, forwarder, hook),
  };
}

export interface BurnToEvmParams {
  owner: string;
  amount: bigint;
  maxFee: bigint;
  /** CCTP domain of the EVM destination (Polygon 7, Base 6, Arbitrum 3). */
  destinationDomain: number;
  /** EVM address Circle mints to (e.g. the user's Polymarket bridge deposit address). */
  recipient: string;
  eventAccount: string;
}

/**
 * deposit_for_burn_with_hook to a plain EVM recipient with Circle's Forwarding Service (Circle submits the mint on the
 * destination, so we need no gas there). destinationCaller is zero — forwarding doesn't support wrapper callers.
 */
export async function buildDepositForBurnToEvmIx(p: BurnToEvmParams): Promise<Instruction> {
  if (p.amount <= 0n) throw new Error("amount must be positive");
  if (p.maxFee >= p.amount) throw new Error("maxFee must be below amount");
  if (p.destinationDomain === CCTP.domains.hyperEvm || p.destinationDomain === CCTP.domains.solana) throw new Error("use the HyperCore builder for HyperEVM");
  const tmm = CCTP.solana.tokenMessengerMinterV2;
  const mt = CCTP.solana.messageTransmitterV2;
  const mint = CCTP.solana.usdcMint.mainnet;
  const A = (address: string, role: AccountRole) => ({ address: address as Address, role });
  return {
    programAddress: tmm as Address,
    accounts: [
      A(p.owner, AccountRole.READONLY_SIGNER),
      A(p.owner, AccountRole.WRITABLE_SIGNER),
      A(await pda(tmm, ["sender_authority"]), AccountRole.READONLY),
      A(await associatedTokenAddress(p.owner, mint), AccountRole.WRITABLE),
      A(await pda(tmm, ["denylist_account", addr.encode(p.owner as Address) as Uint8Array]), AccountRole.READONLY),
      A(await pda(mt, ["message_transmitter"]), AccountRole.WRITABLE),
      A(await pda(tmm, ["token_messenger"]), AccountRole.READONLY),
      A(await pda(tmm, ["remote_token_messenger", String(p.destinationDomain)]), AccountRole.READONLY),
      A(await pda(tmm, ["token_minter"]), AccountRole.READONLY),
      A(await pda(tmm, ["local_token", addr.encode(mint as Address) as Uint8Array]), AccountRole.WRITABLE),
      A(mint, AccountRole.WRITABLE),
      A(p.eventAccount, AccountRole.WRITABLE_SIGNER),
      A(mt, AccountRole.READONLY),
      A(tmm, AccountRole.READONLY),
      A(CCTP.solana.tokenProgram, AccountRole.READONLY),
      A(CCTP.solana.systemProgram, AccountRole.READONLY),
      A(await pda(tmm, ["__event_authority"]), AccountRole.READONLY),
      A(tmm, AccountRole.READONLY),
    ],
    data: encodeData(p, evmToBytes32(p.recipient), encodeEvmForwardHook(), p.destinationDomain, new Uint8Array(32)),
  };
}

/** Like buildSolanaToHyperCoreTx, for a plain EVM recipient (Polygon/Base/Arbitrum). */
export async function buildSolanaToEvmTx(
  p: Omit<BurnToEvmParams, "eventAccount">,
  blockhash: { blockhash: string; lastValidBlockHeight: bigint },
): Promise<{ txBase64: string; eventAccount: string }> {
  const event = await generateKeyPairSigner();
  const ix = await buildDepositForBurnToEvmIx({ ...p, eventAccount: event.address });
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(p.owner as Address, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash.blockhash as never, lastValidBlockHeight: blockhash.lastValidBlockHeight }, m),
    (m) => appendTransactionMessageInstruction(ix, m),
  );
  const signed = await partiallySignTransaction([event.keyPair], compileTransaction(msg));
  return { txBase64: getBase64EncodedWireTransaction(signed), eventAccount: event.address };
}

/**
 * Unsigned-by-owner transaction (event account already signed). The owner's signer adds its
 * signature via signBase64 (local key or Privy), then it is sent to the cluster.
 */
export async function buildSolanaToHyperCoreTx(
  p: Omit<BurnToHyperCoreParams, "eventAccount">,
  blockhash: { blockhash: string; lastValidBlockHeight: bigint },
): Promise<{ txBase64: string; eventAccount: string }> {
  const event = await generateKeyPairSigner();
  const ix = await buildDepositForBurnWithHookIx({ ...p, eventAccount: event.address });
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(p.owner as Address, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash.blockhash as never, lastValidBlockHeight: blockhash.lastValidBlockHeight }, m),
    (m) => appendTransactionMessageInstruction(ix, m),
  );
  const signed = await partiallySignTransaction([event.keyPair], compileTransaction(msg));
  return { txBase64: getBase64EncodedWireTransaction(signed), eventAccount: event.address };
}
