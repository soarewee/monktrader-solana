import {
  AccountRole, appendTransactionMessageInstruction, compileTransaction, createTransactionMessage,
  getBase64EncodedWireTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
  type Address, type Instruction,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { CCTP } from "../src/funding/cctp/constants.js";
import { buildDepositForBurnWithHookIx } from "../src/funding/cctp/solanaBurn.js";
import { assertSolanaTxSafe } from "../src/signers/solanaGuard.js";
import { SOLANA_BASE_PROGRAMS } from "../src/privy/policies.js";

const OWNER = "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf";
const OTHER = "11111111111111111111111111111112";
const EVM = "0x847eE52a4487d2248b6990dE331D9a9F220f2317";
const BH = { blockhash: "11111111111111111111111111111111" as never, lastValidBlockHeight: 1n };

const tx = (ixs: Instruction[], feePayer = OWNER) =>
  getBase64EncodedWireTransaction(
    compileTransaction(
      ixs.reduce(
        (m, ix) => appendTransactionMessageInstruction(ix, m) as unknown as typeof m,
        pipe(createTransactionMessage({ version: 0 }), (m) => setTransactionMessageFeePayer(feePayer as Address, m), (m) => setTransactionMessageLifetimeUsingBlockhash(BH, m)),
      ),
    ),
  );

const burn = (recipient = EVM) =>
  buildDepositForBurnWithHookIx({ owner: OWNER, amount: 5_000_000n, maxFee: 300_000n, hyperCoreRecipient: recipient, dex: "perps", eventAccount: OTHER });

const policy = { owner: OWNER, allowedPrograms: SOLANA_BASE_PROGRAMS, hyperCoreRecipient: EVM };

describe("assertSolanaTxSafe", () => {
  it("accepts our CCTP burn to the user's own HyperCore account", async () => {
    const t = tx([await burn()]);
    expect(() => assertSolanaTxSafe(t, policy)).not.toThrow();
  });

  it("rejects a CCTP burn whose hook recipient is someone else", async () => {
    const t = tx([await burn("0x0000000000000000000000000000000000000bad")]);
    expect(() => assertSolanaTxSafe(t, policy)).toThrow(/recipient/);
  });

  it("rejects a top-level System transfer", () => {
    const data = new Uint8Array(12);
    new DataView(data.buffer).setUint32(0, 2, true);
    const ix: Instruction = { programAddress: CCTP.solana.systemProgram as Address, accounts: [{ address: OWNER as Address, role: AccountRole.WRITABLE_SIGNER }, { address: OTHER as Address, role: AccountRole.WRITABLE }], data };
    expect(() => assertSolanaTxSafe(tx([ix]), policy)).toThrow(/System Transfer/);
  });

  it("rejects a top-level SPL Approve", () => {
    const ix: Instruction = { programAddress: CCTP.solana.tokenProgram as Address, accounts: [{ address: OTHER as Address, role: AccountRole.WRITABLE }, { address: OWNER as Address, role: AccountRole.READONLY_SIGNER }], data: new Uint8Array([4, 1, 0, 0, 0, 0, 0, 0, 0]) };
    expect(() => assertSolanaTxSafe(tx([ix]), policy)).toThrow(/Token Approve/);
  });

  it("rejects a foreign fee payer and non-allowlisted programs", async () => {
    const t = tx([await burn()], OTHER);
    expect(() => assertSolanaTxSafe(t, policy)).toThrow(/fee payer/);
    const memo: Instruction = { programAddress: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr" as Address, accounts: [], data: new Uint8Array([1]) };
    expect(() => assertSolanaTxSafe(tx([memo]), policy)).toThrow(/not allowlisted/);
  });

  it("rejects a CCTP instruction that isn't depositForBurnWithHook", () => {
    const ix: Instruction = { programAddress: CCTP.solana.tokenMessengerMinterV2 as Address, accounts: [], data: new Uint8Array(16) };
    expect(() => assertSolanaTxSafe(tx([ix]), policy)).toThrow(/CCTP instruction/);
  });
});

import { buildDepositForBurnToEvmIx } from "../src/funding/cctp/solanaBurn.js";

describe("CCTP Solana → EVM chains (Polygon for the Polymarket bridge, Base for Limitless)", () => {
  const BRIDGE = "0x4378B23bA6586F999a92c6f5Ff85cB9FdB48D852";
  const evmBurn = (domain: number, recipient: string) =>
    buildDepositForBurnToEvmIx({ owner: OWNER, amount: 3_000_000n, maxFee: 70_000n, destinationDomain: domain, recipient, eventAccount: OTHER });

  it("encodes domain, mint recipient, zero destination caller and the static cctp-forward v0 hook", async () => {
    const ix = await evmBurn(CCTP.domains.polygon, BRIDGE);
    const d = Buffer.from(ix.data!);
    expect(d.readBigUInt64LE(8)).toBe(3_000_000n);
    expect(d.readUInt32LE(16)).toBe(7);
    expect(d.subarray(20, 52).toString("hex")).toBe("0".repeat(24) + BRIDGE.slice(2).toLowerCase());
    expect(d.subarray(52, 84).toString("hex")).toBe("0".repeat(64));
    expect(d.readUInt32LE(96)).toBe(32);
    expect(d.subarray(100, 132).toString("hex")).toBe("636374702d666f72776172640000000000000000000000000000000000000000");
  });

  it("guard: accepts a burn to the user's own allowlisted EVM recipient, rejects any other recipient or domain", async () => {
    const p = { ...policy, evmRecipients: [{ domain: CCTP.domains.polygon, recipient: BRIDGE }] };
    const ok = tx([await evmBurn(CCTP.domains.polygon, BRIDGE)]);
    const otherRecipient = tx([await evmBurn(CCTP.domains.polygon, "0x0000000000000000000000000000000000000bad")]);
    const otherDomain = tx([await evmBurn(CCTP.domains.base, BRIDGE)]);
    expect(() => assertSolanaTxSafe(ok, p)).not.toThrow();
    expect(() => assertSolanaTxSafe(otherRecipient, p)).toThrow(/recipient/);
    expect(() => assertSolanaTxSafe(otherDomain, p)).toThrow(/recipient|domain/);
    // Without an allowlist entry, EVM burns are refused outright.
    expect(() => assertSolanaTxSafe(ok, policy)).toThrow();
  });
});
